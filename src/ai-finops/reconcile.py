"""Reconcile metered AI usage with daily billing exports."""

import argparse
import csv
import json
from collections import defaultdict
from datetime import date
from decimal import Decimal, InvalidOperation
from pathlib import Path

MATCH_FIELDS = ("provider", "account", "resource", "sku", "date", "currency")
USAGE_FIELDS = ("event_id", "run_id", "team", "workflow", "outcome", "estimated_cost")
BILLING_FIELDS = ("charge_id", "billed_cost")
MICROS = 1_000_000


def read_rows(path, fields, id_field):
    """Validate required fields and preserve the source row for audit."""
    seen = set()
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream, strict=True)
        missing = set(fields) - set(reader.fieldnames or ())
        if missing:
            raise ValueError(f"{path}: missing columns {', '.join(sorted(missing))}")

        for row in reader:
            source = {"file": str(path), "line": reader.line_num}
            try:
                values = {name: (row.get(name) or "").strip() for name in fields}
                if not all(values.values()):
                    raise ValueError("required fields must have values")
                if values[id_field] in seen:
                    raise ValueError(f"duplicate {id_field} {values[id_field]!r}")
                if date.fromisoformat(values["date"]).isoformat() != values["date"]:
                    raise ValueError("date must use YYYY-MM-DD")
                currency = values["currency"]
                if len(currency) != 3 or not currency.isascii() or not currency.isalpha() or not currency.isupper():
                    raise ValueError("currency must use a three-letter uppercase code")
                seen.add(values[id_field])
            except ValueError as error:
                raise ValueError(f"{path}:{reader.line_num}: {error}") from error
            yield values | {"source": source}


def cost_micros(row, field):
    """Convert decimal costs to exact integer millionths of currency."""
    try:
        amount = Decimal(row[field])
        numerator, denominator = amount.as_integer_ratio()
        micros, remainder = divmod(numerator * MICROS, denominator)
        if remainder or (field == "estimated_cost" and micros < 0):
            raise ValueError
        return micros
    except (InvalidOperation, ValueError, OverflowError) as error:
        source = row["source"]
        raise ValueError(
            f"{source['file']}:{source['line']}: invalid {field}; "
            "use a finite amount with up to six decimal places and nonnegative estimates"
        ) from error


def match_key(row):
    return tuple(row[field] for field in MATCH_FIELDS)


def reconcile(usage_path, billing_path, usage_filter=None):
    usage_by_key = defaultdict(list)
    runs = {}
    summaries = {}
    totals = defaultdict(lambda: {"estimated": 0, "billed": 0, "allocated": 0, "unallocated": 0})
    charges = []

    for event in read_rows(usage_path, MATCH_FIELDS + USAGE_FIELDS, "event_id"):
        if usage_filter is not None and not usage_filter(event):
            continue
        identity = tuple(event[field] for field in ("team", "workflow", "outcome", "currency"))
        if event["outcome"] not in {"success", "failure"} or runs.setdefault(event["run_id"], identity) != identity:
            source = event["source"]
            raise ValueError(f"{source['file']}:{source['line']}: invalid or inconsistent run metadata")
        event["estimate"] = cost_micros(event, "estimated_cost")
        event["allocated"] = 0
        event["matched"] = False
        usage_by_key[match_key(event)].append(event)
        totals[event["currency"]]["estimated"] += event["estimate"]

    for charge in read_rows(billing_path, MATCH_FIELDS + BILLING_FIELDS, "charge_id"):
        amount = cost_micros(charge, "billed_cost")
        currency_totals = totals[charge["currency"]]
        currency_totals["billed"] += amount
        events = sorted(usage_by_key.get(match_key(charge), ()), key=lambda event: event["event_id"])
        weight = sum(event["estimate"] for event in events)
        allocations = []

        # Cumulative integer division assigns every millionth, including credits.
        if weight:
            cumulative_weight = 0
            allocated = 0
            for event in events:
                cumulative_weight += event["estimate"]
                cumulative_amount = amount * cumulative_weight // weight
                share = cumulative_amount - allocated
                allocated = cumulative_amount
                event["matched"] = True
                event["allocated"] += share
                allocations.append({
                    "event_id": event["event_id"],
                    "run_id": event["run_id"],
                    "usage_source": event["source"],
                    "allocated_micros": share,
                })

        unallocated = amount if not weight else 0
        currency_totals["unallocated"] += unallocated
        currency_totals["allocated"] += amount - unallocated
        charges.append(charge | {
            "billed_micros": amount,
            "unallocated_micros": unallocated,
            "allocations": allocations,
        })

    usage = []
    for events in usage_by_key.values():
        for event in events:
            key = (event["team"], event["workflow"], event["currency"])
            summary = summaries.setdefault(key, {
                "team": key[0], "workflow": key[1], "currency": key[2],
                "estimated_micros": 0, "allocated_micros": 0,
                "failed_run_allocated_micros": 0, "unmatched_events": 0,
                "successful_runs": set(),
            })
            summary["estimated_micros"] += event["estimate"]
            summary["allocated_micros"] += event["allocated"]
            summary["unmatched_events"] += not event["matched"]
            if event["outcome"] == "success":
                summary["successful_runs"].add(event["run_id"])
            else:
                summary["failed_run_allocated_micros"] += event["allocated"]
            usage.append(event)

    for summary in summaries.values():
        successes = len(summary["successful_runs"])
        summary["successful_runs"] = successes
        summary["allocated_micros_per_success"] = (
            round(Decimal(summary["allocated_micros"]) / successes)
            if successes and not summary["unmatched_events"] else None
        )

    return {
        "schema_version": 1,
        "allocation_method": "estimated_cost_proportional_v1",
        "currency_totals_micros": dict(totals),
        "workflows": [summaries[key] for key in sorted(summaries)],
        "charges": charges,
        "usage": usage,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--usage", type=Path, required=True)
    parser.add_argument("--billing", type=Path, required=True)
    args = parser.parse_args()
    try:
        report = reconcile(args.usage, args.billing)
    except (OSError, UnicodeError, ValueError, csv.Error) as error:
        parser.exit(1, f"Reconciliation failed: {error}\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
