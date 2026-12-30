"""Your next paycheck: what it works out to, and what the AI is told."""

import os
import tempfile
import unittest
from datetime import date

from finance_tracker.analyst import Review, savings_facts
from finance_tracker.models import AssetType, Holding, SavingsGoal
from finance_tracker.paycheck import (
    clear_paycheck,
    describe_paycheck,
    estimate_cents,
    next_paycheck,
    save_paycheck,
)
from finance_tracker.prices import PriceService
from finance_tracker.reports import GoalPlan, goal_per_paycheck, paycheck_pay_cents, paydays_until, upcoming_paydays
from finance_tracker.store import Store

try:
    from fastapi.testclient import TestClient

    from finance_tracker.api import create_app
except (ImportError, RuntimeError):  # RuntimeError: fastapi without httpx (requirements-dev.txt)
    TestClient = None

from tests.support import ask_in_chat, sign_in
from tests.test_prices import FakeProvider

TODAY = date(2026, 11, 29)  # a Sunday
FRIDAY = date(2026, 12, 4)


def with_pay(store, hourly="1850", tax="7", currency="USD"):
    store.set_setting("income_hourly_cents", hourly)
    store.set_setting("income_hours_per_week", "20")
    store.set_setting("income_tax_pct", tax)
    store.set_setting("income_currency", currency)


