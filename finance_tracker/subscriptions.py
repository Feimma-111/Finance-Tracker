"""Spotting subscriptions that aren't recurring rules yet -- plain functions.

A run of charges with the same description, a steady gap between them (about
a week, two weeks, a month or a year) and a steady price looks like a
subscription. Each one found can become a recurring rule in one tap, so its
future charges are added for you.

Only the latest run counts: a gym you paid monthly, paused, and picked up
again is found from the months since you came back. And it has to still be
going: a monthly charge last seen three months ago isn't suggested.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any, Collection, Dict, List, Sequence

from .cards import due_in  # month arithmetic: the 31st becomes a short month's last day
from .models import Frequency, Transaction

# (frequency, shortest gap, longest gap in days, charges needed to call it one)
CADENCES = (
    (Frequency.WEEKLY, 6, 8, 4),
    (Frequency.BIWEEKLY, 13, 16, 3),
    (Frequency.MONTHLY, 27, 33, 3),
    (Frequency.YEARLY, 355, 375, 2),
)
# Prices drift (a streaming service raises its price), but not by much: the
# dearest charge in the run is at most this much more than the cheapest.
MAX_PRICE_RISE = 1.25
# How late the next charge can be before it no longer looks active, in days.
GRACE_DAYS = 7


def key(description: str) -> str:
    """Descriptions match ignoring case and spacing ("Netflix" = "NETFLIX ")."""
    return " ".join(description.lower().split())


@dataclass(frozen=True)
class Suggestion:
    description: str
    category: str
    frequency: Frequency
    paid_cents: int        # the latest charge, in ``currency``
    currency: str
    amount_cents: int      # the latest charge in US cents
    count: int             # charges in the run
    last_on: date
    next_on: date          # when the next one would come
    latest_id: int         # the latest charge: a rule made from it continues from there

    def to_json(self) -> Dict[str, Any]:
        return {
            "description": self.description, "category": self.category, "frequency": self.frequency.value,
            "paid_cents": self.paid_cents, "currency": self.currency, "amount_cents": self.amount_cents,
            "count": self.count, "last_on": self.last_on.isoformat(), "next_on": self.next_on.isoformat(),
            "latest_id": self.latest_id,
        }


def _next(frequency: Frequency, last: date) -> date:
    if frequency is Frequency.WEEKLY:
        return last + timedelta(days=7)
    if frequency is Frequency.BIWEEKLY:
        return last + timedelta(days=14)
    if frequency is Frequency.MONTHLY:
        year, month = (last.year + 1, 1) if last.month == 12 else (last.year, last.month + 1)
        return due_in(last.day, year, month)
    return due_in(last.day, last.year + 1, last.month)


def _run(charges: Sequence[Transaction], low: int, high: int) -> List[Transaction]:
    """The latest charges whose gaps all fall between ``low`` and ``high`` days."""
    run = [charges[-1]]
    for earlier in reversed(charges[:-1]):
        if not low <= (run[-1].occurred_on - earlier.occurred_on).days <= high:
            break
        run.append(earlier)
    return run[::-1]


def find(charges: Sequence[Transaction], today: date, *, skip: Collection[str] = ()) -> List[Suggestion]:
    """Likely subscriptions among ``charges`` (expenses, oldest first). ``skip``
    holds description keys to leave out: ones you said aren't subscriptions,
    and ones that already have a recurring rule. Biggest first."""
    groups: Dict[str, List[Transaction]] = {}
    for tx in charges:
        if tx.occurred_on <= today and key(tx.description) not in skip:
            groups.setdefault(key(tx.description), []).append(tx)
    found: List[Suggestion] = []
    for group in groups.values():
        latest = group[-1]
        same_currency = [t for t in group if t.currency == latest.currency]
        for frequency, low, high, needed in CADENCES:
            run = _run(same_currency, low, high)
            if len(run) < needed:
                continue
            prices = [t.paid_cents for t in run]
            if max(prices) > min(prices) * MAX_PRICE_RISE:
                continue
            if (today - latest.occurred_on).days > high + GRACE_DAYS:
                continue  # it stopped
            found.append(Suggestion(
                description=latest.description, category=latest.category, frequency=frequency,
                paid_cents=latest.paid_cents, currency=latest.currency, amount_cents=latest.amount_cents,
                count=len(run), last_on=latest.occurred_on, next_on=_next(frequency, latest.occurred_on),
                latest_id=latest.id or 0,
            ))
            break
    return sorted(found, key=lambda s: s.amount_cents, reverse=True)
