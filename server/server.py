#!/usr/bin/env python3
"""
Minimal HTTP server for the Garmin dashboard (stdlib only).

- Serves the built frontend (dist/) with SPA fallback to index.html.
- Serves synced data from public/data/ under /data/.
- POST /api/sync  -> runs `cd fetch && python sync.py` in the background.
- GET  /api/sync  -> sync status + tail of the log.
- GET/POST /login -> two-factor login page (see auth.py).
- POST /api/logout -> closes the session.

Everything except /login requires a session, the frontend bundle included.

Only clients from private/loopback/link-local addresses are accepted
unless ALLOW_PUBLIC_CLIENTS=1.
"""
from __future__ import annotations

import ipaddress
import json
import os
import subprocess
import sys
import threading
import time
from collections import deque
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from http.cookies import CookieError, SimpleCookie
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from auth import AUTH_FILE, SESSION_SECONDS, Auth, load_credentials

ROOT = Path(__file__).resolve().parent.parent
DIST_DIR = Path(os.getenv("DIST_DIR", ROOT / "dist")).resolve()
DATA_DIR = Path(os.getenv("DATA_DIR", ROOT / "public" / "data")).resolve()
FETCH_DIR = ROOT / "fetch"
HOST = os.getenv("HOST", "0.0.0.0")
PORT = int(os.getenv("PORT", "8080"))
ALLOW_PUBLIC_CLIENTS = os.getenv("ALLOW_PUBLIC_CLIENTS") == "1"
LOGIN_HTML = (Path(__file__).resolve().parent / "login.html").read_text(encoding="utf-8")
SESSION_COOKIE = "garmin_stats_session"
MAX_LOGIN_BODY = 4096
LOGIN_ERRORS = {
    "invalid": (401, "Contraseña o código incorrectos. Cada código sirve una sola vez."),
    "blocked": (429, "Demasiados intentos fallidos. Espera 15 minutos."),
    "setup": (503, "Acceso sin configurar. Ejecuta en el servidor: python3 server/auth.py setup"),
}