class PaycheckTests(unittest.TestCase):
    def setUp(self):
        self.store = Store(":memory:")
        with_pay(self.store)

    def tearDown(self):
        self.store.close()

    def test_estimate(self):
        # $18.50 x 38 hours = $703.00, minus 7% tax = $653.79
        self.assertEqual(estimate_cents(1850, 38, 7), 65379)
        self.assertEqual(estimate_cents(1850, 37.5), 69375)

    def test_an_amount_you_typed_in(self):
        p = save_paycheck(self.store, FRIDAY, 38, 61240, TODAY)
        self.assertEqual((p.cents, p.estimated, p.per_hour_cents), (61240, False, 1612))  # $612.40 / 38
        self.assertEqual(p.deducted_pct, 12.9)  # $703.00 at $18.50 an hour; $612.40 of it is paid
        self.assertEqual(
            describe_paycheck(p, TODAY),
            "Your next paycheck: $612.40 on Friday, Dec 4 (in 5 days), for 38 hours of work. That's $16.12 an "
            "hour take-home; at your $18.50 an hour, about 12.9% comes out for taxes and other deductions. "
            "It hasn't been paid yet, so it isn't in your recorded income.",
        )

    def test_worked_out_from_your_hours(self):
        p = save_paycheck(self.store, FRIDAY, 38, None, TODAY)
        self.assertEqual((p.cents, p.estimated, p.deducted_pct), (65379, True, None))
        self.assertEqual(
            describe_paycheck(p, TODAY),
            "Your next paycheck: about $653.79 on Friday, Dec 4 (in 5 days), worked out from 38 hours of work at "
            "$18.50 an hour, minus 7% for taxes. That's $17.21 an hour take-home. It hasn't been paid yet, so it "
            "isn't in your recorded income.",
        )
        # The estimate follows your pay in Settings.
        self.store.set_setting("income_tax_pct", "0")
        self.assertEqual(next_paycheck(self.store).cents, 70300)

    def test_without_hours(self):
        p = save_paycheck(self.store, date(2026, 11, 30), None, 50000, TODAY)
        self.assertEqual(describe_paycheck(p, TODAY), "Your next paycheck: $500.00 on Monday, Nov 30 (tomorrow). "
                                                      "It hasn't been paid yet, so it isn't in your recorded income.")
        self.assertIn("(today)", describe_paycheck(p, date(2026, 11, 30)))
        self.assertIsNone(describe_paycheck(p, date(2026, 12, 1)))  # pay day has passed: not coming any more

    def test_in_another_currency(self):
        with_pay(self.store, hourly="20000", tax="0", currency="TWD")  # NT$200 an hour
        p = save_paycheck(self.store, FRIDAY, 40, 700000, TODAY)
        self.assertEqual(p.currency, "TWD")
        self.assertIn("NT$7,000 (about $218.75) on Friday, Dec 4", describe_paycheck(p, TODAY, rate=32.0))
        self.assertIn("That's NT$175 an hour take-home; at your NT$200 an hour, about 12.5% comes out",
                      describe_paycheck(p, TODAY))

    def test_what_isnt_allowed(self):
        for args, message in [
            ((date(2026, 11, 28), None, 50000), "can't be in the past"),
            ((date(2027, 12, 31), None, 50000), "within the next year"),
            ((FRIDAY, 0, 50000), "hours worked"),
            ((FRIDAY, None, 0), "more than zero"),
            ((FRIDAY, None, None), "enter the amount"),  # no hours to work it out from
        ]:
            with self.assertRaisesRegex(ValueError, message):
                save_paycheck(self.store, *args, TODAY)
        self.store.set_setting("income_hourly_cents", "")
        with self.assertRaisesRegex(ValueError, "set your hourly pay"):
            save_paycheck(self.store, FRIDAY, 38, None, TODAY)

    def test_a_one_time_amount(self):
        # Exempt from Social Security and Medicare now: 12.35% comes out, and what was
        # taken out before comes back with this paycheck.
        self.store.set_setting("income_tax_pct", "12.35")
        p = save_paycheck(self.store, FRIDAY, 37, None, TODAY, 31408, "  Social Security and\nMedicare refund ")
        # $18.50 x 37 = $684.50, minus 12.35% = $599.96; plus $314.08 = $914.04
        self.assertEqual((p.cents, p.extra_cents, p.total_cents), (59996, 31408, 91404))
        self.assertEqual(p.extra_note, "Social Security and Medicare refund")
        self.assertEqual(p.per_hour_cents, 1622)  # the pay alone: $599.96 / 37
        self.assertEqual(
            describe_paycheck(p, TODAY),
            "Your next paycheck: about $914.04 on Friday, Dec 4 (in 5 days): about $599.96 of pay, worked out from "
            "37 hours of work at $18.50 an hour, minus 12.35% for taxes, plus a one-time $314.08 (Social Security "
            "and Medicare refund). The pay alone is $16.22 an hour take-home. It hasn't been paid yet, so it isn't "
            "in your recorded income.",
        )
        # Typed in: what came out is still worked out from the pay alone.
        p = save_paycheck(self.store, FRIDAY, 38, 61240, TODAY, 31408)
        self.assertEqual((p.total_cents, p.per_hour_cents, p.deducted_pct, p.extra_note), (92648, 1612, 12.9, ""))
        self.assertIn("$926.48 on Friday, Dec 4 (in 5 days): $612.40 of pay, for 38 hours of work, plus a "
                      "one-time $314.08. The pay alone is $16.12 an hour", describe_paycheck(p, TODAY))
        # Saved again without it: gone, note and all.
        p = save_paycheck(self.store, FRIDAY, 38, 61240, TODAY, None, "Tax refund")
        self.assertEqual((p.extra_cents, p.extra_note, p.total_cents), (0, "", 61240))

    def test_one_time_amounts_that_arent_allowed(self):
        with self.assertRaisesRegex(ValueError, "one-time amount must be more than zero"):
            save_paycheck(self.store, FRIDAY, 38, 61240, TODAY, 0)
        with self.assertRaisesRegex(ValueError, "at most 60 characters"):
            save_paycheck(self.store, FRIDAY, 38, 61240, TODAY, 100, "x" * 61)
        self.assertIsNone(next_paycheck(self.store))  # nothing was saved

    def test_clear(self):
        save_paycheck(self.store, FRIDAY, 38, 61240, TODAY, 31408, "Tax refund")
        clear_paycheck(self.store)
        self.assertIsNone(next_paycheck(self.store))
        self.assertEqual(save_paycheck(self.store, FRIDAY, 38, 61240, TODAY).extra_cents, 0)

    def test_exempt_from_social_security_and_medicare(self):
        s = self.store
        service = PriceService(s, FakeProvider({}))
        self.assertIn("with about 7% taken out for taxes. ", savings_facts(s, service, TODAY))
        s.set_setting("income_tax_pct", "12.35")
        s.set_setting("income_fica_exempt", "1")
        self.assertIn("Your pay: $18.50 an hour, about 20 hours a week, with about 12.35% taken out for taxes "
                      "(no Social Security or Medicare: you're exempt from those). ", savings_facts(s, service, TODAY))

    def test_the_savings_check_is_told(self):
        s = self.store
        s.add_holding(Holding(AssetType.CASH, "Checking", manual_value_cents=60000, balance_as_of=TODAY))
        save_paycheck(s, FRIDAY, 38, 61240, TODAY)
        facts = savings_facts(s, PriceService(s, FakeProvider({})), TODAY)
        self.assertIn("Your next paycheck: $612.40 on Friday, Dec 4 (in 5 days), for 38 hours of work.", facts)
        self.assertIn("Cash in your accounts right now: $600.00 ($1,212.40 once your next paycheck is in, "
                      "before any spending until then).", facts)
        # A one-time amount paid with it comes in too.
        save_paycheck(s, FRIDAY, 38, 61240, TODAY, 31408, "Social Security and Medicare refund")
        facts = savings_facts(s, PriceService(s, FakeProvider({})), TODAY)
        self.assertIn("plus a one-time $314.08 (Social Security and Medicare refund).", facts)
        self.assertIn("Cash in your accounts right now: $600.00 ($1,526.48 once your next paycheck is in, ", facts)
        # After pay day it's no longer on its way.
        facts = savings_facts(s, PriceService(s, FakeProvider({})), date(2026, 12, 5))
        self.assertNotIn("next paycheck", facts)
        self.assertIn("Cash in your accounts right now: $600.00.", facts)


