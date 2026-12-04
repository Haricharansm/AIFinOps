"""Serve the local AI FinOps sample console."""

import argparse
import csv
import json
import os
import sqlite3
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import NamedTemporaryFile, TemporaryDirectory
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, Request, build_opener

from budgets import evaluate_budgets
from connections import status as connection_status, validate_key, write_snapshot
from gateway import Gateway, NoRedirect
from optimizer import evaluate
from reconcile import MATCH_FIELDS, USAGE_FIELDS, reconcile
from routing import load_routers, positive_integer

ROOT = Path(__file__).resolve().parent
ASSETS = {
    "/": ("index.html", "text/html"),
    "/compass.png": ("compass.png", "image/png"),
    "/console.css": ("console.css", "text/css"),
    "/console.js": ("console.js", "text/javascript"),
    "/sample-evaluation.json": ("sample-evaluation.json", "application/json"),
    "/sample-routes.json": ("sample-routes.json", "application/json"),
    "/sample-usage.csv": ("sample-usage.csv", "text/csv"),
    "/sample-billing.csv": ("sample-billing.csv", "text/csv"),
    "/sample-budgets.csv": ("sample-budgets.csv", "text/csv"),
}


def build_report(usage, billing, budgets=None, sample=False, usage_filter=None):
    report = reconcile(usage, billing, usage_filter)
    report["budgets"] = evaluate_budgets(report, budgets) if budgets else []
    report["sample"] = sample
    for row in report["usage"] + report["charges"]:
        row["source"]["file"] = Path(row["source"]["file"]).name
    return report


def save_report(path, body):
    """Replace the last saved report only after writing a complete snapshot."""
    with NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        temporary = Path(stream.name)
        try:
            stream.write(body)
            stream.flush()
            os.fsync(stream.fileno())
            stream.close()
            temporary.replace(path)
        finally:
            stream.close()
            temporary.unlink(missing_ok=True)


