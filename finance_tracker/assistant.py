"""Chats about your money, answered by the model on your PC.

The model never sees your raw database and never does arithmetic. Instead it
gets a small set of read-only *tools* -- "total spending between two dates",
"compare two periods", "find transactions"... -- and works like this:

    question -> model picks a tool + arguments -> Python runs the query
             -> model reads the exact result -> (maybe another tool) -> answer

Every number in a tool result is computed here. As a final safety net,
``unverified_numbers`` checks that every dollar amount and percentage in the
answer actually appeared in a tool result; anything else is flagged in the UI.

The model remembers nothing between requests, so ``converse`` sends it the chat
so far with each question and, for a chat about something it wrote earlier (a
review), that text and the facts behind it.
"""

from __future__ import annotations

import calendar
import json
import re
from datetime import date
from decimal import Decimal
from typing import Any, Callable, Dict, Iterable, Iterator, List, Optional, Sequence, Set, Tuple

from .models import HOME_CURRENCY, Frequency, Kind, format_amount, format_money, month_of, shift_month, to_home_cents
from .paycheck import describe_pay_schedule, describe_paycheck, next_paycheck
from .store import Store

MAX_TOOL_ROUNDS = 6
MAX_HISTORY_CHARS = 6000  # of the conversation so far, sent along with each question
MAX_MESSAGE_CHARS = 2500  # of any one earlier message (the model's memory is limited)
# Of everything sent, not counting the tools' descriptions. Past this the oldest
# messages are dropped, leaving room in the model's memory (analyst.CONTEXT_TOKENS)
# for the answer: when it overflows, Ollama cuts the start off without saying so.
MAX_PROMPT_CHARS = 13000
MAX_MONTHS = 36

SYSTEM_PROMPT = """\
You answer questions about the user's personal finances, using ONLY {source}. Today is {today} ({weekday}). The current month \
is {month}. Their records start on {first}.

Rules:
- {numbers} Never guess, and never do arithmetic \
yourself: for differences or comparisons use compare_spending, for averages use \
monthly_spending, for monthly costs of subscriptions use recurring_charges.
- Quote dollar amounts and percentages exactly as they are given to you.
- Turn relative dates into exact ones: "since August" means {year}-08-01 to \
{today}; "last month" means all of {last_month}; "this year" means {year}-01-01 \
to {today}.
- This is a conversation. In a follow-up, "that", "then" and "the month before" \
are relative to what was just discussed: if the last answer was about \
{last_month}, "the month before" is {month_before}.
- Category names come from list_categories; match the user's words to them.
- The user can't see or use the tools, so never mention them or suggest one: \
look it up yourself.
- If the data can't answer the question, say so plainly.{covered}{paycheck}
- Be brief: one to four sentences, or a short list.
- Do not recommend specific investments, securities, or financial products.
"""

# Where answers come from: the lookup tools, or for a chat about something the
# AI wrote, the facts behind that first (told to always use a tool, models
# ignore the facts they were given).
FROM_TOOLS = {
    "source": "the tools provided to look up their data",
    "numbers": "Always call a tool to get numbers.",
}
FROM_FACTS = {
    "source": "the facts below and the tools provided to look up more of their data",
    "numbers": "Look for the answer in the facts below first: they are exact. Call a tool only for "
               "something they don't cover.",
}


def _date_param(description: str) -> Dict[str, str]:
    return {"type": "string", "description": description + " (YYYY-MM-DD)"}


_CATEGORY = {"type": "string", "description": "Optional category name from list_categories"}

