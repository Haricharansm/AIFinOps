"""Serve the local AI FinOps sample console."""

import argparse
import csv
import json
import os
import sqlite3
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, Request, build_opener

from budgets import evaluate_budgets
from gateway import Gateway, NoRedirect
from reconcile import reconcile

ROOT = Path(__file__).resolve().parent
ASSETS = {
    "/": ("index.html", "text/html"),
    "/console.css": ("console.css", "text/css"),
    "/console.js": ("console.js", "text/javascript"),
}


class ConsoleHandler(BaseHTTPRequestHandler):
    def authorized(self):
        auth_url = getattr(self.server, "auth_url", None)
        if auth_url is None:
            return True
        cookie = self.headers.get("Cookie")
        if not cookie:
            self.send_error(401)
            return False
        request = Request(auth_url, headers={"Cookie": cookie})
        try:
            with build_opener(ProxyHandler({}), NoRedirect()).open(request, timeout=5) as response:
                permitted = response.status == 202 and bool(response.headers.get("X-Auth-Request-User"))
        except URLError as error:
            self.send_error(401 if getattr(error, "code", None) in {401, 403} else 503)
            return False
        if not permitted:
            self.send_error(401)
        return permitted

    def do_POST(self):
        gateway = getattr(self.server, "gateway", None)
        if self.path != "/api/gateway/chat" or gateway is None:
            self.send_error(404)
            return
        if not self.authorized():
            return
        if self.headers.get("Transfer-Encoding") or self.headers.get_content_type() != "application/json":
            self.send_error(415)
            return
        try:
            length = int(self.headers.get("Content-Length", ""))
            if not 0 < length <= 8192:
                raise ValueError
            body = json.loads(self.rfile.read(length))
            if not isinstance(body, dict) or set(body) != {"prompt"}:
                raise ValueError
            prompt = body["prompt"]
            if not isinstance(prompt, str) or not prompt.strip():
                raise ValueError
        except (ValueError, UnicodeError):
            self.send_error(400)
            return
        try:
            result = gateway.chat(prompt)
        except sqlite3.Error:
            self.send_error(503, "Budget ledger unavailable")
            return
        except (OSError, ValueError):
            self.send_error(502, "Provider request failed")
            return
        if result is None:
            self.send_error(402, "Gateway budget exhausted")
            return
        self.send_body(json.dumps(result).encode(), "application/json")

    def do_GET(self):
        if not self.authorized():
            return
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

        self.send_body(body, media_type)

    def send_body(self, body, media_type):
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
    parser.add_argument("--oidc-proxy-port", type=int, help="Loopback OAuth2 Proxy port")
    parser.add_argument("--gateway-endpoint", help="Fixed HTTPS Azure OpenAI chat completions URL")
    parser.add_argument("--gateway-db", type=Path)
    parser.add_argument("--gateway-monthly-micros", type=int)
    parser.add_argument("--gateway-call-micros", type=int)
    parser.add_argument("--gateway-output-tokens", type=int, default=256)
    args = parser.parse_args()
    if args.oidc_proxy_port is not None and (
        args.host != "127.0.0.1" or not 0 < args.oidc_proxy_port <= 65535 or args.oidc_proxy_port == args.port
    ):
        parser.error("OIDC requires an IPv4 loopback bind and a distinct proxy port")
    gateway = None
    if args.gateway_endpoint is not None:
        endpoint = urlsplit(args.gateway_endpoint)
        key = os.environ.get("AIFINOPS_AZURE_OPENAI_KEY")
        if endpoint.scheme != "https" or not endpoint.hostname or endpoint.username or endpoint.fragment:
            parser.error("gateway endpoint must be an HTTPS URL without credentials or fragments")
        if not all((args.oidc_proxy_port, args.gateway_db, key)):
            parser.error("gateway requires OIDC, a SQLite path, and AIFINOPS_AZURE_OPENAI_KEY")
        limits = (args.gateway_monthly_micros, args.gateway_call_micros, args.gateway_output_tokens)
        if any(value is None or not 0 < value <= 2**63 - 1 for value in limits):
            parser.error("gateway limits must be positive integers")
        gateway = Gateway(
            args.gateway_endpoint, key, args.gateway_db, *limits
        )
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
        server.auth_url = (
            f"http://127.0.0.1:{args.oidc_proxy_port}/oauth2/auth" if args.oidc_proxy_port else None
        )
        server.gateway = gateway
        server.report_body = json.dumps(report).encode()
        print(f"AI FinOps console at http://{args.host}:{server.server_port}", flush=True)
        server.serve_forever()
