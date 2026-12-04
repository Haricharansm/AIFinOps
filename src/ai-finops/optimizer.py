"""Rank paired workload evaluations by cost and quality."""

from fractions import Fraction

STRATEGIES = {"baseline", "model", "prompt", "tools", "hybrid"}


def evaluate(payload):
    if not isinstance(payload, dict) or set(payload) != {"quality_floor", "runs", "currency"}:
        raise ValueError("Provide a currency, quality floor, and evaluation runs.")
    floor, runs, currency = (payload[key] for key in ("quality_floor", "runs", "currency"))
    if type(floor) is not int or not 0 <= floor <= 100:
        raise ValueError("Quality floor must be an integer from 0 to 100.")
    if not isinstance(currency, str) or len(currency) != 3 or not currency.isascii() or not currency.isalpha() or not currency.isupper():
        raise ValueError("Currency must be a three-letter uppercase code.")
    if not isinstance(runs, list) or not 1 <= len(runs) <= 10000:
        raise ValueError("Provide between 1 and 10,000 evaluation runs.")

    variants = {}
    for index, run in enumerate(runs, 1):
        if not isinstance(run, dict) or set(run) != {"variant", "strategy", "case", "quality", "cost_micros"}:
            raise ValueError(f"Run {index} is missing required fields or contains unknown fields.")
        name, strategy, case, quality, cost = (
            run[key] for key in ("variant", "strategy", "case", "quality", "cost_micros")
        )
        if any(not isinstance(value, str) or not value.strip() or len(value) > 120 for value in (name, case, strategy)):
            raise ValueError(f"Run {index} needs a variant, strategy, and case identifier.")
        if strategy not in STRATEGIES or type(quality) is not int or not 0 <= quality <= 100:
            raise ValueError(f"Run {index} has an invalid strategy or quality score.")
        if type(cost) is not int or not 0 <= cost <= 10**11:
            raise ValueError(f"Run {index} needs a nonnegative cost in currency millionths.")
        previous_strategy, cases = variants.setdefault(name, (strategy, {}))
        if previous_strategy != strategy or case in cases:
            raise ValueError(f"Run {index} repeats a case or changes the variant strategy.")
        cases[case] = quality, cost

    baselines = [(name, cases) for name, (strategy, cases) in variants.items() if strategy == "baseline"]
    if len(baselines) != 1:
        raise ValueError("Provide exactly one baseline variant.")
    baseline, reference = baselines[0]
    baseline_cost = sum(cost for _, cost in reference.values())
    rows = []
    eligible = []
    for name, (strategy, cases) in variants.items():
        quality = Fraction(sum(score for score, _ in cases.values()), len(cases))
        cost = sum(value for _, value in cases.values())
        comparable = cases.keys() == reference.keys()
        status = "eligible" if comparable and quality >= floor else "below_floor" if comparable else "different_cases"
        row = {
            "variant": name, "strategy": strategy, "cases": len(cases),
            "mean_quality": float(quality), "cost_micros": cost,
            "status": status,
            "savings_micros": baseline_cost - cost if comparable else None,
        }
        rows.append(row)
        if status == "eligible":
            eligible.append((cost, -quality, name != baseline, name))

    return {
        "currency": currency, "quality_floor": floor, "baseline": baseline,
        "recommendation": min(eligible)[3] if eligible else None,
        "variants": rows,
    }
