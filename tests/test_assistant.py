"""Chats with the AI: the lookup tools, the conversation loop, the number check, and saved chats."""

import json
import os
import tempfile
import unittest
from datetime import date

from finance_tracker.assistant import NoAnswer, Tools, converse, unverified_numbers
from finance_tracker.models import Frequency, Kind, RecurringRule, Transaction
from finance_tracker.store import Store

try:
    from fastapi.testclient import TestClient

    from finance_tracker.api import create_app
except (ImportError, RuntimeError):  # RuntimeError: fastapi without httpx (requirements-dev.txt)
    TestClient = None

from tests.support import sign_in
from tests.test_prices import FakeProvider

TODAY = date(2026, 11, 22)


def seed(store):
    add = store.add_transaction
    add(Transaction("Groceries", 30000, "Groceries", date(2026, 8, 5)))
    add(Transaction("Lunch", 1250, "Food", date(2026, 8, 20)))
    add(Transaction("Flight home", 48900, "Travel", date(2026, 8, 12)))
    add(Transaction("Groceries", 20000, "Groceries", date(2026, 9, 5)))
    add(Transaction("Boba", 650, "Food", date(2026, 10, 3)))
    add(Transaction("Dinner out", 4200, "Food", date(2026, 11, 8)))
    add(Transaction("Paycheck", 210000, "Salary", date(2026, 11, 1), Kind.INCOME))
    store.add_recurring(RecurringRule("Netflix", 1549, "Subscriptions", Frequency.MONTHLY, date(2026, 12, 15)))
    store.add_recurring(RecurringRule("Gym", 1000, "Health", Frequency.WEEKLY, date(2026, 12, 1)))


