"""Persistent admission control for a fixed chat deployment."""

import json
import sqlite3
from datetime import datetime, timezone
from urllib.request import HTTPRedirectHandler, Request, build_opener


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def reserve(database, month, charge, limit):
    """Atomically reserve a full per-call allowance before calling the provider."""
    with sqlite3.connect(database) as connection:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS allowance (
                month TEXT PRIMARY KEY, reserved INTEGER NOT NULL
            )
        """)
        connection.execute("BEGIN IMMEDIATE")
        row = connection.execute("SELECT reserved FROM allowance WHERE month = ?", (month,)).fetchone()
        reserved = row[0] if row else 0
        if charge > limit - reserved:
            return False
        connection.execute("""
            INSERT INTO allowance VALUES (?, ?)
            ON CONFLICT(month) DO UPDATE SET reserved = excluded.reserved
        """, (month, reserved + charge))
    return True


class Gateway:
    def __init__(self, endpoint, key, database, monthly_limit, request_allowance, output_limit):
        self.endpoint = endpoint
        self.key = key
        self.database = database
        self.monthly_limit = monthly_limit
        self.request_allowance = request_allowance
        self.output_limit = output_limit

    def chat(self, prompt):
        payload = json.dumps({
            "messages": [{"role": "user", "content": prompt}],
            "max_completion_tokens": self.output_limit,
        }).encode()
        month = datetime.now(timezone.utc).strftime("%Y-%m")
        if not reserve(self.database, month, self.request_allowance, self.monthly_limit):
            return None
        request = Request(self.endpoint, data=payload, headers={
            "api-key": self.key,
            "Content-Type": "application/json",
        })
        with build_opener(NoRedirect()).open(request, timeout=30) as response:
            raw = response.read(2_000_001)
            if len(raw) > 2_000_000:
                raise ValueError("provider response exceeded the gateway limit")
            return json.loads(raw)
