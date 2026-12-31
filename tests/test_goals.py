"""Savings goals, your pay, and the AI's savings check."""

import os
import sqlite3
import tempfile
import unittest
from datetime import date

from finance_tracker.analyst import Review, goal_plans, savings_facts, waiting_for
from finance_tracker.models import AssetType, Holding, Kind, SavingsGoal, Transaction
from finance_tracker.prices import PriceService
from finance_tracker.reports import GoalPlan, monthly_pay_cents
from finance_tracker.store import MIGRATIONS, Store

try:
    from fastapi.testclient import TestClient

    from finance_tracker.api import create_app
except (ImportError, RuntimeError):  # RuntimeError: fastapi without httpx (requirements-dev.txt)
    TestClient = None

from tests.support import ask_in_chat, sign_in
from tests.test_prices import FakeProvider

TODAY = date(2026, 11, 22)


class GoalMathTests(unittest.TestCase):
    def test_per_month(self):
        plan = GoalPlan("Japan", 150000, 60000, date(2027, 5, 22), TODAY)  # 181 days away
        self.assertEqual((plan.left_cents, round(plan.share, 2)), (90000, 0.4))
        self.assertAlmostEqual(plan.months_left, 5.95, delta=0.01)
        self.assertEqual(plan.per_month_cents, 15135)  # $900 over 5.95 months
        self.assertIsNone(GoalPlan("Fund", 100000, 0, None, TODAY).per_month_cents)
        self.assertEqual(GoalPlan("Late", 100000, 40000, date(2026, 11, 1), TODAY).per_month_cents, 60000)
        self.assertEqual(GoalPlan("Done", 100000, 120000, date(2027, 1, 1), TODAY).per_month_cents, 0)

    def test_take_home_pay(self):
        # $18.50 x 20 hours x 52 weeks / 12 = $1,603.33 a month, minus 7% tax = $1,491.10
        self.assertEqual(monthly_pay_cents(1850, 20, 7), 149110)
        self.assertEqual(monthly_pay_cents(1850, 20), 160333)