class ToolTests(unittest.TestCase):
    def setUp(self):
        self.store = Store(":memory:")
        seed(self.store)
        self.tools = Tools(self.store, TODAY)

    def tearDown(self):
        self.store.close()

    def test_totals(self):
        self.assertEqual(
            self.tools.run("spending_total", {"start": "2026-08-01", "end": "2026-11-22", "category": "food"}),
            {"period": "2026-08-01 to 2026-11-22", "category": "Food", "total": "$61.00", "transactions": 3},
        )
        # Month shorthand covers the whole month.
        self.assertEqual(self.tools.run("spending_total", {"start": "2026-08", "end": "2026-08"})["total"], "$801.50")
        self.assertEqual(self.tools.run("income_total", {"start": "2026-11-01", "end": "2026-11-30"})["total"],
                         "$2,100.00")

    def test_bad_arguments_come_back_as_errors(self):
        unknown = self.tools.run("spending_total", {"start": "2026-01-01", "end": "2026-12-31", "category": "Pets"})
        self.assertIn("no category called 'Pets'", unknown["error"])
        self.assertIn("Groceries", unknown["error"])  # lists the real ones so the model can retry
        self.assertIn("isn't a date", self.tools.run("spending_total", {"start": "August", "end": "2026-11-22"})["error"])
        self.assertIn("after the end", self.tools.run("spending_total", {"start": "2026-11-01", "end": "2026-10-01"})["error"])
        self.assertIn("no tool named", self.tools.run("delete_everything", {})["error"])
        self.assertIn("bad arguments", self.tools.run("spending_total", {"start": "2026-11-01"})["error"])

    def test_breakdown_and_comparison(self):
        by_cat = self.tools.run("spending_by_category", {"start": "2026-08-01", "end": "2026-08-31"})
        self.assertEqual(by_cat["categories"][0], {"category": "Travel", "total": "$489.00", "share": "61.0%"})
        compare = self.tools.run("compare_spending", {
            "first_start": "2026-08-01", "first_end": "2026-08-31",
            "second_start": "2026-09-01", "second_end": "2026-09-30", "category": "Groceries"})
        self.assertEqual(compare["difference"], "$100.00 less in September 2026 than in August 2026")
        self.assertEqual(compare["percent_change"], "-33.3%")
        partial = self.tools.run("compare_spending", {
            "first_start": "2026-08-01", "first_end": "2026-08-15", "second_start": "2026-09-01", "second_end": "2026-09-30"})
        self.assertEqual(partial["difference"],
                         "$589.00 less in September 2026 than in 2026-08-01 to 2026-08-15")

    def test_monthly_spending(self):
        result = self.tools.run("monthly_spending", {"start_month": "2026-08", "end_month": "2026-11"})
        self.assertEqual([m["total"] for m in result["months"]], ["$801.50", "$200.00", "$6.50", "$42.00"])
        # November is in progress: left out of the average, highest and lowest.
        self.assertEqual(result["monthly_average"], "$336.00")  # (801.50 + 200 + 6.50) / 3
        self.assertEqual(result["months_averaged"], 3)
        self.assertEqual(result["highest_month"], {"month": "2026-08", "total": "$801.50"})
        self.assertEqual(result["lowest_month"], {"month": "2026-10", "total": "$6.50"})
        self.assertIn("still in progress", result["note"])

    def test_find_transactions(self):
        # No kind given: expenses only, so the $2,100 paycheck isn't a "purchase".
        largest = self.tools.run("find_transactions", {"order": "largest", "limit": 2})
        self.assertEqual([t["description"] for t in largest["transactions"]], ["Flight home", "Groceries"])
        anything = self.tools.run("find_transactions", {"order": "largest", "limit": 1, "kind": "any"})
        self.assertEqual(anything["transactions"][0]["description"], "Paycheck")
        search = self.tools.run("find_transactions", {"text": "boba"})
        self.assertEqual(search["count"], 1)
        # SQL wildcards in the search text are treated literally.
        self.assertEqual(self.tools.run("find_transactions", {"text": "%"})["count"], 0)

    def test_covered_categories(self):
        self.store.set_setting("covered_categories", '["Groceries", "Travel", "Deleted category"]')
        self.store.set_setting("covered_note", "Family pays for these")
        tools = Tools(self.store, TODAY)
        self.assertEqual(tools.covered, ["Groceries", "Travel"])  # missing names dropped
        aug = tools.run("spending_total", {"start": "2026-08-01", "end": "2026-08-31"})
        self.assertEqual((aug["total"], aug["covered_by_others"], aug["spending_you_control"]),
                         ("$801.50", "$789.00", "$12.50"))
        by_cat = tools.run("spending_by_category", {"start": "2026-08-01", "end": "2026-08-31"})
        self.assertTrue(by_cat["categories"][0]["covered_by_someone_else"])  # Travel
        self.assertEqual(by_cat["spending_you_control"], "$12.50")
        monthly = tools.run("monthly_spending", {"start_month": "2026-08", "end_month": "2026-10"})
        self.assertEqual([m["spending_you_control"] for m in monthly["months"]], ["$12.50", "$0.00", "$6.50"])
        self.assertEqual(monthly["monthly_average_you_control"], "$6.33")
        compare = tools.run("compare_spending", {"first_start": "2026-08-01", "first_end": "2026-08-31",
                                                 "second_start": "2026-10-01", "second_end": "2026-10-31"})
        self.assertEqual(compare["spending_you_control_difference"], "$6.00 less in October 2026 than in August 2026")
        self.assertEqual(tools.run("spending_total", {"start": "2026-08-01", "end": "2026-08-31",
                                                      "category": "Travel"})["covered_by_someone_else"],
                         "Family pays for these")
        from finance_tracker.assistant import system_prompt
        self.assertIn("paid for by someone else (Family pays for these): Groceries, Travel",
                      system_prompt(self.store, TODAY))

    def test_recurring_monthly_equivalents(self):
        result = self.tools.run("recurring_charges", {})
        gym = next(r for r in result["recurring"] if r["description"] == "Gym")
        self.assertEqual(gym["monthly_equivalent"], "$43.33")  # $10 x 52 / 12
        self.assertEqual(result["recurring_expenses_per_month"], "$58.82")


class FakeModel:
    """Plays back scripted replies, a step at a time, and records what it was sent.
    A reply is a list of pieces (as the model streams them), or one whole message."""

    def __init__(self, replies):
        self.replies = list(replies)
        self.sent = []

    def __call__(self, messages, tools):
        self.sent.append(list(messages))
        reply = self.replies.pop(0)
        return reply if isinstance(reply, list) else [reply]


def tool_call(name, **arguments):
    return {"content": "", "tool_calls": [{"function": {"name": name, "arguments": arguments}}]}


def ask(*args, **kwargs):
    """Run a question to the end: (the final result, every event on the way)."""
    events = list(converse(*args, **kwargs))
    return events[-1], events[:-1]


