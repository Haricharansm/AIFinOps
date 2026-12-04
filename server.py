import contextlib
import json
import os
import re
import secrets
import time
from threading import Lock
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import HTTPRedirectHandler, Request, build_opener

ROOT = Path(__file__).parent
SESSIONS = {}
SESSION_LOCK = Lock()
PROVIDERS = {"openai", "anthropic", "azure", "aws", "gcp"}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def checked(fields, name, pattern):
    value = fields.get(name, "")
    if not isinstance(value, str) or not re.fullmatch(pattern, value):
        raise ValueError(f"Enter a valid {name}.")
    return value


def provider_request(provider, fields, prompt=None):
    key = checked(fields, "credential", r"[!-~]{1,8192}")
    headers = {"Content-Type": "application/json", "Authorization": f"Bearer {key}"}
    body = None
    if provider == "openai":
        url = "https://api.openai.com/v1/models"
        if prompt is not None:
            url = "https://api.openai.com/v1/responses"
            body = {"model": fields["model"], "input": prompt, "max_output_tokens": 256}
    elif provider == "anthropic":
        headers = {"Content-Type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01"}
        url = "https://api.anthropic.com/v1/models?limit=1"
        if prompt is not None:
            url = "https://api.anthropic.com/v1/messages"
            body = {"model": fields["model"], "messages": [{"role": "user", "content": prompt}], "max_tokens": 256}
    elif provider == "azure":
        resource = checked(fields, "resource", r"[a-zA-Z0-9-]{1,63}")
        url = f"https://{resource}.openai.azure.com/openai/v1/models"
        headers = {"Content-Type": "application/json", "api-key": key}
        if prompt is not None:
            url = f"https://{resource}.openai.azure.com/openai/v1/chat/completions"
            body = {"model": fields["model"], "messages": [{"role": "user", "content": prompt}], "max_completion_tokens": 256}
    elif provider == "aws":
        region = checked(fields, "region", r"[a-z]{2}-(?:[a-z]+-)+[0-9]")
        model = quote(checked(fields, "model", r"[a-zA-Z0-9._:/-]{1,250}"), safe="")
        url = f"https://bedrock-runtime.{region}.amazonaws.com/model/{model}/converse"
        body = {"messages": [{"role": "user", "content": [{"text": prompt or "Reply with OK."}]}],
                "inferenceConfig": {"maxTokens": 256 if prompt is not None else 8}}
    else:
        region = checked(fields, "region", r"global|[a-z]+-[a-z]+[0-9]")
        project = checked(fields, "project", r"[a-z][a-z0-9-]{4,62}|[0-9]{5,25}")
        model = checked(fields, "model", r"[a-zA-Z0-9._-]{1,150}")
        host = "aiplatform.googleapis.com" if region == "global" else f"{region}-aiplatform.googleapis.com"
        url = f"https://{host}/v1/projects/{project}/locations/{region}/publishers/google/models/{model}:generateContent"
        body = {"contents": [{"role": "user", "parts": [{"text": prompt or "Reply with OK."}]}],
                "generationConfig": {"maxOutputTokens": 256 if prompt is not None else 16}}
    data = json.dumps(body).encode() if body is not None else None
    with build_opener(NoRedirect()).open(Request(url, data=data, headers=headers), timeout=25) as response:
        result = json.loads(response.read(2000000))
    if prompt is None:
        return {}
    if provider == "openai":
        parts = [part.get("text", "") for item in result.get("output", []) for part in item.get("content", [])]
    elif provider == "anthropic":
        parts = [item.get("text", "") for item in result.get("content", [])]
    elif provider == "azure":
        parts = [item.get("message", {}).get("content") or "" for item in result.get("choices", [])]
    elif provider == "aws":
        parts = [item.get("text", "") for item in result.get("output", {}).get("message", {}).get("content", [])]
    else:
        parts = [part.get("text", "") for item in result.get("candidates", [])
                 for part in item.get("content", {}).get("parts", []) if not part.get("thought")]
    return {"text": "\n".join(filter(None, parts)) or "The provider returned no text."}


