#!/usr/bin/env python3
"""
Single-user login with two factors: password + TOTP (RFC 6238).

Run `python3 server/auth.py setup` once to choose the password and link an
authenticator app. Running it again replaces both and closes every session.

The credentials file lives outside the project (never under public/ or dist/).
"""
from __future__ import annotations

import base64
import getpass
import hashlib
import hmac
import json
import os
import secrets
import struct
import sys
import threading
import time
from pathlib import Path
from urllib.parse import quote

AUTH_FILE = Path(
    os.getenv("AUTH_FILE") or Path.home() / ".garmin-stats" / "auth.json"
).expanduser()

SESSION_SECONDS = 7 * 24 * 3600
MAX_FAILURES = 5
FAILURE_WINDOW = 15 * 60
MIN_PASSWORD_LENGTH = 12
PBKDF2_ITERATIONS = 600_000
TOTP_STEP = 30


def hash_password(password: str, salt: bytes, iterations: int) -> bytes:
    return hashlib.pbkdf2_hmac("sha256", password.encode(), salt, iterations)


def totp(secret: str, step: int) -> str:
    digest = hmac.new(base64.b32decode(secret), struct.pack(">Q", step), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    number = struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF
    return f"{number % 1_000_000:06d}"


def matching_step(secret: str, code: str, now: float) -> int | None:
    """Time step the code belongs to, allowing one step of clock drift."""
    current = int(now) // TOTP_STEP
    found = None
    for step in (current - 1, current, current + 1):
        if hmac.compare_digest(totp(secret, step).encode(), code.encode()):
            found = step
    return found


def load_credentials() -> dict | None:
    try:
        return json.loads(AUTH_FILE.read_text())
    except FileNotFoundError:
        return None


def save_credentials(password: str, secret: str) -> None:
    salt = secrets.token_bytes(16)
    payload = {
        "salt": salt.hex(),
        "iterations": PBKDF2_ITERATIONS,
        "passwordHash": hash_password(password, salt, PBKDF2_ITERATIONS).hex(),
        "totpSecret": secret,
    }
    AUTH_FILE.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    tmp = AUTH_FILE.with_suffix(".tmp")
    tmp.unlink(missing_ok=True)
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(payload, f)
    os.replace(tmp, AUTH_FILE)


class Auth:
    """Login attempts and sessions. Sessions live in memory: a restart closes them."""

    def __init__(self) -> None:
        # Login attempts run one at a time: this makes the failure counter and
        # the one-time use of codes race-free, and caps the hashing CPU cost.
        self._login_lock = threading.Lock()
        self._lock = threading.Lock()
        self._failures: dict[str, list[float]] = {}
        self._last_step: dict[str, int] = {}
        # token -> (expiry, password hash in force at login)
        self._sessions: dict[str, tuple[float, str]] = {}

    def login(self, client: str, password: str, code: str) -> tuple[str | None, str]:
        """Returns (session token, error). Error: '', 'setup', 'blocked' or 'invalid'."""
        with self._login_lock:
            now = time.time()
            credentials = load_credentials()
            if credentials is None:
                return None, "setup"

            self._failures = {
                ip: recent for ip, times in self._failures.items()
                if (recent := [t for t in times if now - t < FAILURE_WINDOW])
            }
            if len(self._failures.get(client, [])) >= MAX_FAILURES:
                return None, "blocked"

            # Check both factors every time, so the answer never tells which one failed
            stored = credentials["passwordHash"]
            digest = hash_password(
                password, bytes.fromhex(credentials["salt"]), credentials["iterations"]
            )
            password_ok = hmac.compare_digest(digest, bytes.fromhex(stored))
            step = matching_step(credentials["totpSecret"], "".join(code.split()), now)
            code_ok = step is not None and step > self._last_step.get(stored, -1)

            if not (password_ok and code_ok):
                self._failures.setdefault(client, []).append(now)
                return None, "invalid"

            self._last_step = {stored: step}
            self._failures.pop(client, None)
            token = secrets.token_urlsafe(32)
            with self._lock:
                self._sessions = {t: s for t, s in self._sessions.items() if s[0] > now}
                self._sessions[token] = (now + SESSION_SECONDS, stored)
            return token, ""

    def valid(self, token: str | None) -> bool:
        if not token:
            return False
        with self._lock:
            session = self._sessions.get(token)
        if session is None or session[0] <= time.time():
            return False
        credentials = load_credentials()
        return credentials is not None and credentials["passwordHash"] == session[1]

    def logout(self, token: str | None) -> None:
        with self._lock:
            self._sessions.pop(token or "", None)


def setup() -> int:
    if AUTH_FILE.exists():
        print(f"Ya existe una configuración en {AUTH_FILE}.")
        if input("¿Reemplazarla? Se cerrarán todas las sesiones [s/N]: ").strip().lower() != "s":
            return 1

    while True:
        password = getpass.getpass(f"Contraseña nueva (mínimo {MIN_PASSWORD_LENGTH} caracteres): ")
        if len(password) < MIN_PASSWORD_LENGTH:
            print("Demasiado corta.")
        elif getpass.getpass("Repite la contraseña: ") != password:
            print("No coinciden.")
        else:
            break

    secret = base64.b32encode(secrets.token_bytes(20)).decode()
    uri = f"otpauth://totp/{quote('Garmin Stats')}?secret={secret}&issuer={quote('Garmin Stats')}"
    print("\nAñade esta cuenta en tu app de autenticación:\n")
    try:
        import segno
        segno.make(uri).terminal(compact=True)
    except ImportError:
        print("(Para ver un código QR: python3 -m pip install segno)")
    print(f"\nClave manual: {secret}\n")

    while matching_step(secret, "".join(input("Código de 6 dígitos de la app: ").split()), time.time()) is None:
        print("Código incorrecto. Comprueba la hora del móvil y de este equipo.")

    save_credentials(password, secret)
    print(f"\nListo. Credenciales guardadas en {AUTH_FILE}")
    return 0


if __name__ == "__main__":
    if sys.argv[1:] != ["setup"]:
        sys.exit("Uso: python3 server/auth.py setup")
    try:
        sys.exit(setup())
    except (KeyboardInterrupt, EOFError):
        sys.exit("\nCancelado. No se ha guardado nada.")