class SavingsFactsTests(unittest.TestCase):
    def setUp(self):
        self.store = Store(":memory:")
        s = self.store
        for month in (8, 9, 10):
            s.add_transaction(Transaction("Paycheck", 150000, "Salary", date(2026, month, 1), Kind.INCOME))
            s.add_transaction(Transaction("Food", 40000, "Food", date(2026, month, 5)))
            s.add_transaction(Transaction("Rent", 120000, "Housing", date(2026, month, 1)))  # covered
        s.set_setting("covered_categories", '["Housing"]')
        s.set_setting("covered_note", "Family pays")
        s.set_setting("income_hourly_cents", "1850")
        s.set_setting("income_hours_per_week", "20")
        s.set_setting("income_tax_pct", "7")
        savings = s.add_holding(Holding(AssetType.CASH, "Savings", manual_value_cents=60000, balance_as_of=TODAY))
        s.add_goal(SavingsGoal("Japan trip", 150000, target_date=date(2027, 5, 22), account_id=savings))
        s.add_goal(SavingsGoal("Laptop", 120000, saved_cents=20000))

    def tearDown(self):
        self.store.close()

    def test_numbers_are_worked_out(self):
        facts = savings_facts(self.store, PriceService(self.store, FakeProvider({})), TODAY)
        self.assertIn("Your pay: $18.50 an hour, about 20 hours a week, with about 7% taken out for taxes. "
                      "That's about $1,491.10 a month take-home ($17.21 an hour after tax).", facts)
        # $18.50 x 5 hours x 52 weeks / 12, less 7%
        self.assertIn("5 more hours a week would add about $372.78 a month", facts)
        self.assertRegex(facts, r"Biggest categories you control \(average a month\): .*\$[\d.,]+ \(about [\d.]+ hours of work\)")
        self.assertIn("Income recorded in the last 3 complete month(s): Aug $1,500.00, Sep $1,500.00, "
                      "Oct $1,500.00; average $1,500.00.", facts)
        self.assertIn("Spending you control in those months: average $400.00 (costs covered by someone else "
                      "-- Housing -- left out).", facts)
        self.assertIn("- From recorded income: $1,100.00 on average", facts)
        self.assertIn("- From your pay estimate: $1,091.10", facts)
        self.assertIn("Cash in your accounts right now: $600.00.", facts)
        self.assertIn("- #1 Japan trip: $900.00 still to go (saved $600.00 of $1,500.00 so far, 40%); to reach it by "
                      "May 22, 2027, put aside $151.35 a month (about 8.8 hours of work a month)", facts)
        self.assertIn("- #2 Laptop: $1,000.00 still to go (saved $200.00 of $1,200.00 so far, 17%); no date set", facts)
        self.assertIn("Goals with dates need $151.35 a month together: 14% of what's left over each month, "
                      "so they fit.", facts)

    def test_paid_every_two_weeks(self):
        self.store.set_setting("income_pay_schedule", "biweekly")
        facts = savings_facts(self.store, PriceService(self.store, FakeProvider({})), TODAY)
        # $1,091.10 a month left over x 12 / 26 paychecks
        self.assertIn("Per paycheck: about $503.58 left over to save from each one.", facts)
        # $900 to go by May 22: 181 days, about 12 paychecks (no payday entered to count from)
        self.assertIn("put aside $151.35 a month (about 8.8 hours of work a month), or $75.00 from each paycheck "
                      "(12 paychecks until then)", facts)
        self.assertIn("Goals with dates need $151.35 a month together ($75.00 from each paycheck): 14%", facts)

    def test_money_from_parents_for_covered_costs(self):
        # Parents send $19,900 for tuition and rent; the rest is the student's.
        s = self.store
        s.add_transaction(Transaction("From mom and dad", 1990000, "Parents", date(2026, 9, 2), Kind.INCOME))
        s.add_transaction(Transaction("Fall tuition", 800000, "Tuition", date(2026, 9, 10)))
        s.set_setting("covered_categories", '["Housing", "Tuition"]')
        s.set_setting("covered_income_categories", '["parents"]')
        facts = savings_facts(s, PriceService(s, FakeProvider({})), TODAY)
        # Monthly: only the paychecks count, so what's left over stays realistic.
        self.assertIn("Income you earned in the last 3 complete month(s): Aug $1,500.00, Sep $1,500.00, "
                      "Oct $1,500.00; average $1,500.00. (Money from Parents is left out: it pays for covered costs.)",
                      facts)
        self.assertIn("- From recorded income: $1,100.00 on average", facts)
        # Over the year: $19,900 in; rent 3 x $1,200 + tuition $8,000 = $11,600 out; $8,300 is theirs.
        self.assertIn("Money from Parents in the last 12 months: $19,900.00. Covered costs (Housing, Tuition) "
                      "paid in that time: $11,600.00.", facts)
        self.assertIn("That leaves $8,300.00 of it for you: a one-time amount, not monthly income.", facts)

        from finance_tracker.analyst import month_facts
        september = month_facts(s, "2026-09", TODAY)
        self.assertIn("Of that, $19,900.00 is money from Parents for covered costs; income you earned: $1,500.00",
                      september)

    def test_a_big_deposit_isnt_monthly_income(self):
        # One $19,980 deposit from family, not marked as paying for covered costs.
        s = self.store
        s.add_transaction(Transaction("From mom", 1998000, "Family", date(2026, 10, 1), Kind.INCOME))
        s.add_transaction(Transaction("Groceries", 140000, "Groceries", date(2026, 10, 9)))
        facts = savings_facts(s, PriceService(s, FakeProvider({})), TODAY)
        self.assertIn("Aug $1,500.00, Sep $1,500.00, Oct $1,500.00; average $1,500.00", facts)  # without the $19,980
        self.assertIn("One-time deposits, left out of the monthly figures (they aren't regular income):\n"
                      "- Oct 1: From mom (Family) $19,980.00", facts)
        self.assertIn("If one of these pays for covered costs (Housing), that's what it's for", facts)
        # Pay estimate $1,491.10 - spending you control ($400 + $1,400/3 = $866.67) = $624.43
        self.assertIn("Best estimate (from your pay estimate): about $624.43 left over to save each month.", facts)

    def test_spending_more_than_you_earn(self):
        self.store.set_setting("income_hours_per_week", "4")  # about $298 a month
        facts = savings_facts(self.store, PriceService(self.store, FakeProvider({})), TODAY)
        self.assertIn("Best estimate (from your pay estimate): you spend about $101.78 a month more than you earn, "
                      "so nothing is left over to save from income right now", facts)

    def test_goals_sharing_an_account_dont_count_the_same_money(self):
        s = self.store
        savings = s.goals()[0].account_id  # $600 in Savings, for the Japan trip
        s.add_goal(SavingsGoal("Concert", 30000, account_id=savings))
        facts = savings_facts(s, PriceService(s, FakeProvider({})), TODAY)
        # All $600 goes to #1; the concert gets nothing until the trip is reached.
        self.assertIn("- #3 Concert: $300.00 still to go (saved $0.00 of $300.00 so far, 0%); its account goes to "
                      "Japan trip first; no date set", facts)

    def test_goals_that_dont_fit(self):
        self.store.add_goal(SavingsGoal("Car", 1200000, target_date=date(2027, 5, 22)))  # $2,017 a month
        facts = savings_facts(self.store, PriceService(self.store, FakeProvider({})), TODAY)
        self.assertIn("so they don't fit without spending less or earning more", facts)

    def test_without_pay_set(self):
        self.store.set_setting("income_hourly_cents", "")
        facts = savings_facts(self.store, PriceService(self.store, FakeProvider({})), TODAY)
        self.assertIn("Your hourly pay isn't set in Settings", facts)
        self.assertNotIn("hours of work", facts)


