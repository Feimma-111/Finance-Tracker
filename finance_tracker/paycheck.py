"""Your next paycheck, before it arrives -- extra context for the AI.

A paycheck you haven't been paid yet isn't a transaction, so none of the
reports can see it. This keeps one upcoming paycheck: the day it comes, the
hours of work it pays for, and how much it is. Leave the amount out and it's
worked out from those hours and your pay in Settings (hourly x hours, minus
tax). A one-time amount paid with it (a tax refund, a bonus, back pay) is
kept apart: it's added to what you'll get, but it isn't pay for those
hours, so it stays out of your take-home per hour. ``describe_paycheck``
turns it into one line for the AI, with every number already worked out,
because the model gets arithmetic wrong.

It's stored as settings (no table of its own): there's only ever one, and
once its day has passed it stops being "coming". The AI isn't told about it
any more, and the Home screen asks you to record it as income instead.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Optional

from .models import HOME_CURRENCY, format_amount, format_money, to_home_cents
from .reports import PAY_SCHEDULES, paycheck_pay_cents, upcoming_paydays
from .store import Store

MAX_DAYS_AHEAD = 366
MAX_HOURS = 744  # every hour of a 31-day month
MAX_NOTE = 60    # what the one-time amount is, e.g. "Social Security and Medicare refund"

_KEYS = ("next_pay_on", "next_pay_hours", "next_pay_cents", "next_pay_currency",
         "next_pay_extra_cents", "next_pay_extra_note")


def _round(value: Decimal) -> int:
    return int(value.to_integral_value(rounding=ROUND_HALF_UP))


def estimate_cents(hourly_cents: int, hours: float, tax_pct: float = 0.0) -> int:
    """Take-home for ``hours`` of work: hourly x hours, minus tax."""
    return _round(Decimal(hourly_cents) * Decimal(str(hours)) * (100 - Decimal(str(tax_pct))) / 100)


@dataclass(frozen=True)
class Paycheck:
    pay_on: date
    cents: int                    # pay for the hours, take-home, in ``currency``
    currency: str
    estimated: bool               # ``cents`` worked out from hours x your hourly pay, not typed in
    hours: Optional[float]        # hours of work it pays for
    hourly_cents: Optional[int]   # your pay per hour before tax (Settings), in ``currency``
    tax_pct: float
    extra_cents: int = 0          # one-time amount paid with it (a refund, a bonus), in ``currency``
    extra_note: str = ""          # what that is

    @property
    def total_cents(self) -> int:
        """Everything that comes in: the pay plus the one-time amount."""
        return self.cents + self.extra_cents

    @property
    def per_hour_cents(self) -> Optional[int]:
        """Take-home per hour of work (the one-time amount isn't pay for those hours)."""
        return _round(Decimal(self.cents) / Decimal(str(self.hours))) if self.hours else None

    @property
    def deducted_pct(self) -> Optional[float]:
        """For an amount you typed in: how much of hours x hourly pay came out
        (taxes and other deductions). None if it can't be compared, or if you
        got more than that (overtime, tips)."""
        if self.estimated or not (self.hours and self.hourly_cents):
            return None
        gross = Decimal(self.hourly_cents) * Decimal(str(self.hours))
        share = (gross - self.cents) / gross * 100
        return float(round(share, 1)) if 0 <= share < 100 else None

    def days_until(self, today: date) -> int:
        """Negative once the day has passed."""
        return (self.pay_on - today).days


def _hourly(store: Store, currency: str) -> Optional[int]:
    """Your hourly pay, if it's in ``currency`` (rates in two currencies aren't mixed)."""
    if store.get_setting("income_currency", HOME_CURRENCY) != currency:
        return None
    return int(store.get_setting("income_hourly_cents", "0") or 0) or None


def next_paycheck(store: Store) -> Optional[Paycheck]:
    """The saved paycheck, or None. An estimate uses your pay as it's set now."""
    day = store.get_setting("next_pay_on", "")
    if not day:
        return None
    currency = store.get_setting("next_pay_currency", HOME_CURRENCY)
    hours = float(store.get_setting("next_pay_hours", "0") or 0) or None
    hourly = _hourly(store, currency)
    tax = float(store.get_setting("income_tax_pct", "0") or 0)
    entered = store.get_setting("next_pay_cents", "")
    if entered:
        cents, estimated = int(entered), False
    elif hours and hourly:
        cents, estimated = estimate_cents(hourly, hours, tax), True
    else:
        return None  # nothing to go on: no amount, and the hourly pay was cleared since
    extra = int(store.get_setting("next_pay_extra_cents", "") or 0)
    note = store.get_setting("next_pay_extra_note", "") if extra else ""
    return Paycheck(date.fromisoformat(day), cents, currency, estimated, hours, hourly, tax, extra, note)


def save_paycheck(store: Store, pay_on: date, hours: Optional[float], cents: Optional[int], today: date,
                  extra_cents: Optional[int] = None, extra_note: str = "") -> Paycheck:
    """Replace the upcoming paycheck. ``cents`` None = work it out from ``hours``.
    ``extra_cents`` is a one-time amount paid with it, and ``extra_note`` says
    what it is. Amounts are in your pay's currency (Settings). Raises
    ValueError with a message for the user."""
    note = " ".join(extra_note.split())  # one line: it goes into the AI's facts
    if extra_cents is not None and extra_cents <= 0:
        raise ValueError("the one-time amount must be more than zero")
    if len(note) > MAX_NOTE:
        raise ValueError(f"what the one-time amount is can be at most {MAX_NOTE} characters")
    if pay_on < today:
        raise ValueError("pay day can't be in the past. A paycheck you've already got goes in as income")
    if (pay_on - today).days > MAX_DAYS_AHEAD:
        raise ValueError("pay day has to be within the next year")
    if hours is not None and not 0 < hours <= MAX_HOURS:
        raise ValueError(f"hours worked must be more than 0 and at most {MAX_HOURS}")
    if cents is not None and cents <= 0:
        raise ValueError("the amount must be more than zero")
    currency = store.get_setting("income_currency", HOME_CURRENCY)
    if cents is None and not (hours and _hourly(store, currency)):
        raise ValueError("enter the amount, or set your hourly pay in Settings so it can be worked out from your hours")
    store.set_setting("next_pay_on", pay_on.isoformat())
    store.set_setting("next_pay_hours", f"{hours:g}" if hours else "")
    store.set_setting("next_pay_cents", str(cents) if cents is not None else "")
    store.set_setting("next_pay_currency", currency)
    store.set_setting("next_pay_extra_cents", str(extra_cents) if extra_cents else "")
    store.set_setting("next_pay_extra_note", note if extra_cents else "")
    store.mark_facts_changed()  # the savings check uses it
    saved = next_paycheck(store)
    assert saved is not None
    return saved


def clear_paycheck(store: Store) -> None:
    for key in _KEYS:
        store.set_setting(key, "")
    store.mark_facts_changed()


def describe_paycheck(paycheck: Optional[Paycheck], today: date, rate: Optional[float] = None) -> Optional[str]:
    """One line for the AI, or None when no paycheck is coming (none saved,
    or its day has passed). ``rate`` is units of its currency per US dollar,
    to show the amount in dollars too."""
    if paycheck is None or paycheck.pay_on < today:
        return None
    p = paycheck

    def money(cents: int) -> str:
        return format_amount(cents, p.currency)

    about = "about " if p.estimated else ""
    total = money(p.total_cents)
    if p.currency != HOME_CURRENCY and rate:
        total += f" (about {format_money(to_home_cents(p.total_cents, rate))})"
    days = p.days_until(today)
    when = "today" if days == 0 else "tomorrow" if days == 1 else f"in {days} days"
    text = f"Your next paycheck: {about}{total} on {p.pay_on:%A}, {p.pay_on:%b} {p.pay_on.day} ({when})"
    if p.extra_cents:
        # The pay and the one-time amount, said apart: only the pay is for the hours.
        text += f": {about}{money(p.cents)} of pay"
    if p.hours:
        hours = f"{p.hours:g} hour{'' if p.hours == 1 else 's'} of work"
        if p.estimated and p.hourly_cents:
            tax = f", minus {p.tax_pct:g}% for taxes" if p.tax_pct else ", before tax"
            text += f", worked out from {hours} at {money(p.hourly_cents)} an hour{tax}"
        else:
            text += f", for {hours}"
    if p.extra_cents:
        text += f", plus a one-time {money(p.extra_cents)}" + (f" ({p.extra_note})" if p.extra_note else "")
    if p.hours:
        per_hour = f"{money(p.per_hour_cents or 0)} an hour take-home"
        text += f". The pay alone is {per_hour}" if p.extra_cents else f". That's {per_hour}"
        if p.deducted_pct is not None:
            text += (f"; at your {money(p.hourly_cents or 0)} an hour, about {p.deducted_pct:g}% comes out "
                     f"for taxes and other deductions")
    return text + ". It hasn't been paid yet, so it isn't in your recorded income."


# ------------------------------------------------------------ how often you're paid


def pay_schedule(store: Store) -> Optional[str]:
    """How often you're paid ("biweekly", ...; see reports.PAY_SCHEDULES), or None if not set."""
    value = store.get_setting("income_pay_schedule", "")
    return value if value in PAY_SCHEDULES else None


def paycheck_take_home(store: Store) -> Optional[int]:
    """Take-home per paycheck from your pay in Settings, in your pay's currency
    (None without a schedule, an hourly rate or hours)."""
    schedule = pay_schedule(store)
    hourly = int(store.get_setting("income_hourly_cents", "0") or 0)
    hours = float(store.get_setting("income_hours_per_week", "0") or 0)
    if not (schedule and hourly and hours):
        return None
    tax = float(store.get_setting("income_tax_pct", "0") or 0)
    return paycheck_pay_cents(hourly, hours, schedule, tax)


def next_payday(store: Store, today: date) -> Optional[date]:
    """The next paycheck's day, if you entered one and it hasn't passed."""
    paycheck = next_paycheck(store)
    return paycheck.pay_on if paycheck and paycheck.pay_on >= today else None


def describe_pay_schedule(store: Store, today: date, rate: Optional[float] = None) -> Optional[str]:
    """How often you're paid and what each paycheck is, as a line for the AI
    (None if it isn't set). ``rate``: units of your pay's currency per US dollar."""
    schedule = pay_schedule(store)
    if schedule is None:
        return None
    per_year, words = PAY_SCHEDULES[schedule]
    text = f"You're paid {words}, {per_year} paychecks a year"
    take_home = paycheck_take_home(store)
    if take_home:
        currency = store.get_setting("income_currency", HOME_CURRENCY)
        amount = format_amount(take_home, currency)
        if currency != HOME_CURRENCY and rate:
            amount += f" (about {format_money(to_home_cents(take_home, rate))})"
        text += f": about {amount} take-home per paycheck, from your pay in Settings"
    text += "."
    if schedule == "biweekly":
        text += (" Most months have two paychecks, but two months a year have three, so monthly totals go up "
                 "and down; per-paycheck numbers are steadier.")
    elif schedule == "weekly":
        text += " Months have four or five paychecks, so monthly totals go up and down; per-paycheck numbers are steadier."
    payday = next_payday(store, today)
    days = upcoming_paydays(schedule, payday) if payday else []
    if days:
        listed = [f"{d:%b} {d.day}" for d in days]
        text += f" Paydays coming up: {', '.join(listed[:-1])} and {listed[-1]}."
    return text
