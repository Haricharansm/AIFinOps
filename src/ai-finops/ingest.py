"""Fetch an existing daily FOCUS CSV export into a billing snapshot."""

import argparse
import csv
import gzip
import re
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

FIELDS = ("provider", "account", "resource", "sku", "date", "currency", "charge_id", "billed_cost")
FOCUS_FIELDS = (
    "BillingAccountId", "ResourceId", "SkuId", "ChargePeriodStart",
    "ChargePeriodEnd", "BillingCurrency", "BilledCost",
)


def cloud_copy(uri, destination):
    """Use the provider CLI and its configured workload identity."""
    source = urlsplit(uri)
    if not source.netloc or not source.path.strip("/") or source.query or source.fragment:
        raise ValueError("provide an object URI without query parameters")
    if source.scheme == "s3":
        command = ["aws", "s3", "cp", uri, str(destination), "--only-show-errors"]
    elif source.scheme == "gs":
        command = ["gcloud", "storage", "cp", uri, str(destination)]
    elif source.scheme == "az":
        if not re.fullmatch("[a-z0-9]{3,24}", source.netloc):
            raise ValueError("invalid Azure storage account")
        container, _, blob = source.path.lstrip("/").partition("/")
        if not container or not blob:
            raise ValueError("use az://account/container/blob for Azure Storage")
        command = [
            "az", "storage", "blob", "download", "--auth-mode", "login",
            "--account-name", source.netloc, "--container-name", container,
            "--name", blob, "--file", str(destination), "--only-show-errors", "--output", "none",
        ]
    else:
        raise ValueError("use an az://, s3://, or gs:// object URI")
    subprocess.run(command, check=True, stdout=subprocess.DEVNULL, timeout=600)


def normalize(source, output, provider, compressed):
    opener = gzip.open if compressed else Path.open
    with opener(source, "rt", encoding="utf-8-sig", newline="") as raw, output.open(
        "w", encoding="utf-8", newline=""
    ) as target:
        reader = csv.DictReader(raw, strict=True)
        missing = set(FOCUS_FIELDS) - set(reader.fieldnames or ())
        if missing:
            raise ValueError("missing FOCUS columns: " + ", ".join(sorted(missing)))
        writer = csv.writer(target)
        writer.writerow(FIELDS)
        for row in reader:
            start, end = (
                datetime.fromisoformat(row[field].replace("Z", "+00:00"))
                for field in ("ChargePeriodStart", "ChargePeriodEnd")
            )
            if start.utcoffset() is None or end.utcoffset() is None:
                raise ValueError(f"line {reader.line_num} requires explicit UTC offsets")
            start, end = start.astimezone(timezone.utc), end.astimezone(timezone.utc)
            if start.time() != datetime.min.time() or end - start != timedelta(days=1):
                raise ValueError(f"line {reader.line_num} must cover one UTC billing day")
            account = row["BillingAccountId"].strip()
            if not account:
                raise ValueError(f"line {reader.line_num} has no billing account")
            writer.writerow((
                provider, account, row["ResourceId"] or "(none)", row["SkuId"] or "(none)",
                start.date().isoformat(), row["BillingCurrency"], f"{provider}:{reader.line_num}", row["BilledCost"],
            ))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True)
    parser.add_argument("--provider", required=True)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    try:
        with TemporaryDirectory(dir=args.output.resolve().parent) as directory:
            raw = Path(directory) / "export"
            normalized = Path(directory) / "billing.csv"
            cloud_copy(args.source, raw)
            normalize(raw, normalized, args.provider, args.source.endswith(".gz"))
            normalized.replace(args.output)
    except (OSError, ValueError, csv.Error, subprocess.SubprocessError) as error:
        parser.exit(1, f"Billing ingestion failed: {error}\n")


if __name__ == "__main__":
    main()
