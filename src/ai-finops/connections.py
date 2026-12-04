"""Read provider billing into the reconciliation CSV contract."""

import base64
import csv
import json
import os
from subprocess import SubprocessError
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from urllib.parse import urlencode
from urllib.request import Request, build_opener

from gateway import NoRedirect
from ingest import FIELDS, cloud_copy, normalize

SOURCES = {
    "openai": ("OpenAI", "AIFINOPS_OPENAI_ADMIN_KEY"),
    "anthropic": ("Anthropic", "AIFINOPS_ANTHROPIC_ADMIN_KEY"),
    "cursor": ("Cursor", "AIFINOPS_CURSOR_ADMIN_KEY"),
    "azure": ("Azure", "AIFINOPS_AZURE_FOCUS_URI"),
    "aws": ("AWS", "AIFINOPS_AWS_FOCUS_URI"),
    "gcp": ("Google Cloud", "AIFINOPS_GCP_FOCUS_URI"),
}
SCHEMES = {"azure": "az", "aws": "s3", "gcp": "gs"}


def status(keys=None):
    keys = keys or {}
    return [{"id": kind, "name": label, "setting": env, "configured": bool(keys.get(kind) or os.getenv(env))}
            for kind, (label, env) in SOURCES.items()]


def request_json(url, headers, params=None, body=None):
    if params:
        url += "?" + urlencode(params, doseq=True)
    data = json.dumps(body).encode() if body is not None else None
    with build_opener(NoRedirect()).open(Request(url, data=data, headers=headers), timeout=25) as response:
        raw = response.read(16 * 1024 * 1024 + 1)
        if len(raw) > 16 * 1024 * 1024:
            raise ValueError("Provider response is too large. Try a shorter period.")
        return json.loads(raw, parse_float=Decimal)


def cost_pages(url, headers, params, token_field):
    seen = set()
    for _ in range(100):
        page = request_json(url, headers, params)
        yield from page["data"]
        if not page["has_more"]:
            return
        token = page["next_page"]
        if not isinstance(token, str) or not token or token in seen:
            raise ValueError("Provider returned an invalid pagination token.")
        seen.add(token)
        params = params | {token_field: token}
    raise ValueError("Provider returned too many pages. Try a shorter period.")


def utc_day(day):
    return datetime.combine(day, time.min, tzinfo=timezone.utc)


def model_costs(kind, key, start, end):
    if kind == "openai":
        buckets = cost_pages(
            "https://api.openai.com/v1/organization/costs",
            {"Authorization": "Bearer " + key},
            {"start_time": int(start.timestamp()), "end_time": int(end.timestamp()),
             "bucket_width": "1d", "group_by[]": ["project_id", "line_item"]}, "page",
        )
        for bucket in buckets:
            day = datetime.fromtimestamp(bucket["start_time"], timezone.utc).date()
            for item in bucket["results"]:
                amount = item["amount"]
                yield day, item.get("project_id"), item.get("line_item"), amount["currency"], Decimal(str(amount["value"]))
    elif kind == "anthropic":
        buckets = cost_pages(
            "https://api.anthropic.com/v1/organizations/cost_report",
            {"x-api-key": key, "anthropic-version": "2023-06-01"},
            {"starting_at": start.isoformat(), "ending_at": end.isoformat(),
             "bucket_width": "1d", "group_by[]": ["workspace_id", "description"]}, "page",
        )
        for bucket in buckets:
            day = datetime.fromisoformat(bucket["starting_at"].replace("Z", "+00:00")).date()
            for item in bucket["results"]:
                yield day, item.get("workspace_id"), item.get("description"), item["currency"], Decimal(item["amount"]) / 100
    else:
        auth = base64.b64encode((key + ":").encode()).decode()
        for number in range(1, 101):
            page = request_json(
                "https://api.cursor.com/teams/filtered-usage-events",
                {"Authorization": "Basic " + auth, "Content-Type": "application/json"},
                body={"startDate": int(start.timestamp()) * 1000, "endDate": int(end.timestamp()) * 1000 - 1,
                      "page": number, "pageSize": 1000},
            )
            for item in page["usageEvents"]:
                if not item["isChargeable"]:
                    continue
                day = datetime.fromtimestamp(int(item["timestamp"]) / 1000, timezone.utc).date()
                yield day, None, item.get("model"), "USD", Decimal(str(item["chargedCents"])) / 100
            if not page["pagination"]["hasNextPage"]:
                return
        raise ValueError("Cursor returned too many pages. Try a shorter period.")


def validate_key(kind, key):
    if kind not in SOURCES or kind in SCHEMES:
        raise ValueError("Choose OpenAI, Anthropic, or Cursor.")
    if not isinstance(key, str) or not 8 <= len(key) <= 512 or any(
        not 33 <= ord(char) <= 126 for char in key
    ):
        raise ValueError("Enter a valid provider key.")
    today = datetime.now(timezone.utc).date()
    # Read through the first cost result, or verify an empty billing window.
    try:
        next(model_costs(kind, key, utc_day(today - timedelta(days=2)), utc_day(today)), None)
    except (OSError, ValueError, TypeError, KeyError, ArithmeticError) as error:
        raise ValueError("The provider did not accept the billing request. Check the key and its access.") from error


def write_snapshot(directory, kinds, from_date, through_date, keys=None):
    keys = keys or {}
    start, end = date.fromisoformat(from_date), date.fromisoformat(through_date)
    if start.isoformat() != from_date or end.isoformat() != through_date or not 0 <= (end - start).days < 31:
        raise ValueError("Choose an inclusive date range of 1 to 31 days.")
    if not kinds or any(kind not in SOURCES for kind in kinds) or len(kinds) != len(set(kinds)):
        raise ValueError("Select one or more distinct supported providers.")

    output = directory / "connected-billing.csv"
    with output.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=FIELDS)
        writer.writeheader()
        for kind in kinds:
            label, env = SOURCES[kind]
            setting = keys.get(kind) or os.getenv(env)
            if not setting:
                raise ValueError(f"Configure {env} before connecting {label}.")
            try:
                if kind in SCHEMES:
                    if not setting.startswith(SCHEMES[kind] + "://"):
                        raise ValueError("Unexpected cloud storage URI scheme.")
                    raw, normalized = directory / (kind + ".raw"), directory / (kind + ".csv")
                    cloud_copy(setting, raw)
                    normalize(raw, normalized, kind, setting.endswith(".gz"))
                    with normalized.open(encoding="utf-8", newline="") as provider:
                        writer.writerows(row for row in csv.DictReader(provider) if from_date <= row["date"] <= through_date)
                    continue

                daily = defaultdict(Decimal)
                for day, resource, sku, currency, amount in model_costs(kind, setting, utc_day(start), utc_day(end + timedelta(days=1))):
                    if start <= day <= end:
                        daily[day, resource or "(none)", sku or "(none)", currency.upper()] += amount
                for number, ((day, resource, sku, currency), amount) in enumerate(sorted(daily.items()), 1):
                    writer.writerow(dict(zip(FIELDS, (
                        kind, "organization", resource, sku, day.isoformat(), currency,
                        f"{kind}:{number}", format(amount.quantize(Decimal("0.000001")), "f"),
                    ))))
            except (OSError, ValueError, KeyError, TypeError, ArithmeticError, csv.Error, SubprocessError) as error:
                raise ValueError(f"{label} billing sync failed. Check credentials, source configuration, and date range.") from error
    return output
