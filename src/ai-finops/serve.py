"""Serve the local AI FinOps sample console."""

import argparse
import csv
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from budgets import evaluate_budgets
from reconcile import reconcile

ROOT = Path(__file__).resolve().parent
ASSETS = {
    "/": ("index.html", "text/html"),
    "/console.css": ("console.css", "text/css"),
    "/console.js": ("console.js", "text/javascript"),
}


class ConsoleHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/api/report":
            body = self.server.report_body
            media_type = "application/json"
        elif path in ASSETS:
            name, media_type = ASSETS[path]
            body = (ROOT / name).read_bytes()
        else:
            self.send_error(404)
            return

        self.send_response(200)
        self.send_header("Content-Type", f"{media_type}; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=3000)
    parser.add_argument("--usage", type=Path, help="Normalized usage CSV")
    parser.add_argument("--billing", type=Path, help="Normalized billing CSV")
    parser.add_argument("--budgets", type=Path, help="Optional monthly budget CSV")
    args = parser.parse_args()
    if (args.usage is None) != (args.billing is None):
        parser.error("--usage and --billing must be provided together")
    sample = args.usage is None
    try:
        report = reconcile(
            args.usage or ROOT / "sample-usage.csv",
            args.billing or ROOT / "sample-billing.csv",
        )
        budgets_path = args.budgets or (ROOT / "sample-budgets.csv" if sample else None)
        report["budgets"] = evaluate_budgets(report, budgets_path) if budgets_path else []
    except (OSError, ValueError, csv.Error) as error:
        parser.exit(1, f"Unable to load the report: {error}\n")
    report["sample"] = sample
    # Keep server filesystem paths out of browser reports while retaining evidence references.
    for row in report["usage"] + report["charges"]:
        row["source"]["file"] = Path(row["source"]["file"]).name
    with ThreadingHTTPServer((args.host, args.port), ConsoleHandler) as server:
        server.report_body = json.dumps(report).encode()
        print(f"AI FinOps console at http://{args.host}:{server.server_port}", flush=True)
        server.serve_forever()