TOOLS: List[Dict[str, Any]] = [
    {"type": "function", "function": {
        "name": "list_categories",
        "description": "The user's spending and income category names.",
        "parameters": {"type": "object", "properties": {}},
    }},
    {"type": "function", "function": {
        "name": "spending_total",
        "description": "Total spending between two dates (inclusive), optionally for one category.",
        "parameters": {"type": "object", "properties": {
            "start": _date_param("First day"), "end": _date_param("Last day"), "category": _CATEGORY,
        }, "required": ["start", "end"]},
    }},
    {"type": "function", "function": {
        "name": "income_total",
        "description": "Total income between two dates (inclusive), optionally for one category.",
        "parameters": {"type": "object", "properties": {
            "start": _date_param("First day"), "end": _date_param("Last day"), "category": _CATEGORY,
        }, "required": ["start", "end"]},
    }},
    {"type": "function", "function": {
        "name": "spending_by_category",
        "description": "Spending per category between two dates, largest first, with each one's share.",
        "parameters": {"type": "object", "properties": {
            "start": _date_param("First day"), "end": _date_param("Last day"),
        }, "required": ["start", "end"]},
    }},
    {"type": "function", "function": {
        "name": "compare_spending",
        "description": "Compare spending in two periods: both totals, the difference, and the percent change "
                       "from the first period to the second.",
        "parameters": {"type": "object", "properties": {
            "first_start": _date_param("First period start"), "first_end": _date_param("First period end"),
            "second_start": _date_param("Second period start"), "second_end": _date_param("Second period end"),
            "category": _CATEGORY,
        }, "required": ["first_start", "first_end", "second_start", "second_end"]},
    }},
    {"type": "function", "function": {
        "name": "monthly_spending",
        "description": "Spending for each month in a range, plus the monthly average, highest and lowest month.",
        "parameters": {"type": "object", "properties": {
            "start_month": {"type": "string", "description": "YYYY-MM"},
            "end_month": {"type": "string", "description": "YYYY-MM"},
            "category": _CATEGORY,
        }, "required": ["start_month", "end_month"]},
    }},
    {"type": "function", "function": {
        "name": "find_transactions",
        "description": "Look up individual transactions, filtered by words in the description, category, "
                       "type, and dates. Use order='largest' for biggest purchases. Returns expenses "
                       "unless kind is 'income' or 'any'.",
        "parameters": {"type": "object", "properties": {
            "text": {"type": "string", "description": "Words to search for in the description"},
            "category": _CATEGORY,
            "kind": {"type": "string", "enum": ["expense", "income", "any"]},
            "start": _date_param("Optional first day"), "end": _date_param("Optional last day"),
            "order": {"type": "string", "enum": ["newest", "largest"]},
            "limit": {"type": "integer", "description": "How many to return (max 20)"},
        }},
    }},
    {"type": "function", "function": {
        "name": "recurring_charges",
        "description": "Active recurring transactions (subscriptions, rent, paychecks) with their monthly "
                       "equivalent cost and the total per month.",
        "parameters": {"type": "object", "properties": {}},
    }},
    {"type": "function", "function": {
        "name": "net_worth_history",
        "description": "Recorded net worth: the latest value and the change since a starting date.",
        "parameters": {"type": "object", "properties": {"since": _date_param("Optional starting date")}},
    }},
    {"type": "function", "function": {
        "name": "investments",
        "description": "The user's investments (stocks, crypto, gold): what each is worth, its share, gains and recent "
                       "changes, plus the market's moves and headlines.",
        "parameters": {"type": "object", "properties": {}},
    }},
    {"type": "function", "function": {
        "name": "savings_and_goals",
        "description": "The user's pay, what they typically earn, spend and can save per month, and their savings "
                       "goals: progress, what each needs per month, and whether it's on track.",
        "parameters": {"type": "object", "properties": {}},
    }},
]

# Lookups that return a whole fact sheet (see analyst.py), written when asked for.
Sheets = Dict[str, Callable[[], str]]


class ToolError(ValueError):
    """Bad arguments from the model; sent back to it so it can try again."""


# ---------------------------------------------------------------- tools