class PayScheduleTests(unittest.TestCase):
    """Paid every two weeks: the AI thinks in paychecks, not months."""

    def setUp(self):
        self.store = Store(":memory:")
        with_pay(self.store)  # $18.50 an hour, 20 hours a week, 7% tax

    def tearDown(self):
        self.store.close()

    def test_take_home_per_paycheck(self):
        # $18.50 x 20 hours x 2 weeks = $740.00, minus 7% = $688.20
        self.assertEqual(paycheck_pay_cents(1850, 20, "biweekly", 7), 68820)
        self.assertEqual(paycheck_pay_cents(1850, 20, "semimonthly", 7), 74555)  # x 52/24
        self.assertEqual(paycheck_pay_cents(1850, 20, "weekly"), 37000)

    def test_counting_paydays(self):
        march = date(2027, 3, 1)
        # Every two weeks from Friday, Dec 4: Dec 4, 18, Jan 1, 15, 29, Feb 12, 26 -- 7 before Mar 1.
        self.assertEqual(paydays_until("biweekly", TODAY, march, FRIDAY), 7)
        self.assertEqual(upcoming_paydays("biweekly", FRIDAY), [FRIDAY, date(2026, 12, 18), date(2027, 1, 1)])
        # Without the next payday: 92 days at 26 a year.
        self.assertEqual(paydays_until("biweekly", TODAY, march), 6)
        self.assertEqual(paydays_until("semimonthly", TODAY, march, FRIDAY), 6)  # its days don't follow from one
        self.assertEqual(upcoming_paydays("semimonthly", FRIDAY), [])
        self.assertEqual(paydays_until("biweekly", TODAY, date(2026, 12, 3), FRIDAY), 0)

        plan = GoalPlan("Japan", 150000, 60000, march, TODAY)
        self.assertEqual(goal_per_paycheck(plan, "biweekly", FRIDAY), (12857, 7))  # $900 over 7 paychecks
        self.assertIsNone(goal_per_paycheck(GoalPlan("Fund", 100000, 0, None, TODAY), "biweekly"))
        self.assertEqual(goal_per_paycheck(GoalPlan("Soon", 100000, 0, date(2026, 12, 2), TODAY), "biweekly",
                                           FRIDAY), (100000, 0))  # no paycheck before then: all of it now

    def test_the_savings_check_thinks_in_paychecks(self):
        s = self.store
        service = PriceService(s, FakeProvider({}))
        self.assertNotIn("paychecks a year", savings_facts(s, service, TODAY))  # not set: months only
        s.set_setting("income_pay_schedule", "biweekly")
        save_paycheck(s, FRIDAY, 38, 61240, TODAY)
        s.add_goal(SavingsGoal("Japan trip", 150000, target_date=date(2027, 3, 1), saved_cents=60000))
        facts = savings_facts(s, service, TODAY)
        self.assertIn("You're paid every two weeks, 26 paychecks a year: about $688.20 take-home per paycheck, "
                      "from your pay in Settings. Most months have two paychecks, but two months a year have three",
                      facts)
        self.assertIn("Paydays coming up: Dec 4, Dec 18 and Jan 1.", facts)
        self.assertIn(", or $128.57 from each paycheck (7 paychecks until then)", facts)


