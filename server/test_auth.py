"""Run: python3 -m unittest discover -s server"""
import base64
import http.client
import os
import tempfile
import threading
import time
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlencode

TMP = tempfile.TemporaryDirectory()
ROOT = Path(TMP.name).resolve()
os.environ.update(
    AUTH_FILE=str(ROOT / "home" / "auth.json"),
    DIST_DIR=str(ROOT / "dist"),
    DATA_DIR=str(ROOT / "data"),
)

import auth  # noqa: E402
import server  # noqa: E402

PASSWORD = "correct horse ñ battery"
SECRET = base64.b32encode(b"12345678901234567890").decode()
CSRF = {"X-Requested-With": "garmin-stats"}


class AuthTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        (ROOT / "dist" / "data").mkdir(parents=True)
        (ROOT / "data").mkdir()
        (ROOT / "dist" / "index.html").write_text("PRIVATE app")
        for folder in (ROOT / "data", ROOT / "dist" / "data"):
            (folder / "stats.json").write_text('"PRIVATE"')
        cls.enterClassContext(patch.object(auth, "PBKDF2_ITERATIONS", 1000))
        cls.enterClassContext(patch.object(server.Handler, "log_message", lambda *a: None))
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def setUp(self):
        server.AUTH = auth.Auth()
        auth.save_credentials(PASSWORD, SECRET)

    def request(self, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.httpd.server_port, timeout=10)
        conn.request(method, path, body, headers or {})
        res = conn.getresponse()
        text = res.read().decode()
        conn.close()
        return res, text

    def login(self, password=PASSWORD, code=None, headers=None):
        code = code or auth.totp(SECRET, int(time.time()) // 30)
        return self.request("POST", "/login", urlencode({"password": password, "code": code}), headers)[0]

    def wrong_code(self):
        step = int(time.time()) // 30
        near = {auth.totp(SECRET, s) for s in range(step - 2, step + 4)}
        return next(c for c in (f"{n:06d}" for n in range(10)) if c not in near)

    def session(self):
        res = self.login()
        self.assertEqual((res.status, res.headers["Location"]), (303, "/"))
        return {"Cookie": res.headers["Set-Cookie"].split(";")[0]}

    def test_totp_rfc6238_vectors(self):
        for now, code in ((59, "287082"), (1111111109, "081804"), (20000000000, "353130")):
            self.assertEqual(auth.totp(SECRET, now // 30), code)

    def test_everything_is_private_without_session(self):
        paths = ("/", "/index.html", "/plan", "/data/stats.json", "/./data/stats.json",
                 "//data/stats.json", "/%64ata/stats.json", "/login/../data/stats.json",
                 "/login/", "/api/sync")
        for method in ("GET", "HEAD"):
            for path in paths:
                for headers in ({}, {"Cookie": f"{server.SESSION_COOKIE}=forged"}):
                    with self.subTest(method=method, path=path, headers=headers):
                        res, text = self.request(method, path, headers=headers)
                        self.assertIn(res.status, (303, 401))
                        self.assertNotIn("PRIVATE", text)
        self.assertEqual(self.request("POST", "/api/sync", headers=CSRF)[0].status, 401)

    def test_session_gives_access_until_logout(self):
        cookie = self.session()
        for path in ("/", "/plan", "/data/stats.json"):
            self.assertIn("PRIVATE", self.request("GET", path, headers=cookie)[1])
        self.assertEqual(self.request("POST", "/api/logout", headers=cookie)[0].status, 403)
        self.assertEqual(self.request("POST", "/api/logout", headers=cookie | CSRF)[0].status, 204)
        self.assertEqual(self.request("GET", "/data/stats.json", headers=cookie)[0].status, 401)

    def test_both_factors_are_required(self):
        self.assertEqual(self.login(password="wrong").status, 401)
        self.assertEqual(self.login(code=self.wrong_code()).status, 401)
        self.assertEqual(self.login(code="１２３４５６").status, 401)

    def test_code_works_once(self):
        code = auth.totp(SECRET, int(time.time()) // 30)
        self.assertEqual(self.login(code=code).status, 303)
        self.assertEqual(self.login(code=code).status, 401)

    def test_blocks_after_failures(self):
        for _ in range(auth.MAX_FAILURES):
            self.assertEqual(self.login(password="wrong").status, 401)
        self.assertEqual(self.login().status, 429)

    def test_sessions_end_on_expiry_and_on_new_setup(self):
        token = self.session()["Cookie"].split("=", 1)[1]
        self.assertTrue(server.AUTH.valid(token))
        with patch.object(auth.time, "time", return_value=time.time() + auth.SESSION_SECONDS + 1):
            self.assertFalse(server.AUTH.valid(token))
        auth.save_credentials(PASSWORD, SECRET)
        self.assertFalse(server.AUTH.valid(token))

    def test_closed_when_not_configured(self):
        auth.AUTH_FILE.unlink()
        self.assertEqual(self.login().status, 503)
        self.assertEqual(self.request("GET", "/data/stats.json")[0].status, 401)

    def test_cookie_flags_and_file_mode(self):
        cookie = self.login(headers={"X-Forwarded-Proto": "https"}).headers["Set-Cookie"]
        for flag in ("HttpOnly", "SameSite=Lax", "Secure"):
            self.assertIn(flag, cookie)
        self.assertEqual(auth.AUTH_FILE.stat().st_mode & 0o777, 0o600)


if __name__ == "__main__":
    unittest.main()
