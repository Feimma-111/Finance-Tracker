"""Credit cards: what you owe on them, and the cash back they give you."""

import os
import sqlite3
import tempfile
import unittest
from datetime import date

from finance_tracker.analyst import savings_facts
from finance_tracker.cards import earned_cents, summarize
from finance_tracker.models import AssetType, Holding, Kind, Transaction
from finance_tracker.prices import PriceService
from finance_tracker.store import MIGRATIONS, Store

try:
    from fastapi.testclient import TestClient

    from finance_tracker.api import create_app
except (ImportError, RuntimeError):  # RuntimeError: fastapi without httpx (requirements-dev.txt)
    TestClient = None

from tests.support import sign_in
from tests.test_prices import FakeProvider

TODAY = date(2026, 11, 22)


class CashbackMathTests(unittest.TestCase):
    def test_earned(self):
        self.assertEqual(earned_cents(28000, 1.5), 420)
        self.assertEqual(earned_cents(333, 1.5), 5)    # 4.995 cents rounds up
        self.assertEqual(earned_cents(-1000, 1.5), 0)  # refunds bigger than purchases earn nothing

    def test_summary(self):
        charges = [
            (1, date(2026, 11, 3), 10000),
            (2, date(2026, 11, 20), 4000),    # the cash-out's day, but added before it
            (11, date(2026, 11, 20), 5000),   # the same day, added after it
            (12, date(2026, 11, 21), -1000),  # a refund
            (13, date(2026, 11, 25), 9999),   # dated ahead: waits for its day
            (3, date(2026, 10, 5), 20000),
            (4, date(2025, 12, 30), 7000),    # last year
        ]
        cashouts = [
            Transaction("Cash back", 5655, "Cash back", date(2026, 11, 20), Kind.INCOME, id=10),
            Transaction("Cash back", 3000, "Cash back", date(2025, 6, 1), Kind.INCOME, id=9),
        ]
        s = summarize(charges, cashouts, 1.5, TODAY)
        self.assertEqual((s.month_spent_cents, s.year_spent_cents, s.since_spent_cents), (18000, 38000, 4000))
        self.assertEqual((s.month_earned_cents, s.year_earned_cents, s.since_earned_cents), (270, 570, 60))
        self.assertEqual((s.last_cashout, s.cashed_out_year_cents, s.cashed_out_cents), (date(2026, 11, 20), 5655, 8655))
        self.assertEqual([tx.id for tx in s.cashouts], [10, 9])  # newest first

        no_rate = summarize(charges, [], None, TODAY)
        self.assertIsNone(no_rate.month_earned_cents)
        self.assertEqual(no_rate.since_spent_cents, 45000)  # no cash-out yet: everything so far

    def test_only_cash_accounts_are_cards(self):
        with self.assertRaisesRegex(ValueError, "only a cash account can be a credit card"):
            Holding(AssetType.OTHER, "Car", manual_value_cents=100, is_card=True)
        with self.assertRaisesRegex(ValueError, "only a credit card has cash back"):
            Holding(AssetType.CASH, "Checking", manual_value_cents=100, cashback_pct=1.5)
        with self.assertRaisesRegex(ValueError, "between 0% and 10%"):
            Holding(AssetType.CASH, "Card", manual_value_cents=0, is_card=True, cashback_pct=15)


