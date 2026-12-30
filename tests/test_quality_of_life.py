"""Quality of life: undo, quick add, card due dates, and spotting subscriptions."""

import os
import tempfile
import unittest
from datetime import date, timedelta

from finance_tracker.cards import next_due, previous_due
from finance_tracker.models import Frequency, Kind, Transaction
from finance_tracker.subscriptions import find

try:
    from fastapi.testclient import TestClient

    from finance_tracker.api import create_app
except (ImportError, RuntimeError):  # RuntimeError: fastapi without httpx (requirements-dev.txt)
    TestClient = None

from tests.support import sign_in
from tests.test_prices import FakeProvider

TODAY = date(2026, 12, 5)


def charge(description, cents, day, tx_id=1, currency="USD"):
    return Transaction(description, cents, "Fun", day, id=tx_id, currency=currency,
                       original_cents=None if currency == "USD" else cents)


class DueDateTests(unittest.TestCase):
    def test_next_and_previous_due(self):
        self.assertEqual(next_due(12, TODAY), date(2026, 12, 12))
        self.assertEqual(next_due(5, TODAY), TODAY)                     # due today is still this one
        self.assertEqual(next_due(3, TODAY), date(2027, 1, 3))          # this month's has passed
        self.assertEqual(next_due(31, date(2027, 2, 10)), date(2027, 2, 28))  # the 31st in February
        self.assertEqual(previous_due(31, date(2027, 3, 31)), date(2027, 2, 28))
        self.assertEqual(previous_due(15, date(2027, 1, 15)), date(2026, 12, 15))


class SubscriptionFinderTests(unittest.TestCase):
    def monthly(self, description, cents, months, last=date(2026, 11, 28), start_id=1):
        days = [date(last.year if last.month - i > 0 else last.year - 1, (last.month - i - 1) % 12 + 1, last.day)
                for i in range(months)][::-1]
        return [charge(description, cents, d, start_id + i) for i, d in enumerate(days)]

    def test_finds_a_monthly_one_and_when_its_next(self):
        found = find(self.monthly("Spotify", 1199, 4), TODAY)
        self.assertEqual(len(found), 1)
        spotify = found[0]
        self.assertEqual((spotify.frequency, spotify.count, spotify.paid_cents), (Frequency.MONTHLY, 4, 1199))
        self.assertEqual((spotify.last_on, spotify.next_on, spotify.latest_id), (date(2026, 11, 28), date(2026, 12, 28), 4))

    def test_weekly_and_yearly(self):
        weekly = [charge("Climbing gym", 2000, TODAY - timedelta(days=7 * i), i) for i in range(4, 0, -1)]
        yearly = [charge("Domain", 1500, date(2025, 10, 3), 10), charge("Domain", 1500, date(2026, 10, 3), 11)]
        found = {s.description: s.frequency for s in find(weekly + yearly, TODAY)}
        self.assertEqual(found, {"Climbing gym": Frequency.WEEKLY, "Domain": Frequency.YEARLY})

    def test_what_isnt_one(self):
        self.assertEqual(find(self.monthly("Spotify", 1199, 2), TODAY), [])          # two charges isn't a pattern yet
        jumpy = self.monthly("Uber", 1200, 4)
        jumpy[1] = charge("Uber", 4800, jumpy[1].occurred_on, 2)
        self.assertEqual(find(jumpy, TODAY), [])                                       # the price is all over
        stopped = self.monthly("Old gym", 3000, 4, last=date(2026, 8, 1))
        self.assertEqual(find(stopped, TODAY), [])                                     # it stopped in August
        self.assertEqual(find(self.monthly("Spotify", 1199, 4), TODAY, skip={"spotify"}), [])  # dismissed
        random_days = [charge("Coffee", 500, TODAY - timedelta(days=d), d) for d in (1, 3, 4, 9, 20)]
        self.assertEqual(find(random_days, TODAY), [])

    def test_a_small_price_rise_and_a_pause_still_count(self):
        charges = self.monthly("Netflix", 1549, 5)
        charges[-1] = charge("NETFLIX ", 1799, charges[-1].occurred_on, 5)  # price went up; case and spaces differ
        older = [charge("Netflix", 1549, date(2025, 1, 28), 20)]             # long before a pause: ignored
        found = find(older + charges, TODAY)
        self.assertEqual([(s.count, s.paid_cents) for s in found], [(5, 1799)])