class Tools:
    def __init__(self, store: Store, today: date, sheets: Optional[Sheets] = None) -> None:
        self.store = store
        self.today = today
        self.sheets = sheets or {}
        self.covered, self.covered_note = store.covered_categories()

    def _covered_cents(self, first: date, last: date) -> int:
        return sum(self.store.total_between(Kind.EXPENSE, first, last, category=c)[0] for c in self.covered)

    def _add_controlled(self, result: Dict[str, Any], total: int, first: date, last: date,
                        prefix: str = "") -> None:
        """Add 'covered by others' / 'spending you control' to an all-categories result."""
        if self.covered:
            covered = self._covered_cents(first, last)
            result[prefix + "covered_by_others"] = format_money(covered)
            result[prefix + "spending_you_control"] = format_money(total - covered)

    def run(self, name: str, arguments: Dict[str, Any]) -> Dict[str, Any]:
        handler = getattr(self, f"tool_{name}", None)
        if handler is None:
            return {"error": f"there is no tool named {name}"}
        try:
            return handler(**{k: v for k, v in (arguments or {}).items() if v not in (None, "")})
        except TypeError as exc:
            return {"error": f"bad arguments for {name}: {exc}"}
        except ToolError as exc:
            return {"error": str(exc)}

    # -- helpers

    def _day(self, value: str, *, end: bool = False) -> date:
        text = str(value).strip()
        try:
            if re.fullmatch(r"\d{4}-\d{2}", text):  # a whole month
                year, month = map(int, text.split("-"))
                return date(year, month, calendar.monthrange(year, month)[1] if end else 1)
            return date.fromisoformat(text)
        except ValueError:
            raise ToolError(f"'{value}' isn't a date; use YYYY-MM-DD") from None

    def _period(self, start: str, end: str) -> Tuple[date, date]:
        first, last = self._day(start), self._day(end, end=True)
        if first > last:
            raise ToolError("the start date is after the end date")
        return first, last

    def _category(self, name: Optional[str]) -> Optional[str]:
        if not name:
            return None
        found = self.store.find_category(name)
        if not found:
            names = ", ".join(self.store.categories(Kind.EXPENSE) + self.store.categories(Kind.INCOME))
            raise ToolError(f"there's no category called '{name}'. The categories are: {names}")
        return found

    @staticmethod
    def _label(first: date, last: date) -> str:
        return f"{first.isoformat()} to {last.isoformat()}"

    @classmethod
    def _name(cls, first: date, last: date) -> str:
        """'September 2026' for a whole month, else the dates."""
        if first.day == 1 and last == date(first.year, first.month, calendar.monthrange(first.year, first.month)[1]):
            return f"{first:%B} {first.year}"
        return cls._label(first, last)

    @staticmethod
    def _difference(diff: int, second: str, first: str) -> str:
        """Which period spent more, by name: models mix up 'first' and 'second'."""
        if diff == 0:
            return "the same"
        return f"{format_money(abs(diff))} {'more' if diff > 0 else 'less'} in {second} than in {first}"

    # -- the tools

    def tool_list_categories(self) -> Dict[str, Any]:
        result: Dict[str, Any] = {"expense_categories": self.store.categories(Kind.EXPENSE),
                                  "income_categories": self.store.categories(Kind.INCOME)}
        if self.covered:
            result["covered_by_someone_else"] = {"categories": self.covered, "note": self.covered_note}
        return result

    def _total(self, kind: Kind, start: str, end: str, category: Optional[str]) -> Dict[str, Any]:
        first, last = self._period(start, end)
        name = self._category(category)
        cents, count = self.store.total_between(kind, first, last, category=name)
        result: Dict[str, Any] = {"period": self._label(first, last), "category": name or "all categories",
                                  "total": format_money(cents), "transactions": count}
        if kind is Kind.EXPENSE:
            if name is None:
                self._add_controlled(result, cents, first, last)
            elif name in self.covered:
                result["covered_by_someone_else"] = self.covered_note
        return result

    def tool_spending_total(self, start: str, end: str, category: Optional[str] = None) -> Dict[str, Any]:
        return self._total(Kind.EXPENSE, start, end, category)

    def tool_income_total(self, start: str, end: str, category: Optional[str] = None) -> Dict[str, Any]:
        return self._total(Kind.INCOME, start, end, category)

    def tool_spending_by_category(self, start: str, end: str) -> Dict[str, Any]:
        first, last = self._period(start, end)
        rows = self.store.category_totals_between(Kind.EXPENSE, first, last)
        total = sum(c for _, c in rows)
        result: Dict[str, Any] = {
            "period": self._label(first, last),
            "total": format_money(total),
            "categories": [
                {"category": name, "total": format_money(cents), "share": f"{cents / total * 100:.1f}%",
                 **({"covered_by_someone_else": True} if name in self.covered else {})}
                for name, cents in rows
            ],
        }
        self._add_controlled(result, total, first, last)
        return result

    def tool_compare_spending(
        self, first_start: str, first_end: str, second_start: str, second_end: str,
        category: Optional[str] = None,
    ) -> Dict[str, Any]:
        name = self._category(category)
        a_first, a_last = self._period(first_start, first_end)
        b_first, b_last = self._period(second_start, second_end)
        a, _ = self.store.total_between(Kind.EXPENSE, a_first, a_last, category=name)
        b, _ = self.store.total_between(Kind.EXPENSE, b_first, b_last, category=name)
        diff = b - a
        a_name, b_name = self._name(a_first, a_last), self._name(b_first, b_last)
        result: Dict[str, Any] = {
            "category": name or "all categories",
            "first_period": {"period": self._label(a_first, a_last), "total": format_money(a)},
            "second_period": {"period": self._label(b_first, b_last), "total": format_money(b)},
            "difference": self._difference(diff, b_name, a_name),
        }
        if a:
            result["percent_change"] = f"{diff / a * 100:+.1f}%"
        if name is None and self.covered:
            ca = a - self._covered_cents(a_first, a_last)
            cb = b - self._covered_cents(b_first, b_last)
            result["first_period"]["spending_you_control"] = format_money(ca)
            result["second_period"]["spending_you_control"] = format_money(cb)
            d = cb - ca
            result["spending_you_control_difference"] = self._difference(d, b_name, a_name)
            if ca:
                result["spending_you_control_percent_change"] = f"{d / ca * 100:+.1f}%"
        elif name in self.covered:
            result["covered_by_someone_else"] = self.covered_note
        return result

    def tool_monthly_spending(
        self, start_month: str, end_month: str, category: Optional[str] = None
    ) -> Dict[str, Any]:
        first = self._day(start_month)
        last = self._day(end_month, end=True)
        if first > last:
            raise ToolError("the start month is after the end month")
        name = self._category(category)
        months: List[str] = []
        month = month_of(first)
        while month <= month_of(last) and len(months) < MAX_MONTHS:
            months.append(month)
            month = shift_month(month, 1)
        values, controlled = [], []
        for m in months:
            y, mo = map(int, m.split("-"))
            m_first, m_last = date(y, mo, 1), date(y, mo, calendar.monthrange(y, mo)[1])
            cents, _ = self.store.total_between(Kind.EXPENSE, m_first, m_last, category=name)
            values.append(cents)
            controlled.append(cents - self._covered_cents(m_first, m_last))
        show_controlled = name is None and bool(self.covered)
        result: Dict[str, Any] = {
            "category": name or "all categories",
            "months": [
                {"month": m, "total": format_money(v),
                 **({"spending_you_control": format_money(c)} if show_controlled else {})}
                for m, v, c in zip(months, values, controlled)
            ],
        }
        if name in self.covered:
            result["covered_by_someone_else"] = self.covered_note
        # The current month isn't over, so it would drag the average down and
        # always look like the "lowest" month. Leave it out of those stats.
        current = month_of(self.today)
        done = [(m, v) for m, v in zip(months, values) if m < current]
        if current in months:
            result["note"] = (f"{current} is still in progress, so it is left out of the average, "
                              "highest and lowest")
        if done:
            average = Decimal(sum(v for _, v in done)) / len(done)
            hi = max(done, key=lambda mv: mv[1])
            lo = min(done, key=lambda mv: mv[1])
            result["monthly_average"] = format_money(int(average.to_integral_value()))
            result["months_averaged"] = len(done)
            result["highest_month"] = {"month": hi[0], "total": format_money(hi[1])}
            result["lowest_month"] = {"month": lo[0], "total": format_money(lo[1])}
            if show_controlled:
                done_controlled = [c for m, c in zip(months, controlled) if m < current]
                avg_c = Decimal(sum(done_controlled)) / len(done_controlled)
                result["monthly_average_you_control"] = format_money(int(avg_c.to_integral_value()))
        return result

    def tool_find_transactions(
        self, text: Optional[str] = None, category: Optional[str] = None, kind: str = "expense",
        start: Optional[str] = None, end: Optional[str] = None, order: str = "newest", limit: int = 10,
    ) -> Dict[str, Any]:
        # Defaults to expenses: "my biggest purchases" shouldn't come back as paychecks.
        if kind not in ("expense", "income", "any"):
            raise ToolError("kind must be 'expense', 'income', or 'any'")
        rows = self.store.search_transactions(
            text=text, category=self._category(category), kind=None if kind == "any" else Kind(kind),
            start=self._day(start) if start else None, end=self._day(end, end=True) if end else None,
            order="largest" if order == "largest" else "newest", limit=max(1, min(int(limit), 20)),
        )
        return {"count": len(rows), "transactions": [
            {"date": t.occurred_on.isoformat(), "description": t.description, "category": t.category,
             "amount": format_money(t.amount_cents), "type": t.kind.value,
             **({"paid": format_amount(t.paid_cents, t.currency)} if t.currency != HOME_CURRENCY else {})}
            for t in rows
        ]}

    def tool_recurring_charges(self) -> Dict[str, Any]:
        per_year = {Frequency.WEEKLY: 52, Frequency.BIWEEKLY: 26, Frequency.MONTHLY: 12, Frequency.YEARLY: 1}
        rules = [r for r in self.store.recurring_rules() if r.active]
        items, monthly_expense = [], 0
        for r in rules:
            # In US dollars, so rules in different currencies add up.
            rate = self.store.fx_rate(r.currency, self.today)
            usd = to_home_cents(r.amount_cents, rate) if rate else r.amount_cents
            monthly = round(usd * per_year[r.frequency] / 12)
            if r.kind is Kind.EXPENSE:
                monthly_expense += monthly
            items.append({"description": r.description, "category": r.category, "type": r.kind.value,
                          "amount": format_amount(r.amount_cents, r.currency), "frequency": r.frequency.value,
                          "monthly_equivalent": format_money(monthly), "next_date": r.next_due.isoformat(),
                          **({"covered_by_someone_else": True} if r.category in self.covered else {})})
        return {"recurring": items, "recurring_expenses_per_month": format_money(monthly_expense)}

    def tool_net_worth_history(self, since: Optional[str] = None) -> Dict[str, Any]:
        points = self.store.net_worth_history()
        if not points:
            return {"error": "no net worth has been recorded yet (add holdings and open the Holdings page)"}
        latest_day, latest = points[-1]
        result: Dict[str, Any] = {"latest": {"date": latest_day.isoformat(), "net_worth": format_money(latest)}}
        if since:
            start = self._day(since)
            earlier = [p for p in points if p[0] >= start]
            if earlier:
                day, value = earlier[0]
                change = latest - value
                result["earliest_since"] = {"date": day.isoformat(), "net_worth": format_money(value)}
                result["change"] = f"{'up' if change >= 0 else 'down'} {format_money(abs(change))}"
        return result

    def _sheet(self, name: str) -> Dict[str, Any]:
        if name not in self.sheets:
            raise ToolError("this isn't available right now")
        return {"facts": self.sheets[name]()}

    def tool_investments(self) -> Dict[str, Any]:
        return self._sheet("investments")

    def tool_savings_and_goals(self) -> Dict[str, Any]:
        return self._sheet("savings_and_goals")