class CardStoreTests(unittest.TestCase):
    def test_upgrading_keeps_accounts_as_they_were(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "finance.db")
            conn = sqlite3.connect(path)
            for version, script in enumerate(MIGRATIONS[:10], start=1):
                conn.executescript(f"BEGIN;\n{script}\nPRAGMA user_version = {version};\nCOMMIT;")
            conn.execute("INSERT INTO holdings (asset_type, name, quantity, manual_value_cents) "
                         "VALUES ('cash', 'Checking', 1, 50000)")
            conn.commit()
            conn.close()
            store = Store(path)
            try:
                checking = store.holdings()[0]
                self.assertEqual((checking.name, checking.is_card, checking.cashback_pct), ("Checking", False, None))
                card = store.get_holding(store.add_holding(
                    Holding(AssetType.CASH, "Freedom", manual_value_cents=-35000, is_card=True, cashback_pct=1.5)))
                self.assertEqual((card.is_card, card.cashback_pct, card.manual_value_cents), (True, 1.5, -35000))
            finally:
                store.close()

    def test_the_ai_is_told_what_you_owe_and_earn(self):
        s = Store(":memory:")
        try:
            s.add_holding(Holding(AssetType.CASH, "Checking", manual_value_cents=100000, balance_as_of=TODAY))
            card = s.add_holding(Holding(AssetType.CASH, "Freedom", manual_value_cents=-35000, balance_as_of=TODAY,
                                         is_card=True, cashback_pct=1.5))
            s.add_transaction(Transaction("Groceries", 20000, "Food", date(2026, 11, 3), account_id=card))
            facts = savings_facts(s, PriceService(s, FakeProvider({})), TODAY)
        finally:
            s.close()
        self.assertIn("Cash in your accounts right now: $1,000.00.", facts)  # the card isn't cash
        self.assertIn("Owed on credit cards right now: $350.00 (Freedom $350.00).", facts)
        self.assertIn("Freedom gives 1.5% cash back on every purchase: about $3.00 earned", facts)


