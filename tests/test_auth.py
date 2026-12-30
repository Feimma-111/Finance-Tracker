"""The passcode lock: hashing, first-run setup, sign in/out, lockout, and protection."""

import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from unittest import mock

from tests import support  # noqa: F401  (lowers the hash rounds for tests)
from finance_tracker import auth
from finance_tracker.store import Store

try:
    from fastapi.testclient import TestClient
    from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

    from finance_tracker.api import TRUSTED_PROXIES, create_app, serve
except (ImportError, RuntimeError):  # RuntimeError: fastapi without httpx (requirements-dev.txt)
    TestClient = None

from tests.test_prices import FakeProvider


class HashingTests(unittest.TestCase):
    def test_hash_and_verify(self):
        stored = auth.hash_passcode("135790")
        self.assertNotIn("135790", stored)               # never stored as-is
        self.assertTrue(stored.startswith("pbkdf2_sha256$"))
        self.assertTrue(auth.verify_passcode("135790", stored))
        self.assertFalse(auth.verify_passcode("135791", stored))
        self.assertNotEqual(stored, auth.hash_passcode("135790"))  # random salt each time
        self.assertFalse(auth.verify_passcode("135790", "garbage"))

    def test_validation(self):
        self.assertEqual(auth.validate_passcode(" 012345 "), "012345")
        for bad in ["12345", "1234567", "12a456", "", "١٢٣٤٥٦"]:  # last: non-ASCII digits
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    auth.validate_passcode(bad)

    def test_lockout_schedule(self):
        self.assertEqual([auth.lockout_seconds(n) for n in range(4, 9)], [0, 30, 60, 120, 240])
        self.assertEqual(auth.lockout_seconds(50), auth.MAX_LOCKOUT)

    def test_reset_from_the_mac(self):
        with Store(":memory:") as store:
            store.set_passcode_hash(auth.hash_passcode("111111"))
            store.add_session("abc", "phone")
            store.clear_passcode()
            self.assertIsNone(store.passcode_hash())
            self.assertEqual(store.session_count(), 0)