class FakeAI:
    sent = []

    def __init__(self, url):
        pass

    def models(self):
        return ["qwen3.5:latest"]

    def review(self, model, facts, focus=False):
        return Review("h", ["o"], ["s"])

    def chat_stream(self, model, messages, tools):
        FakeAI.sent.append(list(messages))
        yield {"content": "Your $612.40 paycheck comes Friday: $16.12 an hour for 38 hours."}


@unittest.skipIf(TestClient is None, "install requirements-dev.txt to test the web API")
class PaycheckApiTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.today = TODAY
        app = create_app(os.path.join(self.folder.name, "finance.db"), provider=FakeProvider({}),
                         today=lambda: self.today, static_dir=None, ai_client_factory=FakeAI)
        self.client = TestClient(app)
        sign_in(self.client)
        FakeAI.sent = []

    def tearDown(self):
        self.client.close()
        self.folder.cleanup()

    def test_set_change_and_clear(self):
        c = self.client
        self.assertIsNone(c.get("/api/paycheck").json())
        # No hourly pay yet, so an amount is needed.
        self.assertEqual(c.put("/api/paycheck", json={"pay_on": "2026-12-04", "hours": 38}).status_code, 400)
        c.put("/api/settings", json={"income_hourly": "18.50", "income_hours_per_week": 20, "income_tax_pct": 7})
        estimate = c.put("/api/paycheck", json={"pay_on": "2026-12-04", "hours": 38, "amount": ""}).json()
        self.assertEqual((estimate["cents"], estimate["estimated"], estimate["days_until"]), (65379, True, 5))

        typed = c.put("/api/paycheck", json={"pay_on": "2026-12-04", "hours": 38, "amount": "$612.40"}).json()
        self.assertEqual(typed, {"pay_on": "2026-12-04", "days_until": 5, "cents": 61240, "extra_cents": 0,
                                 "extra_note": "", "total_cents": 61240, "currency": "USD", "estimated": False,
                                 "hours": 38, "per_hour_cents": 1612, "deducted_pct": 12.9})
        self.assertEqual(c.get("/api/paycheck").json(), typed)

        refund = c.put("/api/paycheck", json={"pay_on": "2026-12-04", "hours": 38, "amount": "612.40",
                                              "extra": "$314.08", "extra_note": "Tax refund"}).json()
        self.assertEqual((refund["cents"], refund["extra_cents"], refund["extra_note"], refund["total_cents"],
                          refund["per_hour_cents"]), (61240, 31408, "Tax refund", 92648, 1612))

        for bad in [{"pay_on": "2026-11-01", "amount": "500"}, {"pay_on": "someday", "amount": "500"},
                    {"pay_on": "2026-12-04", "amount": "lots"}, {"pay_on": "2026-12-04", "amount": "-5"},
                    {"pay_on": "2026-12-04", "amount": "500", "extra": "-5"},
                    {"pay_on": "2026-12-04", "amount": "500", "extra": "5", "extra_note": "x" * 61}]:
            self.assertEqual(c.put("/api/paycheck", json=bad).status_code, 400, bad)
        self.assertEqual(c.get("/api/paycheck").json(), refund)  # none of those changed it

        # Social Security and Medicare: whether you're exempt is saved alongside the tax %.
        income = c.get("/api/settings").json()["income"]
        self.assertEqual((income["tax_pct"], income["fica_exempt"]), (7, None))  # never said
        income = c.put("/api/settings", json={"income_tax_pct": 12.35, "income_fica_exempt": True}).json()["income"]
        self.assertEqual((income["tax_pct"], income["fica_exempt"]), (12.35, True))
        self.assertEqual(c.put("/api/settings", json={"income_fica_exempt": False}).json()["income"]["fica_exempt"],
                         False)

        self.today = date(2026, 12, 6)  # pay day has passed: still shown, so it can be recorded
        self.assertEqual(c.get("/api/paycheck").json()["days_until"], -2)
        self.assertEqual(c.delete("/api/paycheck").status_code, 204)
        self.assertIsNone(c.get("/api/paycheck").json())

    def test_questions_know_about_it(self):
        c = self.client
        c.put("/api/settings", json={"ai_url": "http://pc:11434", "income_hourly": "18.50"})
        before = c.get("/api/ai/changed").json()["changed_at"]
        c.put("/api/paycheck", json={"pay_on": "2026-12-04", "hours": 38, "amount": "612.40"})
        self.assertGreater(c.get("/api/ai/changed").json()["changed_at"], before)  # the savings check is out of date

        _, answer = ask_in_chat(c, "When do I get paid?")
        system = FakeAI.sent[-1][0]["content"]
        self.assertIn("The user told the app about their next paycheck. Your next paycheck: $612.40 on Friday, "
                      "Dec 4 (in 5 days), for 38 hours of work.", system)
        self.assertEqual(answer["unverified"], [])  # its numbers came from the app

        c.delete("/api/paycheck")
        ask_in_chat(c, "When do I get paid?")
        self.assertNotIn("next paycheck", FakeAI.sent[-1][0]["content"])

    def test_how_often_youre_paid(self):
        c = self.client
        c.put("/api/settings", json={"ai_url": "http://pc:11434", "income_hourly": "18.50", "income_hours_per_week": 20,
                                     "income_tax_pct": 7})
        income = c.get("/api/settings").json()["income"]
        self.assertEqual((income["pay_schedule"], income["per_paycheck_cents"]), (None, None))
        income = c.put("/api/settings", json={"income_pay_schedule": "Biweekly"}).json()["income"]
        self.assertEqual((income["pay_schedule"], income["per_paycheck_cents"]), ("biweekly", 68820))
        self.assertEqual(c.put("/api/settings", json={"income_pay_schedule": "fortnightly"}).status_code, 400)

        # Goals say what they need from each paycheck.
        goal = c.post("/api/goals", json={"name": "Japan trip", "target": "1500", "saved": "600",
                                          "target_date": "2027-03-01"}).json()
        self.assertEqual((goal["per_paycheck_cents"], goal["paychecks_left"]), (15000, 6))  # $900 / 6 (no payday known)
        c.put("/api/paycheck", json={"pay_on": "2026-12-04", "hours": 38, "amount": "612.40"})  # what FakeAI quotes
        goal = c.get("/api/goals").json()[0]
        self.assertEqual((goal["per_paycheck_cents"], goal["paychecks_left"]), (12857, 7))

        # Questions know it too, and its numbers count as checked.
        _, answer = ask_in_chat(c, "How much can I spend per paycheck?")
        self.assertIn("How the user is paid: You're paid every two weeks, 26 paychecks a year: about $688.20 "
                      "take-home per paycheck", FakeAI.sent[-1][0]["content"])
        self.assertEqual(answer["unverified"], [])

        cleared = c.put("/api/settings", json={"income_pay_schedule": ""}).json()["income"]
        self.assertIsNone(cleared["pay_schedule"])
        self.assertIsNone(c.get("/api/goals").json()[0]["per_paycheck_cents"])


if __name__ == "__main__":
    unittest.main()