class ConversationTests(unittest.TestCase):
    def setUp(self):
        self.store = Store(":memory:")
        seed(self.store)

    def tearDown(self):
        self.store.close()

    def test_tool_then_answer(self):
        model = FakeModel([
            tool_call("spending_total", start="2026-08-01", end="2026-11-22", category="Food"),
            [{"content": "You've spent "}, {"content": "$61.00 on food since August."}],
        ])
        result, events = ask(self.store, TODAY, "How much on food since August?", model)
        self.assertEqual(result["answer"], "You've spent $61.00 on food since August.")
        self.assertEqual(result["unverified"], [])
        self.assertEqual(result["steps"][0]["result"]["total"], "$61.00")
        # The lookup is reported as it happens, then the answer arrives in pieces.
        self.assertEqual([next(iter(e)) for e in events], ["step", "delta", "delta"])
        self.assertEqual(events[0]["step"]["tool"], "spending_total")
        # The second request carried the tool result back to the model.
        tool_message = model.sent[1][-1]
        self.assertEqual((tool_message["role"], tool_message["tool_name"]), ("tool", "spending_total"))
        self.assertIn("Today is 2026-11-22", model.sent[0][0]["content"])

    def test_text_before_a_lookup_is_not_the_answer(self):
        model = FakeModel([
            [{"content": "Let me check."}, {"tool_calls": tool_call("list_categories")["tool_calls"]}],
            {"content": "You have Food and Groceries."},
        ])
        result, events = ask(self.store, TODAY, "Categories?", model)
        self.assertEqual(result["answer"], "You have Food and Groceries.")
        self.assertEqual([next(iter(e)) for e in events], ["delta", "restart", "step", "delta"])

    def test_invented_numbers_are_flagged(self):
        model = FakeModel([
            tool_call("spending_total", start="2026-08-01", end="2026-11-22", category="Food"),
            {"content": "You spent $61.00 on food, about $20.33 a month (33% of your budget)."},
        ])
        result, _ = ask(self.store, TODAY, "Food since August?", model)
        self.assertEqual(result["unverified"], ["$20.33", "33%"])

    def test_no_answer_and_round_limit(self):
        endless = FakeModel([tool_call("list_categories")] * 10)
        with self.assertRaises(NoAnswer):
            ask(self.store, TODAY, "?", endless)
        with self.assertRaises(NoAnswer):
            ask(self.store, TODAY, "?", FakeModel([{"content": "  "}]))

    def test_history_keeps_the_end_of_the_conversation(self):
        model = FakeModel([{"content": "Sure."}])
        history = [
            {"role": "user", "content": "first question " + "x" * 3000},
            {"role": "assistant", "content": "first answer " + "y" * 3000},
            {"role": "user", "content": "second question " + "x" * 3000},
            {"role": "system", "content": "ignored"},
            {"role": "assistant", "content": "second answer " + "y" * 3000},
            {"role": "user", "content": "And groceries?"},
            {"role": "assistant", "content": "Groceries were $200.00."},
        ]
        ask(self.store, TODAY, "Thanks", model, history=history)
        sent = model.sent[0]
        self.assertEqual([m["role"] for m in sent], ["system", "user", "assistant", "user", "assistant", "user"])
        self.assertTrue(sent[1]["content"].startswith("second question"))  # the oldest turns didn't fit
        self.assertEqual(len(sent[1]["content"]), 2500)                     # and long ones are cut short

    def test_facts_come_before_lookups(self):
        # Told to always use a tool, models ignore the facts a chat comes with.
        model = FakeModel([{"content": "Fine."}, {"content": "Fine."}])
        ask(self.store, TODAY, "Why?", model, analysis="Up a lot.", context="- Food: $108.46 more")
        self.assertIn("Look for the answer in the facts below first", model.sent[0][0]["content"])
        self.assertNotIn("Always call a tool", model.sent[0][0]["content"])
        ask(self.store, TODAY, "Why?", model)
        self.assertIn("Always call a tool to get numbers", model.sent[1][0]["content"])

    def test_a_big_lookup_pushes_out_the_oldest_messages(self):
        history = [{"role": "user" if i % 2 == 0 else "assistant", "content": f"Message {i}. " + "word " * 180}
                   for i in range(6)]
        model = FakeModel([tool_call("investments"), {"content": "Fine."}])
        ask(self.store, TODAY, "And now?", model, history=history, sheets={"investments": lambda: "fact " * 1300})
        first, second = model.sent
        self.assertTrue(any("Message 0." in m["content"] for m in first))
        kept = [m["content"][:10] for m in second if m["content"].startswith("Message")]
        self.assertLess(len(kept), 6)
        self.assertEqual(kept, [f"Message {i}." for i in range(6 - len(kept), 6)])  # the newest are kept
        self.assertEqual(len(kept) % 2, 0)  # and start on a question
        self.assertLessEqual(sum(len(m["content"]) for m in second), 13000)
        self.assertEqual([m["role"] for m in second[-3:]], ["user", "assistant", "tool"])

    def test_fact_sheet_lookups(self):
        written = []

        def investments():
            written.append(1)
            return "- Fund: worth $1,823.60, 100% of your investments"

        model = FakeModel([tool_call("investments"), {"content": "Your fund is worth $1,823.60, and $5 is not in there."}])
        result, _ = ask(self.store, TODAY, "How are my investments?", model, sheets={"investments": investments})
        self.assertEqual(result["steps"][0]["result"], {"facts": "- Fund: worth $1,823.60, 100% of your investments"})
        self.assertEqual((result["unverified"], len(written)), (["$5"], 1))
        missing = Tools(self.store, TODAY).run("savings_and_goals", {})
        self.assertIn("isn't available", missing["error"])

    def test_number_check_allows_rounding(self):
        steps = [{"result": {"total": "$1,084.27", "share": "15.9%", "change": "-33.3%"}}]
        self.assertEqual(unverified_numbers("About $1,084 (16%), down 33.3%.", steps), [])
        self.assertEqual(unverified_numbers("That's $1,100.", steps), ["$1,100"])

    def test_a_chat_about_an_analysis(self):
        # Its fact sheet and what the AI wrote are context; the facts' numbers count as checked,
        # and so do the user's own numbers and what earlier lookups in the chat returned.
        model = FakeModel([{"content": "Boba was $87.81 of it, Food is up 83.9%, and $150 a month "
                                       "is more than the $61.00 you spent. Maybe $20 less?"}])
        history = [
            {"role": "user", "content": "Food since August?"},
            {"role": "assistant", "content": "You spent $61.00.", "steps": [{"result": {"total": "$61.00"}}]},
        ]
        result, _ = ask(self.store, TODAY, "What if I budget $150 a month?", model, history=history,
                        analysis="Food is up a lot, mostly boba.",
                        context="- Boba (Food): 3 purchases, $87.81\n- Food: $108.46 more (+83.9%)")
        self.assertEqual(result["unverified"], ["$20"])
        sent = model.sent[0]
        self.assertEqual([m["role"] for m in sent], ["system", "system", "user", "assistant", "user"])
        self.assertIn("Food is up a lot, mostly boba.", sent[1]["content"])
        self.assertIn("Boba (Food): 3 purchases", sent[1]["content"])