@unittest.skipIf(TestClient is None, "install requirements-dev.txt to test the web API")
class CardApiTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        app = create_app(os.path.join(self.folder.name, "finance.db"), provider=FakeProvider({}),
                         today=lambda: TODAY, static_dir=None)
        self.client = TestClient(app)
        sign_in(self.client)
        self.checking = self.add("Checking", "1000")["id"]

    def tearDown(self):
        self.client.close()
        self.folder.cleanup()

    def add(self, name, value, **card):
        response = self.client.post("/api/holdings", json={"asset_type": "cash", "name": name, "value": value, **card})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def spend(self, card_id, amount, day, kind="expense"):
        response = self.client.post("/api/transactions", json={
            "description": "Store", "amount": amount, "category": "Food", "occurred_on": day, "kind": kind,
            "account_id": card_id})
        self.assertEqual(response.status_code, 201, response.text)

    def cashback(self, card_id):
        return self.client.get(f"/api/holdings/{card_id}/activity").json()["cashback"]

    def test_a_card_is_an_account_you_owe_on(self):
        card = self.add("Freedom", "350", is_card=True, cashback_pct="1.5%")
        self.assertEqual((card["is_card"], card["cashback_pct"], card["manual_value_cents"]), (True, 1.5, -35000))
        self.spend(card["id"], "45", TODAY.isoformat())  # a purchase adds to what you owe
        paid = self.client.post("/api/transfers", json={"from_account_id": self.checking, "to_account_id": card["id"],
                                                        "amount": "200", "occurred_on": TODAY.isoformat()})
        self.assertEqual(paid.status_code, 201)  # paying it is a transfer from the bank

        worth = self.client.get("/api/net-worth").json()
        balances = {line["name"]: line["balance_cents"] for line in worth["lines"]}
        self.assertEqual(balances, {"Checking": 80000, "Freedom": -19500})  # owed $350 + $45 - $200
        self.assertEqual((worth["total_cents"], worth["liquid_cents"], worth["cards_cents"]), (60500, 80000, -19500))
        self.assertEqual(worth["by_type"], [{"asset_type": "cash", "value_cents": 80000}])  # the card isn't a slice

        # Setting what you owe today starts from there.
        self.client.patch(f"/api/holdings/{card['id']}", json={"value": "120"})
        line = next(l for l in self.client.get("/api/net-worth").json()["lines"] if l["name"] == "Freedom")
        self.assertEqual(line["balance_cents"], -12000)

    def test_cash_back_and_cashing_out(self):
        card = self.add("Freedom", "0", is_card=True, cashback_pct="1.5")["id"]
        self.spend(card, "100", "2026-11-03")
        self.spend(card, "40", "2026-11-10")
        self.spend(card, "10", "2026-11-12", kind="income")  # a refund
        c = self.cashback(card)
        self.assertEqual((c["month_spent_cents"], c["month_earned_cents"]), (13000, 195))
        self.assertEqual((c["since_earned_cents"], c["last_cashout"], c["cashed_out_cents"]), (195, None, 0))

        out = self.client.post(f"/api/holdings/{card}/cashouts",
                               json={"amount": "56.55", "occurred_on": "2026-11-20", "account_id": self.checking})
        self.assertEqual(out.status_code, 201, out.text)
        tx = out.json()["transaction"]
        self.assertEqual((tx["kind"], tx["category"], tx["account_id"], tx["amount_cents"]),
                         ("income", "Cash back", self.checking, 5655))
        self.assertEqual(tx["description"], "Cash back from Freedom")

        self.spend(card, "20", "2026-11-21")
        c = self.cashback(card)
        self.assertEqual((c["since_spent_cents"], c["since_earned_cents"], c["last_cashout"]), (2000, 30, "2026-11-20"))
        self.assertEqual((c["cashed_out_year_cents"], c["cashouts"][0]["into"]), (5655, "Checking"))

        # A statement credit lowers what you owe, and isn't a refund that takes cash back away.
        credit = self.client.post(f"/api/holdings/{card}/cashouts", json={"amount": "5", "account_id": card})
        self.assertEqual(credit.status_code, 201)
        c = self.cashback(card)
        self.assertEqual((c["month_spent_cents"], c["cashed_out_cents"]), (15000, 6155))
        self.assertTrue(c["cashouts"][0]["statement_credit"])
        line = next(l for l in self.client.get("/api/net-worth").json()["lines"] if l["name"] == "Freedom")
        self.assertEqual(line["balance_cents"], 500)  # set to $0 owed today, then a $5 credit

    def test_what_isnt_allowed(self):
        card = self.add("Freedom", "0", is_card=True)["id"]
        bad = [
            {"asset_type": "cash", "name": "X", "value": "0", "is_card": True, "cashback_pct": "abc"},
            {"asset_type": "cash", "name": "X", "value": "0", "is_card": True, "cashback_pct": "11"},
            {"asset_type": "cash", "name": "X", "value": "0", "cashback_pct": "1"},          # not a card
            {"asset_type": "other", "name": "X", "value": "0", "is_card": True},
        ]
        for body in bad:
            self.assertEqual(self.client.post("/api/holdings", json=body).status_code, 400, body)

        self.assertEqual(self.client.patch(f"/api/holdings/{card}", json={"cashback_pct": "2%"}).json()["cashback_pct"], 2.0)
        self.assertIsNone(self.client.patch(f"/api/holdings/{card}", json={"cashback_pct": ""}).json()["cashback_pct"])
        self.assertEqual(self.client.patch(f"/api/holdings/{self.checking}", json={"cashback_pct": "1"}).status_code, 400)

        self.assertEqual(self.client.post(f"/api/holdings/{self.checking}/cashouts", json={"amount": "5"}).status_code, 404)
        self.assertEqual(self.client.post(f"/api/holdings/{card}/cashouts", json={"amount": "0"}).status_code, 400)
        goal = self.client.post("/api/goals", json={"name": "Trip", "target": "500", "account_id": card})
        self.assertEqual(goal.status_code, 400)  # savings don't sit on a credit card
        self.assertIn("credit card", goal.json()["detail"])
        ok = self.client.post("/api/goals", json={"name": "Trip", "target": "500", "account_id": self.checking})
        self.assertEqual(ok.status_code, 201)


if __name__ == "__main__":
    unittest.main()