# ---------------------------------------------------------- the conversation


def upcoming_paycheck(store: Store, today: date) -> Optional[str]:
    """The next paycheck you entered, as one line (None if none is coming)."""
    paycheck = next_paycheck(store)
    rate = store.fx_rate(paycheck.currency, today) if paycheck else None
    return describe_paycheck(paycheck, today, rate)


def pay_schedule_line(store: Store, today: date) -> Optional[str]:
    """How often you're paid, and each paycheck's take-home, as one line (None if not set)."""
    currency = store.get_setting("income_currency", HOME_CURRENCY)
    return describe_pay_schedule(store, today, store.fx_rate(currency, today))


def system_prompt(store: Store, today: date, paycheck: Optional[str] = None, pay: Optional[str] = None,
                  has_facts: bool = False) -> str:
    """``paycheck`` is ``upcoming_paycheck``'s line: money on its way that no tool can see.
    ``pay`` is ``pay_schedule_line``'s: how often the user is paid. ``has_facts``: a fact
    sheet follows, to be used before any tool."""
    earliest = store.first_transaction_date()
    covered, note = store.covered_categories()
    covered_rule = (
        f"\n- These categories are paid for by someone else ({note}): {', '.join(covered)}. "
        "They count in totals, but never suggest cutting them. When judging how the user "
        "is doing, use the 'spending_you_control' figures the tools return."
    ) if covered else ""
    paycheck_rule = (
        f"\n- The user told the app about their next paycheck. {paycheck} No tool includes it, "
        "so quote these numbers exactly when it matters (\"before my next paycheck\", hours worked)."
    ) if paycheck else ""
    pay_rule = (
        f"\n- How the user is paid: {pay} The tools total by month; when budgeting or saving comes up, "
        "think per paycheck, and remember a month with an extra paycheck shows more income."
    ) if pay else ""
    return SYSTEM_PROMPT.format(
        **(FROM_FACTS if has_facts else FROM_TOOLS),
        today=today.isoformat(), weekday=f"{today:%A}", month=month_of(today), year=today.year,
        last_month=shift_month(month_of(today), -1), month_before=shift_month(month_of(today), -2),
        first=earliest.isoformat() if earliest else "today (no data yet)",
        covered=covered_rule,
        paycheck=pay_rule + paycheck_rule,
    )


