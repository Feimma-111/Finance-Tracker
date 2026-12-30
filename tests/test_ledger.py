"""Undo and account balances: deleting and putting back never moves a balance."""

import os
import tempfile
import unittest
from datetime import date, datetime

from tests.support import sign_in
from finance_tracker.models import AssetType, Frequency, Holding, RecurringRule, Transaction, Transfer
from finance_tracker.store import Store

try:
    from fastapi.testclient import TestClient

    from finance_tracker.api import create_app
except (ImportError, RuntimeError):  # RuntimeError: fastapi without httpx (requirements-dev.txt)
    TestClient = None

from tests.test_prices import FakeProvider

TODAY = date(2026, 11, 22)


class TransactionIdTests(unittest.TestCase):
    """An id is never used twice: balances and undo both rely on it."""

    def setUp(self):
        self.store = Store(":memory:")
        self.bank = self.store.add_holding(Holding(AssetType.CASH, "Bank", manual_value_cents=10000, balance_as_of=TODAY))

    def tearDown(self):
        self.store.close()

    def spend(self, cents):
        return self.store.add_transaction(Transaction("Lunch", cents, "Food", TODAY, account_id=self.bank))

    def change(self):
        return self.store.account_changes(TODAY).get(self.bank, 0)

    def test_deleting_the_newest_then_adding_still_counts(self):
        first = self.spend(1000)
        self.store.update_holding(self.bank, manual_value_cents=9000, balance_as_of=TODAY)  # the mark is now first's id
        self.store.delete_transaction(first)
        self.assertGreater(self.spend(500), first)
        self.assertEqual(self.change(), -500)

    def test_a_recurring_charge_after_a_delete_still_counts(self):
        first = self.spend(1000)
        self.store.update_holding(self.bank, manual_value_cents=9000, balance_as_of=TODAY)
        self.store.delete_transaction(first)
        self.store.add_recurring(RecurringRule("Gym", 2500, "Health", Frequency.MONTHLY, TODAY, account_id=self.bank))
        self.assertEqual(self.store.apply_recurring(TODAY), 1)
        self.assertEqual(self.change(), -2500)

    def test_restoring_something_older_than_the_balance_doesnt_count_it(self):
        lunch = self.store.get_transaction(self.spend(1000))
        self.store.delete_transaction(lunch.id)
        self.store.update_holding(self.bank, manual_value_cents=9000, balance_as_of=TODAY)
        self.assertTrue(self.store.restore_transaction(lunch))
        self.assertEqual(self.change(), 0)  # it was added before the balance was entered

    def test_deleting_an_older_one_doesnt_lower_the_mark(self):
        first, second = self.spend(100), self.spend(200)
        self.store.delete_transaction(second)
        self.store.delete_transaction(first)
        self.assertGreater(self.spend(300), second)