class RankingTests(unittest.TestCase):
    """Goals in the order you rank them, and an account's money shared out down that order."""

    def setUp(self):
        self.store = Store(":memory:")
        s = self.store
        self.savings = s.add_holding(Holding(AssetType.CASH, "Savings", manual_value_cents=100000, balance_as_of=TODAY))
        self.trip = s.add_goal(SavingsGoal("Japan trip", 60000, account_id=self.savings))
        self.laptop = s.add_goal(SavingsGoal("Laptop", 80000, account_id=self.savings))
        self.bike = s.add_goal(SavingsGoal("Bike", 50000, saved_cents=10000))  # set aside by hand

    def tearDown(self):
        self.store.close()

    def progress(self):
        s = self.store
        goals = s.goals()
        plans = goal_plans(s, PriceService(s, FakeProvider({})), goals, {self.savings: 100000}, TODAY)
        return [(g.name, p.saved_cents, ahead) for g, p, ahead in zip(goals, plans, waiting_for(goals, plans))]

    def test_new_goals_go_last(self):
        self.assertEqual([g.id for g in self.store.goals()], [self.trip, self.laptop, self.bike])

    def test_money_fills_the_top_goal_first(self):
        # $1,000 in Savings: $600 reaches the trip, the other $400 goes to the laptop.
        self.assertEqual(self.progress(), [("Japan trip", 60000, None), ("Laptop", 40000, None), ("Bike", 10000, None)])

    def test_ranking_changes_who_gets_it(self):
        self.store.rank_goals([self.laptop, self.bike, self.trip])
        # The laptop's $800 comes first now; the trip gets the $200 beyond it.
        self.assertEqual(self.progress(), [("Laptop", 80000, None), ("Bike", 10000, None), ("Japan trip", 20000, None)])

    def test_a_goal_waits_for_the_one_above_it(self):
        s = self.store
        s.update_goal(self.trip, SavingsGoal("Japan trip", 150000, account_id=self.savings))  # more than Savings has
        self.assertEqual(self.progress(), [("Japan trip", 100000, None), ("Laptop", 0, "Japan trip"),
                                           ("Bike", 10000, None)])
        # Ranking doesn't change when a goal is edited.
        self.assertEqual([g.id for g in s.goals()], [self.trip, self.laptop, self.bike])

    def test_the_order_has_to_list_every_goal_once(self):
        for bad in ([self.trip, self.laptop], [self.trip, self.laptop, self.bike, self.bike],
                    [self.trip, self.laptop, 999]):
            with self.assertRaisesRegex(ValueError, "every goal once"):
                self.store.rank_goals(bad)
        self.store.delete_goal(self.laptop)
        self.store.rank_goals([self.bike, self.trip])
        self.assertEqual([g.name for g in self.store.goals()], ["Bike", "Japan trip"])

    def test_each_goal_gets_its_own_color(self):
        s = self.store
        self.assertEqual([g.color for g in s.goals()], ["peacock", "tangerine", "sage"])  # in order, as added
        # Editing a goal keeps its color unless a new one is picked.
        s.update_goal(self.trip, SavingsGoal("Japan trip", 70000, account_id=self.savings))
        self.assertEqual(s.get_goal(self.trip).color, "peacock")
        s.update_goal(self.trip, SavingsGoal("Japan trip", 70000, account_id=self.savings, color="banana"))
        self.assertEqual(s.get_goal(self.trip).color, "banana")
        # A new goal gets the first color nobody has (peacock is free again); ranking doesn't repaint anyone.
        s.rank_goals([self.bike, self.laptop, self.trip])
        car = s.add_goal(SavingsGoal("Car", 500000))
        self.assertEqual([(g.name, g.color) for g in s.goals()],
                         [("Bike", "sage"), ("Laptop", "tangerine"), ("Japan trip", "banana"), ("Car", "peacock")])
        # Once every color is taken, they go round again.
        for n in range(4):
            s.add_goal(SavingsGoal(f"Goal {n}", 1000))
        self.assertEqual(len({g.color for g in s.goals()}), 8)
        self.assertEqual(s.get_goal(s.add_goal(SavingsGoal("Ninth", 1000))).color, "peacock")  # from the start
        with self.assertRaisesRegex(ValueError, "the color must be one of"):
            SavingsGoal("X", 100, color="mauve")
        self.assertIsNotNone(car)

    def test_upgrading_keeps_the_order_they_were_shown_in(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "finance.db")
            conn = sqlite3.connect(path)
            for version, script in enumerate(MIGRATIONS[:8], start=1):
                conn.executescript(f"BEGIN;\n{script}\nPRAGMA user_version = {version};\nCOMMIT;")
            for name, when in [("Someday", None), ("Laptop", "2027-03-01"), ("Japan", "2027-01-15")]:
                conn.execute("INSERT INTO savings_goals (name, target_cents, target_date, created_at) "
                             "VALUES (?, 100000, ?, '2026-11-01')", (name, when))
            conn.commit()
            conn.close()
            store = Store(path)
            try:
                # Soonest date first, goals without one last: how the list looked before ranking.
                self.assertEqual([g.name for g in store.goals()], ["Japan", "Laptop", "Someday"])
                # ...and get colors in that order, like new goals do.
                self.assertEqual([g.color for g in store.goals()], ["peacock", "tangerine", "sage"])
                store.add_goal(SavingsGoal("Bike", 50000))
                self.assertEqual(store.goals()[-1].name, "Bike")
            finally:
                store.close()