class SyncJob:
    """Runs sync.py in a background thread; only one run at a time."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.running = False
        self.exit_code: int | None = None
        self.started_at: float | None = None
        self.finished_at: float | None = None
        self.log: deque[str] = deque(maxlen=200)

    def start(self) -> bool:
        with self._lock:
            if self.running:
                return False
            self.running = True
            self.exit_code = None
            self.started_at = time.time()
            self.finished_at = None
            self.log.clear()
        threading.Thread(target=self._run, daemon=True).start()
        return True

    def _run(self) -> None:
        code = -1
        try:
            proc = subprocess.Popen(
                [sys.executable, "-u", "sync.py"],
                cwd=FETCH_DIR,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
            )
            assert proc.stdout is not None
            for line in proc.stdout:
                line = line.rstrip()
                self.log.append(line)
                print(f"[sync] {line}", flush=True)
            code = proc.wait()
        except Exception as e:  # noqa: BLE001
            self.log.append(f"ERROR launching sync: {e}")
        finally:
            with self._lock:
                self.exit_code = code
                self.finished_at = time.time()
                self.running = False

    def status(self) -> dict:
        with self._lock:
            return {
                "running": self.running,
                "exitCode": self.exit_code,
                "startedAt": self.started_at,
                "finishedAt": self.finished_at,
                "log": list(self.log)[-30:],
            }


SYNC = SyncJob()
AUTH = Auth()


def client_allowed(addr: str) -> bool:
    if ALLOW_PUBLIC_CLIENTS:
        return True
    try:
        ip = ipaddress.ip_address(addr.split("%")[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return ip.is_private or ip.is_loopback or ip.is_link_local


class Handler(SimpleHTTPRequestHandler):
    server_version = "GarminStats"
    sys_version = ""

    # ── helpers ──────────────────────────────────────────────────────────
    def _guard(self) -> bool:
        if client_allowed(self.client_address[0]):
            return True
        self.send_error(403, "Only accessible from the local network")
        return False

    def _json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _path(self) -> str:
        return unquote(urlparse(self.path).path)

    # ── authentication ───────────────────────────────────────────────────
    def _token(self) -> str | None:
        try:
            morsel = SimpleCookie(self.headers.get("Cookie", "")).get(SESSION_COOKIE)
        except CookieError:
            return None
        return morsel.value if morsel else None

    def _require_session(self) -> bool:
        if AUTH.valid(self._token()):
            return True
        if self.command == "POST" or self._path().startswith(("/api/", "/data/")):
            self._json(401, {"error": "login required"})
        else:
            self._redirect("/login")
        return False

    def _set_cookie(self, value: str, max_age: int) -> None:
        cookie = f"{SESSION_COOKIE}={value}; Path=/; Max-Age={max_age}; HttpOnly; SameSite=Lax"
        # Set by the HTTPS reverse proxy. Over plain HTTP a Secure cookie would be dropped.
        if self.headers.get("X-Forwarded-Proto") == "https":
            cookie += "; Secure"
        self.send_header("Set-Cookie", cookie)

    def _redirect(self, location: str, token: str | None = None) -> None:
        self.send_response(303)
        self.send_header("Location", location)
        self.send_header("Content-Length", "0")
        if token:
            self._set_cookie(token, SESSION_SECONDS)
        self.end_headers()

    def _login_page(self, error: str = "") -> None:
        status, message = LOGIN_ERRORS.get(error, (200, ""))
        alert = f'<p role="alert">{message}</p>' if message else ""
        body = LOGIN_HTML.replace("<!--MESSAGE-->", alert).encode()
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header(
            "Content-Security-Policy",
            "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; "
            "base-uri 'none'; frame-ancestors 'none'",
        )
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _login(self) -> None:
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            length = -1
        if not 0 <= length <= MAX_LOGIN_BODY:
            self.send_error(400)
            return
        form = parse_qs(self.rfile.read(length).decode("utf-8", "replace"))
        token, error = AUTH.login(
            self.client_address[0], form.get("password", [""])[0], form.get("code", [""])[0]
        )
        if token:
            self._redirect("/", token)
        else:
            self._login_page(error)

    # ── routing ──────────────────────────────────────────────────────────
    def do_GET(self) -> None:
        if not self._guard():
            return
        if self._path() == "/login":
            self._login_page("" if load_credentials() else "setup")
            return
        if not self._require_session():
            return
        if self._path() == "/api/sync":
            self._json(200, SYNC.status())
            return
        super().do_GET()

    def do_HEAD(self) -> None:
        if not self._guard() or not self._require_session():
            return
        super().do_HEAD()

    def do_POST(self) -> None:
        if not self._guard():
            return
        path = self._path()
        if path == "/login":
            self._login()
            return
        if not self._require_session():
            return
        # Other sites cannot send a custom header without CORS permission (CSRF)
        if self.headers.get("X-Requested-With") != "garmin-stats":
            self.send_error(403)
            return
        if path == "/api/logout":
            AUTH.logout(self._token())
            self.send_response(204)
            self._set_cookie("", 0)
            self.end_headers()
            return
        if path != "/api/sync":
            self.send_error(404)
            return
        started = SYNC.start()
        self._json(202 if started else 409, SYNC.status())

    # ── static files ─────────────────────────────────────────────────────
    def translate_path(self, path: str) -> str:
        p = unquote(urlparse(path).path)
        if p.startswith("/data/"):
            base, rel, spa = DATA_DIR, p[len("/data/"):], False
        else:
            base, rel, spa = DIST_DIR, p.lstrip("/"), True
        target = (base / rel).resolve()
        if not target.is_relative_to(base):
            return str(base / "__forbidden__")
        if spa and not target.exists():
            return str(DIST_DIR / "index.html")
        return str(target)

    def list_directory(self, path):  # no directory listings
        self.send_error(404)
        return None

    def end_headers(self) -> None:
        p = self._path()
        if p.startswith(("/data/", "/api/")) or p == "/login":
            # Private: never leave a copy on disk
            self.send_header("Cache-Control", "no-store")
        elif not p.startswith("/assets/"):
            # index.html must never be stale
            self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()


def main() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    httpd = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"Serving {DIST_DIR} on http://{HOST}:{PORT} (data: {DATA_DIR})", flush=True)
    if load_credentials() is None:
        print(f"Login not configured ({AUTH_FILE}): nobody can enter. "
              "Run: python3 server/auth.py setup", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