@unittest.skipIf(TestClient is None, "install requirements-dev.txt to test the web API")
class UndoApiTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        app = create_app(os.path.join(self.folder.name, "finance.db"), provider=FakeProvider({}),
                         today=lambda: TODAY, static_dir=None)
        self.client = TestClient(app)
        sign_in(self.client)
        self.bank = self.add("Bank", "1000")
        self.card = self.add("Card", "200", is_card=True)

    def tearDown(self):
        self.client.close()
        self.folder.cleanup()

    def add(self, name, value, **more):
        return self.client.post("/api/holdings", json={"asset_type": "cash", "name": name, "value": value, **more}).json()["id"]

    def spend(self, description, amount):
        return self.client.post("/api/transactions", json={
            "description": description, "amount": amount, "category": "Food", "occurred_on": TODAY.isoformat(),
            "account_id": self.bank}).json()

    def pay(self, amount="50"):
        return self.client.post("/api/transfers", json={
            "from_account_id": self.bank, "to_account_id": self.card, "amount": amount,
            "occurred_on": TODAY.isoformat(), "note": "Card payment"}).json()

    def balances(self):
        """(bank, card), in cents."""
        lines = {line["id"]: line["balance_cents"] for line in self.client.get("/api/net-worth").json()["lines"]}
        return lines[self.bank], lines[self.card]

    def test_add_delete_add_restore(self):
        self.client.patch(f"/api/holdings/{self.bank}", json={"value": "100"})  # set the balance
        a = self.spend("A", "10")
        deleted = self.client.delete(f"/api/transactions/{a['id']}").json()["deleted"]
        self.assertEqual(self.balances()[0], 10000)
        b = self.spend("B", "5")
        self.assertNotEqual(b["id"], a["id"])
        self.assertEqual(self.balances()[0], 9500)
        restored = self.client.post("/api/transactions/restore", json=deleted)
        self.assertEqual((restored.status_code, restored.json()["id"]), (201, a["id"]))
        self.assertEqual(self.balances()[0], 8500)  # both, once each

    def test_undoing_pay_off(self):
        before = self.balances()
        paid = self.client.post(f"/api/holdings/{self.card}/payoff", json={"from_account_id": self.bank}).json()
        self.assertEqual(self.balances(), (80000, 0))
        self.client.delete(f"/api/transfers/{paid['id']}")
        self.assertEqual(self.balances(), before)
        self.assertEqual(self.client.get("/api/transfers").json(), [])

    def test_undoing_a_deleted_transfer(self):
        paid = self.pay()
        # Then you check the bank, whose $950 already has the payment in it.
        self.client.patch(f"/api/holdings/{self.bank}", json={"value": "950"})
        before = self.balances()
        self.assertEqual(before, (95000, -15000))
        deleted = self.client.delete(f"/api/transfers/{paid['id']}").json()["deleted"]
        self.assertEqual(self.balances(), (95000, -20000))
        restored = self.client.post("/api/transfers/restore", json=deleted)
        self.assertEqual((restored.status_code, restored.json()), (201, paid))  # the same transfer, same id
        self.assertEqual(self.balances(), before)
        self.assertEqual(self.client.post("/api/transfers/restore", json=deleted).status_code, 409)  # only once
        self.assertEqual(self.balances(), before)

    def test_undo_when_something_took_its_place(self):
        first = self.pay("50")
        deleted = self.client.delete(f"/api/transfers/{first['id']}").json()["deleted"]
        self.pay("20")  # takes the id
        self.assertEqual(self.client.post("/api/transfers/restore", json=deleted).status_code, 201)
        self.assertEqual(self.balances(), (100000 - 7000, -20000 + 7000))

    def test_what_cant_be_put_back(self):
        deleted = self.client.delete(f"/api/transfers/{self.pay()['id']}").json()["deleted"]
        for bad in ({"created_at": "yesterday"}, {"created_at": "2026-11-22T10:00:00"}, {"from_cents": 0},
                    {"to_account_id": self.bank}, {"occurred_on": "soon"}):
            with self.subTest(bad=bad):
                self.assertEqual(self.client.post("/api/transfers/restore", json={**deleted, **bad}).status_code, 400)
        self.client.delete(f"/api/holdings/{self.card}")
        self.assertEqual(self.client.post("/api/transfers/restore", json=deleted).status_code, 409)

    def test_a_transfer_with_a_removed_account_can_still_be_deleted(self):
        paid = self.pay()
        self.client.delete(f"/api/holdings/{self.card}")
        response = self.client.delete(f"/api/transfers/{paid['id']}")
        self.assertEqual((response.status_code, response.json()), (200, {"deleted": None}))


class RestoreTransferTests(unittest.TestCase):
    def test_keeps_when_it_was_entered(self):
        with Store(":memory:") as store:
            a, b = (store.add_holding(Holding(AssetType.CASH, n, manual_value_cents=0, balance_as_of=TODAY)) for n in "AB")
            moved = store.get_transfer(store.add_transfer(Transfer(TODAY, a, b, 500, 500)))
            entered = store.transfer_entered(moved.id)
            store.delete_transfer(moved.id)
            self.assertIsNone(store.transfer_entered(moved.id))
            self.assertEqual(store.restore_transfer(moved, datetime.fromisoformat(entered)), moved.id)
            self.assertEqual(store.transfer_entered(moved.id), entered)
            self.assertIsNone(store.restore_transfer(moved, datetime.fromisoformat(entered)))


if __name__ == "__main__":
    unittest.main()