@unittest.skipIf(TestClient is None, "install requirements-dev.txt to test the web API")
class LockTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.db = os.path.join(self.folder.name, "finance.db")
        self.app = create_app(self.db, provider=FakeProvider({}), today=lambda: date(2026, 11, 22), static_dir=None)
        self.client = TestClient(self.app)

    def tearDown(self):
        self.client.close()
        self.folder.cleanup()

    def other_device(self):
        return TestClient(self.app)

    def test_everything_is_locked_until_a_passcode_is_set(self):
        self.assertEqual(self.client.get("/api/auth/status").json(), {"passcode_set": False, "signed_in": False})
        for path in ["/api/profile", "/api/transactions", "/api/settings", "/api/transactions.csv"]:
            with self.subTest(path=path):
                self.assertEqual(self.client.get(path).status_code, 401)
        self.assertEqual(self.client.post("/api/auth/login", json={"passcode": "123456"}).status_code, 409)

    def test_setup_signs_you_in_once(self):
        self.assertEqual(self.client.post("/api/auth/setup", json={"passcode": "12345"}).status_code, 400)
        response = self.client.post("/api/auth/setup", json={"passcode": "246810"})
        self.assertEqual(response.status_code, 200)
        cookie = response.headers["set-cookie"].lower()
        self.assertIn("httponly", cookie)
        self.assertIn("samesite=strict", cookie)
        self.assertEqual(self.client.get("/api/profile").status_code, 200)
        # A second setup can't replace the passcode.
        self.assertEqual(self.client.post("/api/auth/setup", json={"passcode": "999999"}).status_code, 409)
        with Store(self.db) as store:
            self.assertNotIn("246810", store.passcode_hash())

    def test_sign_in_and_out_on_another_device(self):
        self.client.post("/api/auth/setup", json={"passcode": "246810"})
        with self.other_device() as phone:
            self.assertEqual(phone.get("/api/transactions").status_code, 401)
            wrong = phone.post("/api/auth/login", json={"passcode": "000000"})
            self.assertEqual(wrong.status_code, 401)
            self.assertIn("Wrong passcode", wrong.json()["detail"])
            self.assertEqual(phone.post("/api/auth/login", json={"passcode": "246810"}).status_code, 200)
            self.assertEqual(phone.get("/api/transactions").status_code, 200)
            phone.post("/api/auth/logout")
            self.assertEqual(phone.get("/api/transactions").status_code, 401)
        self.assertEqual(self.client.get("/api/transactions").status_code, 200)  # the Mac is unaffected

    def test_lockout_after_repeated_wrong_guesses(self):
        self.client.post("/api/auth/setup", json={"passcode": "246810"})
        with self.other_device() as attacker:
            codes = [attacker.post("/api/auth/login", json={"passcode": f"00000{i}"}).status_code for i in range(5)]
            self.assertEqual(codes, [401] * 5)
            locked = attacker.post("/api/auth/login", json={"passcode": "246810"})  # even the right one
            self.assertEqual(locked.status_code, 429)
            self.assertIn("Try again in", locked.json()["detail"])
            self.assertIn("retry-after", locked.headers)
        # Once the lock expires, the right passcode works and the counter resets.
        with Store(self.db) as store:
            store.set_auth_failures(5, datetime.now(timezone.utc) - timedelta(seconds=1))
        with self.other_device() as phone:
            self.assertEqual(phone.post("/api/auth/login", json={"passcode": "246810"}).status_code, 200)
        with Store(self.db) as store:
            self.assertEqual(store.auth_failures(), (0, None))

    def test_a_crafted_host_header_cannot_bypass_the_lock(self):
        # A malformed Host once poisoned request.url.path so the middleware
        # skipped the passcode check (Starlette "BadHost"); the data, and a
        # whole-database download, were reachable with no passcode.
        self.client.post("/api/auth/setup", json={"passcode": "246810"})
        with self.other_device() as stranger:
            for host in ["x/?", "x/#", "x?", "a/b?"]:
                with self.subTest(host=host):
                    self.assertEqual(stranger.get("/api/transactions", headers={"host": host}).status_code, 401)
                    self.assertEqual(stranger.get("/api/backups/download", headers={"host": host}).status_code, 401)

    def test_api_docs_need_the_passcode(self):
        self.client.post("/api/auth/setup", json={"passcode": "246810"})
        with self.other_device() as stranger:
            self.assertEqual(stranger.get("/openapi.json").status_code, 401)
            self.assertEqual(stranger.get("/docs").status_code, 401)
        self.assertEqual(self.client.get("/openapi.json").status_code, 200)  # signed in: still available

    def test_simultaneous_wrong_guesses_each_count(self):
        # Two guesses that both read "0 failures so far" must still end at 2, or
        # parallel guessing would keep the lockout counter pinned near 1.
        with Store(self.db) as a, Store(self.db) as b:
            a.auth_failures()
            b.auth_failures()  # both observe the count before either writes
            self.assertEqual(a.register_auth_failure(), 1)
            self.assertEqual(b.register_auth_failure(), 2)

    def test_a_burst_of_guesses_gets_no_extra_tries(self):
        self.client.post("/api/auth/setup", json={"passcode": "246810"})

        def guess(i):
            with self.other_device() as attacker:
                return attacker.post("/api/auth/login", json={"passcode": f"{i:06d}"}).status_code

        with ThreadPoolExecutor(20) as pool:
            codes = list(pool.map(guess, range(20)))
        self.assertEqual((codes.count(401), codes.count(429)), (auth.FREE_ATTEMPTS, 20 - auth.FREE_ATTEMPTS))

    def test_other_apps_on_this_address_cannot_change_anything(self):
        # Another port of the same address is the "same site" to a browser, so
        # its pages' requests carry the sign-in cookie.
        self.client.post("/api/auth/setup", json={"passcode": "246810"})
        body = b'{"kind": "expense", "amount": "2", "category": "Food", "description": "x"}'

        def add(**headers):
            headers = {k.replace("_", "-"): v for k, v in headers.items()}
            return self.client.post("/api/transactions", content=body, headers=headers).status_code

        for headers in [{"sec_fetch_site": "same-site"}, {"sec_fetch_site": "cross-site"},
                        {"origin": "http://testserver:3000"}, {"origin": "null"},
                        {"sec_fetch_site": "same-site", "origin": "http://testserver"}]:
            with self.subTest(headers=headers):
                self.assertEqual(add(**headers), 403)
        self.assertEqual(self.client.get("/api/transactions").json()["items"], [])
        self.assertEqual(self.client.post("/api/auth/logout", headers={"sec-fetch-site": "same-site"}).status_code, 403)
        # The app's own pages, and things that aren't a browser, still work.
        for headers in [{"sec_fetch_site": "same-origin", "origin": "http://localhost:5173"},
                        {"origin": "http://testserver"}, {}]:
            with self.subTest(headers=headers):
                self.assertEqual(add(content_type="application/json", **headers), 201)

    # Behind `tailscale serve` (or Caddy) on the same computer: the browser talks
    # https to the proxy, which talks http to the app, keeps the Host, and says
    # so in X-Forwarded-Proto.
    PROXY = {"x-forwarded-proto": "https", "x-forwarded-host": "pi.example.ts.net", "x-forwarded-for": "100.64.0.7"}

    def through_proxy(self, from_address="127.0.0.1", host="pi.example.ts.net"):
        """A browser on https://<host>, by way of a proxy at ``from_address``."""
        served = ProxyHeadersMiddleware(self.app, trusted_hosts=TRUSTED_PROXIES)  # as uvicorn does in serve()
        client = TestClient(served, base_url=f"http://{host}", headers=self.PROXY, client=(from_address, 50000))
        self.addCleanup(client.close)
        return client

    def test_changes_through_an_https_proxy(self):
        phone = self.through_proxy()
        cookie = phone.post("/api/auth/setup", json={"passcode": "246810"}).headers["set-cookie"]
        self.assertIn("; Secure", cookie)
        token = cookie.split(";")[0]
        page = {"origin": "https://pi.example.ts.net", "cookie": token}  # what a browser sends (the test client's
        # own cookie jar won't return a Secure cookie, since it thinks it's on http)
        for fetch_site in ({"sec-fetch-site": "same-origin"}, {}):  # {}: older browsers send only Origin
            with self.subTest(fetch_site=fetch_site):
                headers = {**page, **fetch_site}
                body = {"kind": "expense", "amount": "2", "category": "Food", "description": "x"}
                added = phone.post("/api/transactions", json=body, headers=headers)
                self.assertEqual(added.status_code, 201, added.text)
                path = f"/api/transactions/{added.json()['id']}"
                self.assertEqual(phone.patch(path, json={"amount": "3"}, headers=headers).json()["amount_cents"], 300)
                # Pages of other apps on the same Pi, and of other sites, can't.
                for other in ({"origin": "https://pi.example.ts.net:8443"}, {"origin": "https://ntfy.example.ts.net"},
                              {"origin": "https://evil.example"}, {"origin": "http://127.0.0.1:8000"}, {"origin": "null"},
                              {"sec-fetch-site": "same-site"}, {"sec-fetch-site": "cross-site"}):
                    if "origin" in other and fetch_site:
                        other = {**other, "sec-fetch-site": "same-site"}  # what a browser says of such a page
                    for method in ("POST", "PATCH", "DELETE"):
                        refused = phone.request(method, path, headers={**headers, **other}, json={"amount": "9"})
                        self.assertEqual(refused.status_code, 403, (method, other))
                self.assertEqual(phone.delete(path, headers=headers).json()["deleted"]["amount_cents"], 300)

    def test_straight_to_this_computer_still_works(self):
        client = TestClient(ProxyHeadersMiddleware(self.app, trusted_hosts=TRUSTED_PROXIES),
                            base_url="http://127.0.0.1:8000", client=("127.0.0.1", 50000))
        self.addCleanup(client.close)
        cookie = client.post("/api/auth/setup", json={"passcode": "246810"},
                             headers={"origin": "http://127.0.0.1:8000"}).headers["set-cookie"]
        self.assertNotIn("Secure", cookie)
        self.assertEqual(client.post("/api/profile", json={"name": "Sam"}, headers={
            "origin": "http://127.0.0.1:8000", "sec-fetch-site": "same-origin"}).status_code, 201)
        self.assertEqual(client.put("/api/profile", json={"name": "Eve"},
                                    headers={"origin": "http://127.0.0.1:3000"}).status_code, 403)

    def test_only_a_proxy_on_this_computer_is_believed(self):
        self.client.post("/api/auth/setup", json={"passcode": "246810"})
        for address, secure in (("127.0.0.1", True), ("::1", True), ("100.64.0.7", False), ("192.168.1.20", False)):
            with self.subTest(address=address):
                signed_in = self.through_proxy(address).post("/api/auth/login", json={"passcode": "246810"})
                self.assertEqual("; Secure" in signed_in.headers["set-cookie"], secure)

    def test_how_the_server_is_started(self):
        with mock.patch("uvicorn.run") as run, mock.patch("builtins.print"), \
                mock.patch.dict(os.environ, FORWARDED_ALLOW_IPS="*"):  # can't widen who's believed
            serve(self.db)
        self.assertEqual(run.call_args.kwargs["host"], "127.0.0.1")
        self.assertEqual(run.call_args.kwargs["forwarded_allow_ips"], ["127.0.0.1", "::1"])

    def test_other_pages_cannot_frame_the_app(self):
        self.assertEqual(self.client.get("/api/auth/status").headers["x-frame-options"], "DENY")

    def test_change_passcode_signs_out_other_devices(self):
        self.client.post("/api/auth/setup", json={"passcode": "246810"})
        phone = self.other_device()
        phone.post("/api/auth/login", json={"passcode": "246810"})
        self.assertEqual(self.client.post("/api/auth/change", json={"current": "111111", "new": "135790"}).status_code, 401)
        self.assertEqual(self.client.post("/api/auth/change", json={"current": "246810", "new": "13579"}).status_code, 400)
        changed = self.client.post("/api/auth/change", json={"current": "246810", "new": "135790"}).json()
        self.assertEqual(changed, {"changed": True, "signed_out_devices": 1})
        self.assertEqual(self.client.get("/api/profile").status_code, 200)   # this device stays in
        self.assertEqual(phone.get("/api/profile").status_code, 401)        # the other is out
        self.assertEqual(phone.post("/api/auth/login", json={"passcode": "135790"}).status_code, 200)
        phone.close()

    def test_stolen_database_session_hash_is_useless(self):
        self.client.post("/api/auth/setup", json={"passcode": "246810"})
        with Store(self.db) as store:
            stored_hash = store.conn.execute("SELECT token_hash FROM sessions").fetchone()[0]
        with self.other_device() as thief:
            thief.cookies.set(auth.COOKIE, stored_hash)  # the hash isn't the token
            self.assertEqual(thief.get("/api/profile").status_code, 401)

    def test_idle_sessions_expire(self):
        self.client.post("/api/auth/setup", json={"passcode": "246810"})
        long_ago = (datetime.now(timezone.utc) - timedelta(days=auth.SESSION_DAYS + 1)).isoformat()
        with Store(self.db) as store:
            store.conn.execute("UPDATE sessions SET last_seen = ?", (long_ago,))
            store.conn.commit()
        self.assertEqual(self.client.get("/api/profile").status_code, 401)


if __name__ == "__main__":
    unittest.main()