class FakeAI:
    sent = []
    replies = None  # scripted replies; by default: list the categories, then answer

    def __init__(self, url):
        pass

    def models(self):
        return ["qwen3.5:latest"]

    def review(self, model, facts, focus=False):
        from finance_tracker.analyst import Review
        return Review("A steady month.", ["Groceries were the biggest cost."], ["Plan meals."])

    def chat_stream(self, model, messages, tools):
        FakeAI.sent.append(list(messages))
        if FakeAI.replies is not None:
            reply = FakeAI.replies.pop(0)
            if isinstance(reply, Exception):
                raise reply
            yield from reply
        elif messages[-1]["role"] == "user":
            yield tool_call("list_categories")
        else:
            yield {"content": "You have categories "}
            yield {"content": "for food and groceries."}


def events(response):
    return [json.loads(line) for line in response.text.splitlines() if line.strip()]


@unittest.skipIf(TestClient is None, "install requirements-dev.txt to test the web API")
class ChatApiTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        app = create_app(os.path.join(self.folder.name, "f.db"), provider=FakeProvider({}),
                         today=lambda: TODAY, static_dir=None, ai_client_factory=FakeAI)
        self.client = TestClient(app)
        self.client.__enter__()
        sign_in(self.client)
        FakeAI.sent, FakeAI.replies = [], None

    def tearDown(self):
        self.client.__exit__(None, None, None)
        self.folder.cleanup()

    def test_a_chat(self):
        client = self.client
        chat = client.post("/api/chats", json={}).json()
        self.assertEqual((chat["title"], chat["kind"], chat["messages"]), ("New chat", "ask", []))
        self.assertEqual(client.get("/api/chats").json(), [])  # empty chats aren't listed
        ask_url = f"/api/chats/{chat['id']}/messages"
        self.assertEqual(client.post(ask_url, json={"content": "hi"}).status_code, 400)  # AI not set up
        client.put("/api/settings", json={"ai_url": "http://pc:11434"})
        self.assertEqual(client.post(ask_url, json={"content": ""}).status_code, 422)

        reply = client.post(ask_url, json={"content": "What categories do I have?"})
        self.assertEqual(reply.status_code, 200)
        self.assertEqual(reply.headers["content-type"], "application/x-ndjson")
        got = events(reply)
        self.assertEqual(got[0]["step"]["tool"], "list_categories")
        self.assertEqual("".join(e["delta"] for e in got if "delta" in e),
                         "You have categories for food and groceries.")
        done = got[-1]
        self.assertTrue(done["done"])
        self.assertEqual(done["chat"]["title"], "What categories do I have?")  # the first question names it
        question, answer = done["messages"]
        self.assertEqual((question["role"], answer["role"]), ("user", "assistant"))
        self.assertEqual(answer["content"], "You have categories for food and groceries.")
        self.assertEqual((answer["model"], answer["steps"][0]["tool"]), ("qwen3.5:latest", "list_categories"))

        # Saved: it's listed, reopens with both messages, and the next question sees them.
        listed = client.get("/api/chats").json()
        self.assertEqual([(c["id"], c["messages"]) for c in listed], [(chat["id"], 2)])
        self.assertEqual(len(client.get(f"/api/chats/{chat['id']}").json()["messages"]), 2)
        FakeAI.sent = []
        client.post(ask_url, json={"content": "And which is biggest?"})
        roles = [m["role"] for m in FakeAI.sent[0]]
        self.assertEqual(roles, ["system", "user", "assistant", "user"])
        self.assertEqual(client.get(f"/api/chats/{chat['id']}").json()["title"], "What categories do I have?")

        # Deleted: gone, with its messages.
        self.assertEqual(client.delete(f"/api/chats/{chat['id']}").status_code, 204)
        self.assertEqual(client.get(f"/api/chats/{chat['id']}").status_code, 404)
        self.assertEqual(client.post(ask_url, json={"content": "hi"}).status_code, 404)
        self.assertEqual(client.get("/api/chats").json(), [])

    def test_chats_can_look_up_investments_and_goals(self):
        client = self.client
        client.put("/api/settings", json={"ai_url": "http://pc:11434", "income_hourly": "18.50",
                                          "income_hours_per_week": 20})
        client.post("/api/goals", json={"name": "Japan trip", "target": "1500", "saved": "600"})
        FakeAI.replies = [[tool_call("savings_and_goals")], [tool_call("investments")], [{"content": "Going well."}]]
        chat = client.post("/api/chats", json={}).json()
        done = events(client.post(f"/api/chats/{chat['id']}/messages", json={"content": "How am I doing?"}))[-1]
        savings, investments = done["messages"][1]["steps"]
        self.assertIn("Japan trip", savings["result"]["facts"])
        self.assertIn("$18.50 an hour", savings["result"]["facts"])
        self.assertIn("facts", investments["result"])

    def test_a_failed_answer_saves_nothing(self):
        from finance_tracker.analyst import AIUnavailable
        client = self.client
        client.put("/api/settings", json={"ai_url": "http://pc:11434"})
        chat = client.post("/api/chats", json={}).json()
        ask_url = f"/api/chats/{chat['id']}/messages"
        FakeAI.replies = [AIUnavailable("gone")]
        got = events(client.post(ask_url, json={"content": "hi"}))
        self.assertEqual(got, [{"error": "Your PC is offline, or Ollama isn't running on it."}])
        FakeAI.replies = [[{"content": " "}]]
        self.assertIn("couldn't work that out", events(client.post(ask_url, json={"content": "hi"}))[-1]["error"])
        self.assertEqual(client.get(f"/api/chats/{chat['id']}").json()["messages"], [])

    def test_a_chat_about_a_review(self):
        client = self.client
        client.put("/api/settings", json={"ai_url": "http://pc:11434"})
        review = client.post("/api/ai/reviews/2026-11").json()
        about = {"kind": "review", "key": f"review:2026-11:{review['created_at']}", "title": "November 2026 review",
                 "analysis": "A steady month.\n- Groceries were the biggest cost.", "facts": review["facts"],
                 "model": review["model"]}
        self.assertEqual(client.get("/api/chats/about", params={"key": about["key"]}).json(), {"chat": None})
        chat = client.post("/api/chats", json={"about": about}).json()
        self.assertEqual((chat["title"], chat["kind"], chat["analysis"]),
                         ("November 2026 review", "review", about["analysis"]))
        self.assertEqual(client.post("/api/chats", json={"about": about}).json()["id"], chat["id"])  # one per review

        client.post(f"/api/chats/{chat['id']}/messages", json={"content": "Why?"})
        context = FakeAI.sent[0][1]["content"]
        self.assertIn("Groceries were the biggest cost.", context)  # what the AI wrote...
        self.assertIn(review["facts"], context)                     # ...and the facts it saw
        found = client.get("/api/chats/about", params={"key": about["key"]}).json()["chat"]
        self.assertEqual((found["id"], found["title"], len(found["messages"])), (chat["id"], "November 2026 review", 2))
        self.assertEqual(client.post("/api/chats", json={"about": {**about, "kind": "nope"}}).status_code, 422)


if __name__ == "__main__":
    unittest.main()