CONTEXT_PROMPT = """\
This chat is about something the app's AI wrote for the user earlier:

{analysis}

The user may question it, ask why, or ask for more. These are the facts it was \
written from. The app computed them and they are exact, so quote them directly:

{context}"""


class NoAnswer(Exception):
    """The model kept looking things up, or wrote nothing."""


# One step of the model: pieces of its reply as it writes them, {"content": text}
# and {"tool_calls": [...]}. OllamaClient.chat_stream is one.
ChatStep = Callable[[List[Dict[str, Any]], List[Dict[str, Any]]], Iterable[Dict[str, Any]]]


def _recent(history: Sequence[Dict[str, Any]]) -> List[Dict[str, str]]:
    """As much of the end of the conversation as fits, starting on a question."""
    kept: List[Dict[str, str]] = []
    used = 0
    for turn in reversed(history):
        if turn.get("role") not in ("user", "assistant") or not turn.get("content"):
            continue
        content = str(turn["content"])[:MAX_MESSAGE_CHARS]
        if used + len(content) > MAX_HISTORY_CHARS:
            break
        kept.insert(0, {"role": turn["role"], "content": content})
        used += len(content)
    while kept and kept[0]["role"] != "user":
        kept.pop(0)
    return kept


def converse(
    store: Store,
    today: date,
    question: str,
    chat: ChatStep,
    history: Sequence[Dict[str, Any]] = (),
    context: str = "",
    analysis: str = "",
    sheets: Optional[Sheets] = None,
) -> Iterator[Dict[str, Any]]:
    """Answer one question in a chat: question -> lookups -> answer.

    ``history`` is the chat so far (saved messages: role, content and, for
    answers, the lookups behind them). ``analysis`` is what the AI wrote that
    the chat is about, and ``context`` the app-computed facts behind it.
    ``sheets`` writes the fact sheets the model can ask for.

    Yields, as they happen: {"delta": text} while the answer is written;
    {"restart": True} when what was written turns out not to be the answer
    (the model wants a lookup first); {"step": lookup} for each lookup. The
    last thing yielded is {"answer", "steps", "unverified"}. Raises NoAnswer
    when the model doesn't get to an answer.

    Numbers count as checked when a lookup returned them (in this answer or
    an earlier one), or they're in the facts, the paycheck lines, or what the
    user wrote.
    """
    tools = Tools(store, today, sheets)
    paycheck = upcoming_paycheck(store, today)
    pay = pay_schedule_line(store, today)
    messages: List[Dict[str, Any]] = [{"role": "system", "content": system_prompt(
        store, today, paycheck, pay, has_facts=bool(context))}]
    if analysis or context:
        messages.append({"role": "system", "content": CONTEXT_PROMPT.format(
            analysis=analysis[:MAX_MESSAGE_CHARS], context=context or "(no facts were saved)")})
    start = len(messages)  # where the conversation so far begins
    recent = _recent(history)
    messages += recent
    messages.append({"role": "user", "content": question})
    turns = len(recent)

    earlier_steps = [step for turn in history for step in turn.get("steps") or []]
    said = [str(turn.get("content", "")) for turn in history if turn.get("role") == "user"]
    checked = "\n".join(text for text in (context, paycheck, pay, *said, question) if text)

    steps: List[Dict[str, Any]] = []
    for _ in range(MAX_TOOL_ROUNDS):
        while turns and sum(len(m["content"]) for m in messages) > MAX_PROMPT_CHARS:
            # A question goes with its answer, so what's left starts on a question.
            dropped = min(2, turns)
            del messages[start:start + dropped]
            turns -= dropped
        written: List[str] = []
        calls: List[Dict[str, Any]] = []
        for piece in chat(messages, TOOLS):
            if piece.get("content"):
                written.append(piece["content"])
                yield {"delta": piece["content"]}
            calls.extend(piece.get("tool_calls") or [])
        text = "".join(written)
        if not calls:
            answer = text.strip()
            if not answer:
                break
            yield {"answer": answer, "steps": steps,
                   "unverified": unverified_numbers(answer, earlier_steps + steps, extra=checked)}
            return
        if text.strip():
            yield {"restart": True}
        messages.append({"role": "assistant", "content": text, "tool_calls": calls})
        for call in calls:
            function = call.get("function", {})
            name = function.get("name", "")
            arguments = function.get("arguments") or {}
            if isinstance(arguments, str):  # some models send JSON text
                try:
                    arguments = json.loads(arguments)
                except ValueError:
                    arguments = {}
            result = tools.run(name, arguments)
            step = {"tool": name, "arguments": arguments, "result": result}
            steps.append(step)
            yield {"step": step}
            messages.append({"role": "tool", "tool_name": name, "content": json.dumps(result)})
    raise NoAnswer("the AI couldn't work that out. Try asking in a different way")


