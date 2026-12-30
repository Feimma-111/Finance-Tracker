"""Running all day, every day: the daily snapshot, price outages, and sharing the database."""

import contextlib
import io
import os
import sqlite3
import stat
import tempfile
import threading
import unittest
import urllib.error
from datetime import date, datetime, timezone
from pathlib import Path
from unittest import mock

from tests.support import sign_in
from finance_tracker import backup, cli
from finance_tracker.models import AssetType, Frequency, Holding, RecurringRule, Transaction
from finance_tracker.prices import PriceUnavailable, YahooPriceProvider
from finance_tracker.store import Store

try:
    from fastapi.testclient import TestClient

    from finance_tracker.api import create_app
except (ImportError, RuntimeError):  # RuntimeError: fastapi without httpx (requirements-dev.txt)
    TestClient = None

from tests.test_prices import FakeProvider

TODAY = date(2026, 11, 22)


class SnapshotTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.db = os.path.join(self.folder.name, "data", "finance.db")
        with Store(self.db) as store:
            self.bank = store.add_holding(Holding(AssetType.CASH, "Bank", manual_value_cents=100000, balance_as_of=TODAY))
            store.add_holding(Holding(AssetType.STOCK, "Apple", 2, symbol="AAPL"))
        self.provider = FakeProvider({"AAPL": 200.0})

    def tearDown(self):
        self.folder.cleanup()

    def snapshot(self, today=TODAY):
        """(exit code, what it printed)"""
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = cli.snapshot(self.db, self.provider, lambda: today)
        return code, out.getvalue()

    def history(self):
        with Store(self.db) as store:
            return store.net_worth_history()

    def test_records_today_with_whats_due(self):
        with Store(self.db) as store:
            store.add_recurring(RecurringRule("Rent", 30000, "Housing", Frequency.MONTHLY, TODAY, account_id=self.bank))
        code, out = self.snapshot()
        self.assertEqual(code, 0)
        self.assertIn("Recorded net worth for 2026-11-22. Added 1 recurring", out)
        self.assertNotIn("1,100", out)  # amounts stay out of the system log
        self.assertEqual(self.history(), [(TODAY, 100000 + 40000 - 30000)])
        self.assertEqual(self.snapshot()[0], 0)  # running it again changes nothing
        self.assertEqual(self.history(), [(TODAY, 110000)])
        self.assertEqual(len(backup.list_backups(self.db)), 1)  # and the day has its backup

    def test_offline_records_nothing(self):
        with Store(self.db) as store:
            store.add_recurring(RecurringRule("Rent", 30000, "Housing", Frequency.MONTHLY, TODAY, account_id=self.bank))
        self.provider.prices.clear()
        code, out = self.snapshot()
        self.assertEqual(code, 1)
        self.assertIn("No snapshot for 2026-11-22: Apple: not counted", out)
        self.assertEqual(self.history(), [])
        with Store(self.db) as store:
            self.assertEqual(store.transaction_count(), 1)  # the rent needed no price
        self.provider.prices["AAPL"] = 200.0  # back online
        self.assertEqual(self.snapshot()[0], 0)
        self.assertEqual(self.history(), [(TODAY, 110000)])

    def test_an_old_price_isnt_good_enough(self):
        self.assertEqual(self.snapshot(date(2026, 11, 21))[0], 0)
        self.provider.prices.clear()
        with Store(self.db) as store:
            store.conn.execute("UPDATE price_cache SET fetched_at = '2026-11-21T00:00:00+00:00'")
            store.conn.commit()
        code, out = self.snapshot()
        self.assertEqual(code, 1)
        self.assertIn("last known price", out)
        self.assertEqual([day for day, _ in self.history()], [date(2026, 11, 21)])

    def test_an_old_exchange_rate_isnt_either(self):
        with Store(self.db) as store:
            store.add_holding(Holding(AssetType.CASH, "Taiwan", manual_value_cents=320000, currency="TWD", balance_as_of=TODAY))
            store.save_price("TWD=X", 32.0, "TWD", datetime(2026, 11, 20, tzinfo=timezone.utc))
        code, out = self.snapshot()
        self.assertEqual((code, self.history()), (1, []))
        self.assertIn("exchange rate is out of date", out)

    def test_never_starts_an_empty_database(self):
        missing = os.path.join(self.folder.name, "ssd-not-mounted", "finance.db")
        with contextlib.redirect_stdout(io.StringIO()) as out:
            with self.assertRaises(SystemExit) as stopped:
                cli.main(["--db", missing, "--snapshot"])
        self.assertEqual(stopped.exception.code, 1)
        self.assertIn("No database at", out.getvalue())
        self.assertFalse(os.path.exists(os.path.dirname(missing)))

    def test_uses_the_environment_variable(self):
        with Store(self.db) as store:
            store.conn.execute("DELETE FROM holdings")
            store.conn.commit()
        with mock.patch.dict(os.environ, FINANCE_TRACKER_DB=self.db), \
                contextlib.redirect_stdout(io.StringIO()) as out, self.assertRaises(SystemExit) as stopped:
            cli.main(["--snapshot"])
        self.assertEqual(stopped.exception.code, 0)
        self.assertIn("No holdings yet", out.getvalue())

    def test_a_file_that_isnt_a_database(self):
        Path(self.db).write_bytes(b"not a database, but long enough to look at" * 10)
        code, out = self.snapshot()
        self.assertEqual(code, 1)
        self.assertIn("Couldn't use", out)


class DatabaseSharingTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.db = os.path.join(self.folder.name, "data", "finance.db")
        Store(self.db).close()

    def tearDown(self):
        self.folder.cleanup()

    def mode(self, path):
        return stat.S_IMODE(os.stat(path).st_mode)

    def test_reading_and_backing_up_while_something_writes(self):
        with Store(self.db) as reader, Store(self.db) as writer:
            self.assertEqual(reader.conn.execute("PRAGMA journal_mode").fetchone()[0], "wal")
            self.assertEqual(reader.conn.execute("PRAGMA busy_timeout").fetchone()[0], 10_000)
            writer.conn.execute("BEGIN IMMEDIATE")
            writer.set_meta("half", "done")
            self.assertEqual(reader.transaction_count(), 0)
            self.assertIsNotNone(backup.make_backup(self.db))
            writer.conn.rollback()

    def test_many_at_once_lose_nothing(self):
        failures = []

        def add(n):
            try:
                for i in range(10):  # a connection each time, like the web app's requests
                    with Store(self.db, check_same_thread=False) as store:
                        store.add_transaction(Transaction(f"{n}-{i}", 100, "Food", TODAY))
                        store.transaction_count()
            except Exception as exc:  # noqa: BLE001 -- reported below
                failures.append(exc)

        threads = [threading.Thread(target=add, args=(n,)) for n in range(8)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(failures, [])
        with Store(self.db) as store:
            self.assertEqual(store.transaction_count(), 80)

    def test_sidecar_files_are_private(self):
        os.chmod(self.db, 0o644)
        with Store(self.db) as store:
            store.add_transaction(Transaction("Lunch", 100, "Food", TODAY))
            self.assertEqual(self.mode(self.db + "-wal"), 0o644)
            backup.secure_database(self.db)
            for name in (self.db, self.db + "-wal", self.db + "-shm"):
                self.assertEqual(self.mode(name), 0o600, name)
        with Store(self.db) as store:  # from then on they're made private
            store.add_transaction(Transaction("Lunch", 100, "Food", TODAY))
            self.assertEqual((self.mode(self.db + "-wal"), self.mode(self.db + "-shm")), (0o600, 0o600))

    def test_backups_and_restores_are_one_private_file(self):
        with Store(self.db) as running:  # as if the web app is open meanwhile
            running.add_transaction(Transaction("Lunch", 100, "Food", TODAY))
            made = backup.make_backup(self.db)
            running.add_transaction(Transaction("Dinner", 100, "Food", TODAY))
            conn = sqlite3.connect(f"file:{made}?mode=ro", uri=True)
            self.assertEqual(conn.execute("PRAGMA journal_mode").fetchone()[0], "delete")
            conn.close()
            safety = backup.restore(self.db, made)
            self.assertEqual(running.transaction_count(), 1)
        self.assertEqual(sorted(p.name for p in made.parent.iterdir()), sorted([made.name, safety.name]))
        self.assertEqual({self.mode(p) for p in (self.db, made, safety)}, {0o600})


class PriceOutageTests(unittest.TestCase):
    def test_one_timeout_not_one_per_symbol(self):
        provider = YahooPriceProvider()
        with mock.patch("urllib.request.urlopen", side_effect=TimeoutError("timed out")) as opened:
            for ask in (provider.fetch, provider.history, provider.headlines, provider.fetch):
                with self.assertRaises(PriceUnavailable):
                    ask("AAPL")
            self.assertEqual(opened.call_count, 1)
            self.assertLessEqual(opened.call_args.kwargs["timeout"], 10)
            provider.away_until = 0  # a minute later
            with self.assertRaises(PriceUnavailable):
                provider.fetch("AAPL")
            self.assertEqual(opened.call_count, 2)

    def test_an_unknown_symbol_isnt_an_outage(self):
        provider = YahooPriceProvider()
        missing = urllib.error.HTTPError("https://example.test", 404, "Not Found", {}, io.BytesIO())
        with mock.patch("urllib.request.urlopen", side_effect=missing) as opened:
            for _ in range(2):
                with self.assertRaisesRegex(PriceUnavailable, "no market data for 'NOPE'"):
                    provider.fetch("NOPE")
            self.assertEqual(opened.call_count, 2)
        missing.close()


@unittest.skipIf(TestClient is None, "install requirements-dev.txt to test the web API")
class WaitingChargeTests(unittest.TestCase):
    """A charge in another currency that's due, with no exchange rate to be had."""

    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.db = os.path.join(self.folder.name, "finance.db")
        self.provider = FakeProvider({})
        self.client = TestClient(create_app(self.db, provider=self.provider, today=lambda: TODAY, static_dir=None))
        sign_in(self.client)
        with Store(self.db) as store:
            account = store.add_holding(Holding(AssetType.CASH, "Taiwan", manual_value_cents=0, currency="TWD"))
            store.add_recurring(RecurringRule("Phone", 49900, "Bills", Frequency.MONTHLY, date(2026, 11, 5),
                                              account_id=account, currency="TWD"))

    def tearDown(self):
        self.client.close()
        self.folder.cleanup()

    def test_pages_dont_need_the_write_lock(self):
        writer = sqlite3.connect(self.db)
        writer.execute("BEGIN IMMEDIATE")
        try:
            for path in ("/api/profile", "/api/months", "/api/transactions"):
                self.assertEqual(self.client.get(path).status_code, 200)
        finally:
            writer.rollback()
            writer.close()
        self.provider.prices["TWD=X"] = 32.0  # the rate is back: added on the next request
        self.assertEqual(len(self.client.get("/api/transactions").json()["items"]), 1)

    def test_only_one_request_waits_for_the_rate(self):
        asking, answer = threading.Event(), threading.Event()

        def slow(symbol, range_="10y"):
            asking.set()
            answer.wait(10)
            raise PriceUnavailable("timed out")

        self.provider.history = slow
        first = threading.Thread(target=self.client.get, args=("/api/profile",))
        first.start()
        try:
            self.assertTrue(asking.wait(10))
            self.assertEqual(self.client.get("/api/months").status_code, 200)  # answers while the first still waits
            self.assertTrue(first.is_alive())
        finally:
            answer.set()
            first.join()


if __name__ == "__main__":
    unittest.main()