class FakeAI:
    sent = []

    def __init__(self, url):
        pass

    def models(self):
        return ["qwen3.5:latest"]

    def savings_review(self, model, facts):
        FakeAI.sent.append(facts)
        return {"headline": "You can save about $1,100 a month.", "can_save": ["a"], "goals": ["b"], "ideas": ["c"]}

    def review(self, model, facts, focus=False):
        return Review("h", ["o"], ["s"])

    def chat_stream(self, model, messages, tools):
        FakeAI.sent.append(list(messages))
        yield {"content": "The Japan trip needs $151.35 a month."}


@unittest.skipIf(TestClient is None, "install requirements-dev.txt to test the web API")
class GoalApiTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        app = create_app(os.path.join(self.folder.name, "finance.db"), provider=FakeProvider({"TWD=X": 32.0}),
                         today=lambda: TODAY, static_dir=None, ai_client_factory=FakeAI)
        self.client = TestClient(app)
        sign_in(self.client)
        FakeAI.sent = []

    def tearDown(self):
        self.client.close()
        self.folder.cleanup()

    def test_goals(self):
        c = self.client
        savings = c.post("/api/holdings", json={"asset_type": "cash", "name": "Savings", "value": "400"}).json()
        trip = c.post("/api/goals", json={"name": "Japan trip", "target": "1,500", "target_date": "2027-05-22",
                                          "account_id": savings["id"]}).json()
        self.assertEqual((trip["saved_cents"], trip["left_cents"], trip["account_name"]), (40000, 110000, "Savings"))
        self.assertEqual(trip["per_month_cents"], 18498)  # $1,100 over 5.95 months
        # A goal in NT$ with an amount set aside by hand: NT$9,600 of NT$32,000 at 32 per dollar.
        laptop = c.post("/api/goals", json={"name": "Laptop", "target": "32000", "currency": "TWD", "saved": "9600"}).json()
        self.assertEqual((laptop["target_cents"], laptop["saved_cents"], laptop["per_month_cents"]), (100000, 30000, None))

        moved = c.put(f"/api/goals/{laptop['id']}", json={"name": "Laptop", "target": "32000", "currency": "TWD",
                                                          "saved": "16000", "target_date": "2027-01-22"}).json()
        self.assertEqual((moved["saved_cents"], moved["target_date"]), (50000, "2027-01-22"))
        listed = c.get("/api/goals").json()
        self.assertEqual([(g["name"], g["rank"], g["color"]) for g in listed],
                         [("Japan trip", 1, "peacock"), ("Laptop", 2, "tangerine")])  # as added
        repainted = c.put(f"/api/goals/{trip['id']}", json={"name": "Japan trip", "target": "1,500", "color": "Grape",
                                                            "account_id": savings["id"],
                                                            "target_date": "2027-05-22"}).json()
        self.assertEqual(repainted["color"], "grape")
        self.assertEqual(c.put(f"/api/goals/{trip['id']}", json={"name": "Japan trip", "target": "1,500",
                                                                 "color": "mauve"}).status_code, 400)

        # Rank the laptop first.
        ranked = c.put("/api/goals/order", json={"ids": [laptop["id"], trip["id"]]}).json()
        self.assertEqual([(g["name"], g["rank"]) for g in ranked], [("Laptop", 1), ("Japan trip", 2)])
        self.assertEqual(c.get("/api/goals").json(), ranked)
        for bad in [[laptop["id"]], [laptop["id"], laptop["id"]], [laptop["id"], trip["id"], 999]]:
            self.assertEqual(c.put("/api/goals/order", json={"ids": bad}).status_code, 400, bad)

        # A second goal on Savings waits until the trip, above it, is reached.
        concert = c.post("/api/goals", json={"name": "Concert", "target": "100", "account_id": savings["id"]}).json()
        self.assertEqual((concert["rank"], concert["saved_cents"], concert["waiting_for"]), (3, 0, "Japan trip"))
        ranked = c.put("/api/goals/order", json={"ids": [concert["id"], laptop["id"], trip["id"]]}).json()
        self.assertEqual([(g["name"], g["saved_cents"], g["waiting_for"]) for g in ranked],
                         [("Concert", 10000, None), ("Laptop", 50000, None), ("Japan trip", 30000, None)])
        c.delete(f"/api/goals/{concert['id']}")

        for bad in [{"name": "", "target": "5"}, {"name": "X", "target": "0"}, {"name": "X", "target": "5", "currency": "XYZ"},
                    {"name": "X", "target": "5", "account_id": 999}]:
            self.assertEqual(c.post("/api/goals", json=bad).status_code, 400)
        self.assertEqual(c.delete(f"/api/goals/{laptop['id']}").status_code, 204)
        self.assertEqual(c.delete(f"/api/goals/{laptop['id']}").status_code, 404)
        self.assertEqual(c.put("/api/goals/999", json={"name": "X", "target": "5"}).status_code, 404)

    def test_getting_a_goal(self):
        """What it really cost becomes an expense, the goal goes away, and undo puts both back."""
        c = self.client
        savings = c.post("/api/holdings", json={"asset_type": "cash", "name": "Savings", "value": "2000"}).json()
        for name, target in (("Bike", "300"), ("Laptop", "1200"), ("Japan trip", "1,500")):
            c.post("/api/goals", json={"name": name, "target": target, "target_date": "2027-05-22",
                                       "account_id": savings["id"]})
        before = c.get("/api/goals").json()
        laptop = before[1]
        balance = lambda: next(l for l in c.get("/api/net-worth").json()["lines"] if l["id"] == savings["id"])["value_cents"]
        self.assertEqual(balance(), 200000)

        response = c.post(f"/api/goals/{laptop['id']}/got", json={  # $1,200 before tax
            "amount": "1322.40", "category": "Electronics", "account_id": savings["id"]})
        self.assertEqual(response.status_code, 201, response.text)
        got = response.json()
        tx = got["transaction"]
        self.assertEqual((tx["description"], tx["amount_cents"], tx["kind"], tx["category"], tx["occurred_on"], tx["account_id"]),
                         ("Laptop", 132240, "expense", "Electronics", "2026-11-22", savings["id"]))
        self.assertEqual(balance(), 200000 - 132240)
        self.assertEqual([(g["name"], g["rank"]) for g in c.get("/api/goals").json()], [("Bike", 1), ("Japan trip", 2)])
        # A second tap finds nothing left to get, and adds nothing.
        again = c.post(f"/api/goals/{laptop['id']}/got", json={"amount": "1322.40", "category": "Electronics"})
        self.assertEqual(again.status_code, 404)
        self.assertEqual(c.get("/api/transactions").json()["total"], 1)

        restored = c.post("/api/goals/restore", json=got["undo"])
        self.assertEqual(restored.status_code, 201, restored.text)
        self.assertEqual(restored.json(), laptop)
        self.assertEqual(c.get("/api/goals").json(), before)  # back in second place, with its id and color
        self.assertEqual(c.get("/api/transactions").json()["total"], 0)
        self.assertEqual(balance(), 200000)
        self.assertEqual(c.post("/api/goals/restore", json=got["undo"]).status_code, 409)
        self.assertEqual(len(c.get("/api/goals").json()), 3)

    def test_getting_a_goal_is_all_or_nothing(self):
        c = self.client
        goal = c.post("/api/goals", json={"name": "Laptop", "target": "1200"}).json()
        for bad in [{"amount": "", "category": "Tech"}, {"amount": "0", "category": "Tech"}, {"amount": "abc", "category": "Tech"},
                    {"amount": "5", "category": ""}, {"amount": "5", "category": "Tech", "account_id": 999},
                    {"amount": "5", "category": "Tech", "occurred_on": "2026-11-23"}]:  # tomorrow
            self.assertEqual(c.post(f"/api/goals/{goal['id']}/got", json=bad).status_code, 400, bad)
        self.assertEqual(c.post("/api/goals/999/got", json={"amount": "5", "category": "Tech"}).status_code, 404)
        self.assertEqual((len(c.get("/api/goals").json()), c.get("/api/transactions").json()["total"]), (1, 0))

    def test_getting_a_goal_with_another_account(self):
        """Paid from an account in another currency: the amount is in that account's."""
        c = self.client
        taiwan = c.post("/api/holdings", json={"asset_type": "cash", "name": "Taiwan", "value": "50000", "currency": "TWD"}).json()
        goal = c.post("/api/goals", json={"name": "Camera", "target": "500"}).json()
        got = c.post(f"/api/goals/{goal['id']}/got", json={
            "amount": "16000", "category": "Shopping", "account_id": taiwan["id"], "occurred_on": "2026-11-20"}).json()
        tx = got["transaction"]
        self.assertEqual((tx["amount_cents"], tx["paid_cents"], tx["currency"], tx["occurred_on"]),
                         (50000, 1600000, "TWD", "2026-11-20"))

    def test_undo_after_other_changes(self):
        """A new goal took its id, its account is gone, and its expense was deleted by hand."""
        c = self.client
        savings = c.post("/api/holdings", json={"asset_type": "cash", "name": "Savings", "value": "2000"}).json()
        goal = c.post("/api/goals", json={"name": "Laptop", "target": "1200", "account_id": savings["id"]}).json()
        got = c.post(f"/api/goals/{goal['id']}/got", json={"amount": "1300", "category": "Tech"}).json()
        c.delete(f"/api/transactions/{got['transaction']['id']}")
        c.delete(f"/api/holdings/{savings['id']}")
        bike = c.post("/api/goals", json={"name": "Bike", "target": "300"}).json()
        self.assertEqual(bike["id"], goal["id"])
        back = c.post("/api/goals/restore", json=got["undo"]).json()
        self.assertEqual((back["name"], back["account_id"], back["target_cents"]), ("Laptop", None, 120000))
        self.assertNotEqual(back["id"], bike["id"])
        self.assertEqual({g["name"] for g in c.get("/api/goals").json()}, {"Laptop", "Bike"})
        bad = {**got["undo"], "goal": {**got["undo"]["goal"], "created_at": "yesterday"}}
        self.assertEqual(c.post("/api/goals/restore", json=bad).status_code, 400)

    def test_income_settings_and_savings_check(self):
        c = self.client
        income = c.put("/api/settings", json={"income_hourly": "18.50", "income_hours_per_week": 20,
                                              "income_tax_pct": 7}).json()["income"]
        self.assertEqual((income["hourly_cents"], income["hours_per_week"], income["monthly_cents"]), (1850, 20, 149110))
        self.assertEqual(c.put("/api/settings", json={"income_hourly": "lots"}).status_code, 400)
        self.assertEqual(c.put("/api/settings", json={"income_tax_pct": 99}).status_code, 422)

        self.assertEqual(c.post("/api/ai/savings").status_code, 400)  # AI not set up
        c.put("/api/settings", json={"ai_url": "http://pc:11434"})
        check = c.post("/api/ai/savings").json()
        self.assertEqual(check["review"]["headline"], "You can save about $1,100 a month.")
        self.assertIn("Your pay: $18.50 an hour", check["facts"])

        # Asking about it: the chat keeps the check and its facts.
        _, answer = ask_in_chat(c, "How long for Japan?", about={
            "kind": "savings", "key": f"savings:{check['created_at']}", "title": "Savings check",
            "analysis": check["review"]["headline"], "facts": check["facts"], "model": check["model"]})
        self.assertEqual(answer["content"], "The Japan trip needs $151.35 a month.")
        self.assertIn("You can save about $1,100 a month.", FakeAI.sent[-1][1]["content"])
        self.assertIn("Your pay: $18.50 an hour", FakeAI.sent[-1][1]["content"])

        cleared = c.put("/api/settings", json={"income_hourly": ""}).json()["income"]
        self.assertEqual((cleared["hourly_cents"], cleared["monthly_cents"]), (None, None))

    def test_covered_income_setting_and_changes(self):
        c = self.client
        c.post("/api/transactions", json={"description": "Mom", "amount": "500", "category": "Parents",
                                          "kind": "income", "occurred_on": "2026-11-01"})
        saved = c.put("/api/settings", json={"covered_income_categories": ["parents"]}).json()
        self.assertEqual(saved["covered_income_categories"], ["Parents"])
        self.assertEqual(c.put("/api/settings", json={"covered_income_categories": ["Nope"]}).status_code, 400)
        # A big deposit that isn't marked shows up as a one-off, until it is.
        c.post("/api/transactions", json={"description": "From mom", "amount": "19980", "category": "Family",
                                          "kind": "income", "occurred_on": "2026-10-01"})
        self.assertEqual([t["category"] for t in c.get("/api/savings/one-offs").json()], ["Family"])
        c.put("/api/settings", json={"covered_income_categories": ["Parents", "Family"]})
        self.assertEqual(c.get("/api/savings/one-offs").json(), [])
        # Goals count as data the savings check depends on.
        before = c.get("/api/ai/changed").json()["changed_at"]
        c.post("/api/goals", json={"name": "Pi", "target": "260"})
        self.assertGreater(c.get("/api/ai/changed").json()["changed_at"], before)


if __name__ == "__main__":
    unittest.main()
