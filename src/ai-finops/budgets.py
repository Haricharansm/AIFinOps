"""Evaluate monthly team budgets against a reconciliation report."""

import csv
from collections import defaultdict
from datetime import date

from reconcile import cost_micros

FIELDS = ("team", "month", "currency", "basis", "limit")
BASES = {"estimated": "estimate", "allocated": "allocated"}


def evaluate_budgets(report, path):
    """Keep budget scopes distinct by team, calendar month, and currency."""
    usage = defaultdict(list)
    for event in report["usage"]:
        usage[event["team"], event["date"][:7], event["currency"]].append(event)

    seen = set()
    results = []
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream, strict=True)
        missing = set(FIELDS) - set(reader.fieldnames or ())
        if missing:
            raise ValueError(f"{path}: missing columns {', '.join(sorted(missing))}")
        for raw in reader:
            row = {name: (raw.get(name) or "").strip() for name in FIELDS}
            team, month, currency, basis, _ = row.values()
            key = (team, month, currency)
            try:
                if not team or date.fromisoformat(month + "-01").isoformat()[:7] != month:
                    raise ValueError("provide a team and a month in YYYY-MM format")
                if len(currency) != 3 or not currency.isascii() or not currency.isalpha() or not currency.isupper():
                    raise ValueError("provide a three-letter uppercase currency code")
                if basis not in BASES:
                    raise ValueError("basis must be estimated or allocated")
                if (*key, basis) in seen:
                    raise ValueError("duplicate team, month, currency, and basis")
                limit = cost_micros({
                    "billed_cost": row["limit"],
                    "source": {"file": str(path), "line": reader.line_num},
                }, "billed_cost")
                if limit <= 0:
                    raise ValueError("budget limit must be positive")
            except ValueError as error:
                raise ValueError(f"{path}:{reader.line_num}: {error}") from error

            seen.add((*key, basis))
            events = usage.get(key, ())
            spend = sum(event[BASES[basis]] for event in events)
            unmatched = sum(not event["matched"] for event in events)
            # A low observed total is inconclusive when an allocated budget has missing usage matches.
            if not events:
                status = "no_data"
            elif spend >= limit:
                status = "limit_reached"
            elif basis == "allocated" and unmatched:
                status = "incomplete"
            elif spend * 5 >= limit * 4:
                status = "near_limit"
            else:
                status = "within_limit"
            results.append({
                "team": team, "month": month, "currency": currency, "basis": basis,
                "limit_micros": limit, "spend_micros": spend, "status": status,
                "unmatched_events": unmatched,
            })
    return results