class ConsoleHandler(BaseHTTPRequestHandler):
    def authorized(self):
        self.groups = frozenset()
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
                if permitted:
                    self.groups = frozenset(
                        group.strip() for group in response.headers.get("X-Auth-Request-Groups", "").split(",")
                        if group.strip()
                    )
        except URLError as error:
            self.send_error(401 if getattr(error, "code", None) in {401, 403} else 503)
            return False
        if not permitted:
            self.send_error(401)
        return permitted

    def do_POST(self):
        if self.path == "/api/optimizer":
            if self.authorized():
                self.optimize()
            return
        if self.path == "/api/connections/key":
            if self.authorized():
                self.configure_connection_key()
            return
        if self.path == "/api/connections/sync":
            if self.authorized():
                self.sync_connections()
            return
        if self.path == "/api/import":
            if self.authorized():
                self.import_report()
            return
        if self.path not in {"/api/gateway/chat", "/api/routing/preview"}:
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
            if not isinstance(body, dict) or set(body) not in ({"prompt"}, {"prompt", "model"}):
                raise ValueError
            prompt = body["prompt"]
            alias = body.get("model")
            if not isinstance(prompt, str) or not prompt.strip():
                raise ValueError
            if "model" in body and (not isinstance(alias, str) or not alias):
                raise ValueError
            prompt.encode("utf-8")
        except ValueError:
            self.send_error(400)
            return

        gateway = getattr(self.server, "gateway", None)
        preview = self.path == "/api/routing/preview"
        if alias:
            router = self.server.routers.get(alias)
            if router is None:
                self.send_error(404, "Unknown router")
                return
            try:
                model, decision = router.select(prompt, self.groups)
            except PermissionError:
                self.send_error(403)
                return
            if preview:
                self.send_body(json.dumps(decision).encode(), "application/json")
                return
            gateway = model.gateway
        elif preview:
            self.send_error(400, "A router alias is required")
            return

        if gateway is None:
            self.send_error(503, "Live gateway is not configured")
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

    def import_report(self):
        if self.headers.get("Transfer-Encoding") or self.headers.get_content_type() != "application/json":
            self.send_error(415)
            return
        lengths = self.headers.get_all("Content-Length", [])
        if len(lengths) != 1 or not lengths[0].isascii() or not lengths[0].isdigit() or len(lengths[0]) > 9:
            self.send_error(400)
            return
        length = int(lengths[0])
        if not 0 < length <= 12 * 1024 * 1024:
            self.send_error(413)
            return
        try:
            payload = json.loads(self.rfile.read(length))
            required = {"usage", "billing"}
            if not isinstance(payload, dict) or not required <= payload.keys() <= required | {"budgets", "save"}:
                raise ValueError("Provide usage and billing CSVs, with an optional budgets CSV.")
            save = payload.pop("save", False)
            if type(save) is not bool:
                raise ValueError("Save must be true or false.")
            if save and self.server.report_store is None:
                raise ValueError("Saved reports are disabled on this server.")
            if any(not isinstance(content, str) or not content.strip() for content in payload.values()):
                raise ValueError("Each CSV must contain text.")
            with TemporaryDirectory() as directory:
                paths = {kind: Path(directory) / f"{kind}.csv" for kind in payload}
                for kind, path in paths.items():
                    with path.open("w", encoding="utf-8", newline="") as stream:
                        stream.write(payload[kind])
                try:
                    report = build_report(paths["usage"], paths["billing"], paths.get("budgets"))
                except (ValueError, csv.Error) as error:
                    raise ValueError(str(error).replace(directory + os.sep, "")) from error
        except (ValueError, UnicodeError) as error:
            self.send_body(json.dumps({"error": str(error)}).encode(), "application/json", status=400)
            return
        except OSError:
            self.send_error(500, "CSV import unavailable")
            return
        body = json.dumps(report).encode()
        if save:
            try:
                save_report(self.server.report_store, body)
            except OSError:
                self.send_error(500, "Unable to save the report")
                return
        self.send_body(body, "application/json")

    def optimize(self):
        if self.headers.get("Transfer-Encoding") or self.headers.get_content_type() != "application/json":
            self.send_error(415)
            return
        try:
            lengths = self.headers.get_all("Content-Length", [])
            if len(lengths) != 1 or not 0 < int(lengths[0]) <= 2 * 1024 * 1024:
                raise ValueError("Evaluation requests must be under 2 MiB.")
            result = evaluate(json.loads(self.rfile.read(int(lengths[0]))))
        except ValueError as error:
            self.send_body(json.dumps({"error": str(error)}).encode(), "application/json", status=400)
            return
        self.send_body(json.dumps(result).encode(), "application/json")

    def configure_connection_key(self):
        if not self.server.connection_key_setup:
            self.send_error(404)
            return
        port = self.server.server_port
        origins = {f"http://127.0.0.1:{port}", f"http://localhost:{port}"}
        host = self.headers.get("Host", "")
        if f"http://{host}" not in origins or self.headers.get("Origin", f"http://{host}") not in origins:
            self.send_error(403)
            return
        if self.headers.get("Transfer-Encoding") or self.headers.get_content_type() != "application/json":
            self.send_error(415)
            return
        try:
            lengths = self.headers.get_all("Content-Length", [])
            if len(lengths) != 1 or not 0 < int(lengths[0]) <= 4096:
                raise ValueError("Invalid request length.")
            body = json.loads(self.rfile.read(int(lengths[0])))
            if not isinstance(body, dict) or set(body) != {"provider", "key"} or not isinstance(body["provider"], str):
                raise ValueError("Choose a provider and enter a key.")
            validate_key(body["provider"], body["key"])
        except ValueError as error:
            self.send_body(json.dumps({"error": str(error)}).encode(), "application/json", status=400)
            return
        self.server.connection_keys[body["provider"]] = body["key"]
        self.send_body(b'{"validated":true}', "application/json")

    def sync_connections(self):
        if not self.server.connections_enabled:
            self.send_error(404)
            return
        if self.headers.get("Transfer-Encoding") or self.headers.get_content_type() != "application/json":
            self.send_error(415)
            return
        try:
            lengths = self.headers.get_all("Content-Length", [])
            if len(lengths) != 1 or not 0 < int(lengths[0]) <= 4096:
                raise ValueError("Invalid request length.")
            payload = json.loads(self.rfile.read(int(lengths[0])))
            if (not isinstance(payload, dict) or set(payload) != {"providers", "from", "through"}
                    or not isinstance(payload["providers"], list)
                    or not all(isinstance(item, str) for item in payload["providers"])
                    or not all(isinstance(payload[field], str) for field in ("from", "through"))):
                raise ValueError("Provide provider identifiers and an inclusive date range.")
            with TemporaryDirectory() as directory:
                directory = Path(directory)
                billing = write_snapshot(directory, payload["providers"], payload["from"], payload["through"],
                                         self.server.connection_keys.copy())
                usage = self.server.connection_usage
                if usage is None:
                    usage = directory / "usage.csv"
                    usage.write_text(",".join(MATCH_FIELDS + USAGE_FIELDS) + "\n", encoding="utf-8")
                def in_scope(event):
                    return (
                        event["provider"] in payload["providers"]
                        and payload["from"] <= event["date"] <= payload["through"]
                    )

                report = build_report(usage, billing, self.server.connection_budgets, usage_filter=in_scope)
                report["connection_sources"] = payload["providers"]
        except (ValueError, OverflowError) as error:
            self.send_body(json.dumps({"error": str(error)}).encode(), "application/json", status=400)
            return
        except (OSError, csv.Error):
            self.send_error(500, "Unable to build the connected report")
            return
        self.send_body(json.dumps(report).encode(), "application/json")

    def do_GET(self):
        if not self.authorized():
            return
        path = urlsplit(self.path).path
        if path == "/api/connections":
            body = json.dumps({"enabled": self.server.connections_enabled, "key_setup": self.server.connection_key_setup,
                               "providers": connection_status(self.server.connection_keys)}).encode()
            media_type = "application/json"
        elif path == "/api/routing":
            entries = [
                router.describe() for router in self.server.routers.values()
                if not router.groups or router.groups.intersection(self.groups)
            ]
            body = json.dumps(entries).encode()
            media_type = "application/json"
        elif path == "/api/report":
            body = self.server.report_body
            if self.server.report_store is not None:
                try:
                    body = self.server.report_store.read_bytes()
                except FileNotFoundError:
                    pass
                except OSError:
                    self.send_error(500, "Unable to read the saved report")
                    return
            media_type = "application/json"
        elif path in ASSETS:
            name, media_type = ASSETS[path]
            body = (ROOT / name).read_bytes()
        else:
            self.send_error(404)
            return

        self.send_body(body, media_type)

    def send_body(self, body, media_type, status=200):
        self.send_response(status)
        self.send_header("Content-Type", media_type if media_type == "image/png" else f"{media_type}; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if self.path == "/api/report" and self.server.report_store is not None:
            self.send_header("X-AIFinOps-Save-Enabled", "true")
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=3000)
    parser.add_argument("--usage", type=Path, help="Normalized usage CSV")
    parser.add_argument("--billing", type=Path, help="Normalized billing CSV")
    parser.add_argument("--budgets", type=Path, help="Optional monthly budget CSV")
    parser.add_argument("--enable-connections", action="store_true", help="Enable server-configured billing sync")
    parser.add_argument("--report-store", type=Path, help="Local JSON file for the last saved import")
    parser.add_argument("--oidc-proxy-port", type=int, help="Loopback OAuth2 Proxy port")
    parser.add_argument("--gateway-endpoint", help="Fixed HTTPS Azure OpenAI chat completions URL")
    parser.add_argument("--router-config", type=Path, help="Operator-managed model and router JSON")
    parser.add_argument("--router-live", action="store_true", help="Enable live calls through configured routes")
    parser.add_argument("--gateway-db", type=Path)
    parser.add_argument("--gateway-monthly-micros", type=int)
    parser.add_argument("--gateway-call-micros", type=int)
    parser.add_argument("--gateway-output-tokens", type=int, default=256)
    args = parser.parse_args()
    if args.oidc_proxy_port is not None and (
        args.host != "127.0.0.1" or not 0 < args.oidc_proxy_port <= 65535 or args.oidc_proxy_port == args.port
    ):
        parser.error("OIDC requires an IPv4 loopback bind and a distinct proxy port")
    if args.enable_connections and args.host != "127.0.0.1":
        parser.error("--enable-connections requires the loopback bind")
    if args.report_store is not None and (args.host != "127.0.0.1" or args.oidc_proxy_port is not None):
        parser.error("--report-store is available for local loopback use only")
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
    if args.router_live and not all((args.router_config, args.oidc_proxy_port, args.gateway_db)):
        parser.error("--router-live requires --router-config, --oidc-proxy-port, and --gateway-db")
    try:
        config = json.loads((args.router_config or ROOT / "sample-routes.json").read_text(encoding="utf-8"))
        routers = load_routers(
            config, args.gateway_db if args.router_live else None,
            positive_integer(args.gateway_monthly_micros) if args.router_live else None,
        )
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        parser.error(f"invalid router configuration: {error}")
    if (args.usage is None) != (args.billing is None) and not (args.enable_connections and args.billing is None):
        parser.error("--usage and --billing must be provided together")
    sample = args.billing is None
    try:
        report = build_report(
            ROOT / "sample-usage.csv" if sample else args.usage,
            args.billing or ROOT / "sample-billing.csv",
            args.budgets or (ROOT / "sample-budgets.csv" if sample else None),
            sample=sample,
        )
    except (OSError, ValueError, csv.Error) as error:
        parser.exit(1, f"Unable to load the report: {error}\n")
    with ThreadingHTTPServer((args.host, args.port), ConsoleHandler) as server:
        server.auth_url = (
            f"http://127.0.0.1:{args.oidc_proxy_port}/oauth2/auth" if args.oidc_proxy_port else None
        )
        server.gateway = gateway
        server.connections_enabled = args.enable_connections
        server.connection_key_setup = args.enable_connections and args.oidc_proxy_port is None
        server.connection_keys = {}
        server.connection_usage = args.usage.resolve() if args.usage else None
        server.connection_budgets = args.budgets.resolve() if args.budgets else None
        server.routers = routers
        server.report_store = args.report_store
        server.report_body = json.dumps(report).encode()
        print(f"AI FinOps console at http://{args.host}:{server.server_port}", flush=True)
        server.serve_forever()