class Handler(BaseHTTPRequestHandler):
    def send(self, status, data, kind="application/json"):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
        if getattr(self, "new_session", None):
            secure = "; Secure" if self.headers.get("X-Forwarded-Proto") == "https" else ""
            self.send_header("Set-Cookie", f"relay={self.new_session}; Path=/; HttpOnly; SameSite=Strict{secure}")
        self.end_headers()
        with contextlib.suppress(BrokenPipeError, ConnectionResetError):
            self.wfile.write(data)

    def json(self, status, data):
        self.send(status, json.dumps(data).encode())

    def session(self):
        cookie = SimpleCookie(self.headers.get("Cookie", ""))
        sid = cookie["relay"].value if "relay" in cookie else None
        now = time.monotonic()
        # Reuse the session only while its browser has been active within the past hour.
        with SESSION_LOCK:
            for expired, (last_seen, _) in list(SESSIONS.items()):
                if now - last_seen > 3600:
                    SESSIONS.pop(expired, None)
            if sid not in SESSIONS:
                sid = self.new_session = secrets.token_urlsafe(32)
            _, stored = SESSIONS.get(sid, (now, {}))
            SESSIONS[sid] = (now, stored)
            return stored

    def local_host(self):
        port = self.server.server_port
        return self.headers.get("Host") in {f"127.0.0.1:{port}", f"localhost:{port}"}

    def do_GET(self):
        if not self.local_host():
            return self.json(403, {"error": "Open the console using localhost or 127.0.0.1."})
        if self.path == "/api/connections":
            return self.json(200, {"connections": {name: item["model"] for name, item in self.session().items()}})
        files = {"/": ("index.html", "text/html"), "/style.css": ("style.css", "text/css"),
                 "/app.js": ("app.js", "text/javascript")}
        if self.path not in files:
            return self.json(404, {"error": "Page not found."})
        name, kind = files[self.path]
        self.send(200, (ROOT / name).read_bytes(), kind + "; charset=utf-8")

    def do_POST(self):
        if not self.local_host():
            return self.json(403, {"error": "Request host rejected."})
        origin = self.headers.get("Origin")
        if origin and origin != f"http://{self.headers.get('Host')}":
            return self.json(403, {"error": "Request origin rejected."})
        if self.path not in {"/api/connect", "/api/disconnect", "/api/run"}:
            return self.json(404, {"error": "Endpoint not found."})
        if self.headers.get_content_type() != "application/json" or self.headers.get("Sec-Fetch-Site") in {"cross-site", "same-site"}:
            return self.json(403, {"error": "Request origin rejected."})
        try:
            size = int(self.headers.get("Content-Length", 0))
            if not 0 < size < 20000:
                return self.json(400, {"error": "Invalid request size."})
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                raise ValueError("Invalid request.")
            provider = data.get("provider")
            if not isinstance(provider, str) or provider not in PROVIDERS:
                raise ValueError("Choose a supported provider.")
            stored = self.session()
            if self.path == "/api/connect":
                checked(data, "model", r"[a-zA-Z0-9._:/-]{1,250}")
                provider_request(provider, data)
                stored[provider] = data
                result = {"model": data["model"]}
            elif self.path == "/api/disconnect":
                stored.pop(provider, None)
                result = {}
            else:
                if provider not in stored:
                    raise ValueError("Connect this provider first.")
                prompt = data.get("prompt")
                if not isinstance(prompt, str) or not 0 < len(prompt.strip()) <= 4000:
                    raise ValueError("Enter between 1 and 4,000 characters.")
                result = provider_request(provider, stored[provider], prompt)
            return self.json(200, result)
        except ValueError as error:
            message = str(error) if type(error) is ValueError else "Invalid JSON or provider response."
            return self.json(400, {"error": message})
        except HTTPError as error:
            code = error.code
            error.close()
            return self.json(502, {"error": f"Provider returned HTTP {code}. Check credential, model access, region, and quota."})
        except (URLError, TimeoutError, OSError):
            return self.json(502, {"error": "Could not reach the provider. Try again."})


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", int(os.environ.get("PORT", "3000"))), Handler).serve_forever()