# --------------------------------------------------------- number checking

_MONEY = re.compile(r"-?\$\s?[\d,]+(?:\.\d+)?")
_PERCENT = re.compile(r"[+-]?\d+(?:\.\d+)?\s?%")


def _money_cents(text: str) -> int:
    value = Decimal(text.replace("$", "").replace(",", "").replace(" ", ""))
    return int((value * 100).to_integral_value())


def _percent(text: str) -> Decimal:
    return abs(Decimal(text.replace("%", "").replace(" ", "")))


def unverified_numbers(answer: str, steps: Sequence[Dict[str, Any]], extra: str = "") -> List[str]:
    """Dollar amounts / percentages in ``answer`` that no tool returned (nor
    ``extra``, an app-computed fact sheet).

    Rounding is allowed: "$1,084" matches a tool's "$1,084.27", and "16%"
    matches "15.9%". Anything else was not computed by the app.
    """
    blob = json.dumps([s["result"] for s in steps]) + extra
    known_cents: Set[int] = {abs(_money_cents(m)) for m in _MONEY.findall(blob)}
    known_pcts: Set[Decimal] = {_percent(p) for p in _PERCENT.findall(blob)}

    flagged = []
    for match in _MONEY.findall(answer):
        cents = abs(_money_cents(match))
        if not any(cents == k or cents == round(k / 100) * 100 for k in known_cents):
            flagged.append(match.strip())
    for match in _PERCENT.findall(answer):
        pct = _percent(match)
        if not any(pct == k or pct == k.quantize(Decimal(1)) or pct == k.quantize(Decimal("0.1"))
                   for k in known_pcts):
            flagged.append(match.strip())
    return flagged