@unittest.skipIf(TestClient is None, "install requirements-dev.txt to test the web API")
class QualityOfLifeApiTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        app = create_app(os.path.join(self.folder.name, "finance.db"), provider=FakeProvider({}),
                         today=lambda: TODAY, static_dir=None)
        self.client = TestClient(app)
        sign_in(self.client)
        self.checking = self.add_holding("Checking", "1000")["id"]

    def tearDown(self):
        self.client.close()
        self.folder.cleanup()

    def add_holding(self, name, value, **card):
        response = self.client.post("/api/holdings", json={"asset_type": "cash", "name": name, "value": value, **card})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def add(self, description, amount, day, category="Food", **extra):
        response = self.client.post("/api/transactions", json={
            "description": description, "amount": amount, "category": category, "occurred_on": day, **extra})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def balance(self, name):
        lines = self.client.get("/api/net-worth").json()["lines"]
        return next(line["balance_cents"] for line in lines if line["name"] == name)

    def test_undo_a_delete(self):
        tx = self.add("Boba", "6.50", TODAY.isoformat(), account_id=self.checking)
        self.assertEqual(self.balance("Checking"), 99350)
        deleted = self.client.delete(f"/api/transactions/{tx['id']}")
        self.assertEqual(deleted.status_code, 200)
        snapshot = deleted.json()["deleted"]
        self.assertEqual((snapshot["id"], snapshot["account_id"]), (tx["id"], self.checking))
        self.assertEqual(self.balance("Checking"), 100000)

        restored = self.client.post("/api/transactions/restore", json=snapshot)
        self.assertEqual(restored.status_code, 201, restored.text)
        self.assertEqual(restored.json()["id"], tx["id"])  # the same id, so the balance counts it once
        self.assertEqual(self.balance("Checking"), 99350)
        self.assertEqual(self.client.post("/api/transactions/restore", json=snapshot).status_code, 409)  # already back
        self.assertEqual(self.client.delete("/api/transactions/9999").status_code, 404)

    def test_undo_after_the_account_is_gone(self):
        card = self.add_holding("Card", "0", is_card=True)
        tx = self.add("Shoes", "80", "2026-12-02", account_id=card["id"])
        snapshot = self.client.delete(f"/api/transactions/{tx['id']}").json()["deleted"]
        self.client.delete(f"/api/holdings/{card['id']}")
        restored = self.client.post("/api/transactions/restore", json=snapshot).json()
        self.assertIsNone(restored["account_id"])  # back, just no longer linked

    def test_frequent_entries(self):
        for day, amount in (("2026-11-02", "6.50"), ("2026-11-20", "7.00"), ("2026-12-01", "6.50")):
            self.add("Boba", amount, day, account_id=self.checking)
        self.add("lunch ", "12", "2026-11-25", category="Lunch")
        self.add("Lunch", "14", "2026-12-03", category="Lunch")
        self.add("Laptop", "999", "2026-12-04", category="Shopping")  # once: not frequent
        self.add("Boba", "6", "2026-05-01")                            # too long ago to count
        self.add("Paycheck", "500", "2026-12-01", category="Salary", kind="income")
        self.add("Paycheck", "500", "2026-11-17", category="Salary", kind="income")

        frequent = self.client.get("/api/transactions/frequent").json()
        self.assertEqual([(f["description"], f["uses"], f["paid_cents"]) for f in frequent],
                         [("Boba", 3, 650), ("Lunch", 2, 1400)])  # usual amount; a tie goes to the latest
        self.assertEqual((frequent[0]["category"], frequent[0]["account_id"]), ("Food", self.checking))
        income = self.client.get("/api/transactions/frequent?kind=income").json()
        self.assertEqual([f["description"] for f in income], ["Paycheck"])

        # Once a rule adds it for you, it's no longer offered.
        boba = self.client.get("/api/transactions").json()["items"]
        latest_boba = next(t for t in boba if t["description"] == "Boba")
        self.client.post(f"/api/transactions/{latest_boba['id']}/recurring", json={"frequency": "weekly"})
        self.assertEqual([f["description"] for f in self.client.get("/api/transactions/frequent").json()], ["Lunch"])

    def test_card_due_dates(self):
        self.assertEqual(self.client.post("/api/holdings", json={
            "asset_type": "cash", "name": "Bank", "value": "1", "due_day": 3}).status_code, 400)  # not a card
        card = self.add_holding("Freedom", "320", is_card=True, due_day=12)
        self.assertEqual(card["due_day"], 12)
        due = self.client.get("/api/cards/due").json()
        self.assertEqual(len(due), 1)
        self.assertEqual((due[0]["next_due"], due[0]["days_left"], due[0]["owed_cents"], due[0]["paid"]),
                         ("2026-12-12", 7, 32000, False))

        # A payment since last month's due date counts; one before it doesn't.
        pay = lambda day, amount: self.client.post("/api/transfers", json={  # noqa: E731
            "from_account_id": self.checking, "to_account_id": card["id"], "amount": amount, "occurred_on": day})
        pay("2026-11-12", "50")  # on last month's due date: that cycle's payment
        self.assertFalse(self.client.get("/api/cards/due").json()[0]["paid"])
        pay(TODAY.isoformat(), "300")
        due = self.client.get("/api/cards/due").json()[0]
        self.assertEqual((due["paid"], due["paid_cents"], due["owed_cents"]), (True, 30000, 2000))

        # Changing and clearing the due day.
        moved = self.client.patch(f"/api/holdings/{card['id']}", json={"due_day": 31}).json()
        self.assertEqual(moved["due_day"], 31)
        self.assertEqual(self.client.get("/api/cards/due").json()[0]["next_due"], "2026-12-31")
        self.client.patch(f"/api/holdings/{card['id']}", json={"due_day": 0})
        self.assertEqual(self.client.get("/api/cards/due").json(), [])
        self.assertEqual(self.client.patch(f"/api/holdings/{self.checking}", json={"due_day": 5}).status_code, 400)

    def test_subscription_suggestions(self):
        for day in ("2026-09-14", "2026-10-14", "2026-11-14"):
            last = self.add("Spotify", "11.99", day, category="Subscriptions")
        for day in ("2026-09-02", "2026-10-02", "2026-11-02"):
            self.add("Gym", "30", day, category="Health")

        found = self.client.get("/api/subscriptions").json()
        self.assertEqual([(s["description"], s["frequency"]) for s in found], [("Gym", "monthly"), ("Spotify", "monthly")])
        spotify = found[1]
        self.assertEqual((spotify["latest_id"], spotify["next_on"], spotify["count"]), (last["id"], "2026-12-14", 3))

        # "Not a subscription" sticks; making one recurring takes it off the list too.
        self.assertEqual(self.client.post("/api/subscriptions/dismiss", json={"description": "GYM"}).status_code, 204)
        made = self.client.post(f"/api/transactions/{spotify['latest_id']}/recurring", json={"frequency": "monthly"})
        self.assertEqual(made.status_code, 200, made.text)
        self.assertEqual(self.client.get("/api/subscriptions").json(), [])

    def test_pay_a_card_off_in_full(self):
        card = self.add_holding("Freedom", "320", is_card=True)
        self.add("Shoes", "45", TODAY.isoformat(), account_id=card["id"])  # owed is now $365
        paid = self.client.post(f"/api/holdings/{card['id']}/payoff", json={"from_account_id": self.checking})
        self.assertEqual(paid.status_code, 201, paid.text)
        self.assertEqual((paid.json()["from_cents"], paid.json()["to_cents"]), (36500, 36500))
        self.assertEqual((self.balance("Freedom"), self.balance("Checking")), (0, 100000 - 36500))

        self.assertEqual(self.client.post(f"/api/holdings/{card['id']}/payoff",
                                          json={"from_account_id": self.checking}).status_code, 409)  # nothing owed
        other = self.add_holding("Sapphire", "10", is_card=True)
        self.assertEqual(self.client.post(f"/api/holdings/{other['id']}/payoff",
                                          json={"from_account_id": card["id"]}).status_code, 400)  # not from a card
        self.assertEqual(self.client.post(f"/api/holdings/{self.checking}/payoff",
                                          json={"from_account_id": self.checking}).status_code, 404)  # not a card

    def test_fix_a_card_payment(self):
        # What went wrong: the card's owed was set today, and the payment was dated yesterday.
        # The card takes it as already in the number you typed; the bank still loses it.
        card = self.add_holding("Freedom", "320", is_card=True)
        made = self.client.post("/api/transfers", json={
            "from_account_id": self.checking, "to_account_id": card["id"], "amount": "320",
            "occurred_on": (TODAY - timedelta(days=1)).isoformat()}).json()
        self.assertEqual(self.balance("Freedom"), -32000)  # unchanged

        fixed = self.client.patch(f"/api/transfers/{made['id']}", json={"occurred_on": TODAY.isoformat(), "amount": "300"})
        self.assertEqual(fixed.status_code, 200, fixed.text)
        self.assertEqual((fixed.json()["from_cents"], fixed.json()["to_cents"]), (30000, 30000))
        self.assertEqual(self.balance("Freedom"), -2000)  # dated today, after the owed was set: it counts
        self.assertEqual(self.client.patch(f"/api/transfers/{made['id']}", json={"note": "Card payment"}).json()["note"],
                         "Card payment")
        self.assertEqual(self.client.get(f"/api/transfers/{made['id']}").json()["from_cents"], 30000)
        self.assertEqual(self.client.patch(f"/api/transfers/{made['id']}", json={"amount": "0"}).status_code, 400)
        self.assertEqual(self.client.patch("/api/transfers/999", json={"note": "x"}).status_code, 404)


if __name__ == "__main__":
    unittest.main()
