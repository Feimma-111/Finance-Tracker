"""Credit cards: what you owe, and the cash back you get -- plain functions.

A credit card is a cash account (``Holding.is_card``) whose balance is what
you owe, as a negative number. Purchases charged to it subtract like any
expense, paying it off is a transfer from your bank into it, and a refund is
income linked to it -- so the balance works exactly like a bank account's,
and net worth goes down by what you owe.

Cash back has two sides:

* **Earned** is estimated here, from the purchases linked to the card (minus
  refunds) at its flat rate. It's "about": the bank rounds its own way, and it
  only counts a purchase once it posts.
* **Cashed out** is what you actually got: income that points back at the
  card (``Transaction.cashback_card_id``), paid into a bank account or put on
  the card itself as a statement credit.

Cashing out usually takes everything there is, so what you've earned since
the last cash-out is roughly what's waiting for you now.

A card can also have the day of the month its payment is due
(``Holding.due_day``). The app reminds you as that day gets close, unless a
payment into the card has been recorded since the last due date.
"""

from __future__ import annotations

import calendar
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import TYPE_CHECKING, List, Optional, Sequence, Tuple

from .models import Holding, Transaction, format_amount, format_money

if TYPE_CHECKING:
    from .store import Store

Charge = Tuple[int, date, int]  # (transaction id, day, cents): purchases positive, refunds negative


def earned_cents(spent_cents: int, pct: float) -> int:
    """Cash back on ``spent_cents`` of purchases at ``pct`` percent (none on a net refund)."""
    if spent_cents <= 0:
        return 0
    value = Decimal(spent_cents) * Decimal(str(pct)) / 100
    return int(value.to_integral_value(rounding=ROUND_HALF_UP))


@dataclass(frozen=True)
class CashbackSummary:
    """A card's cash back, in the card's currency. The ``*_spent_cents`` are
    purchases minus refunds; the matching ``*_earned_cents`` are None until
    the card's rate is set."""

    pct: Optional[float]
    month_spent_cents: int
    year_spent_cents: int
    since_spent_cents: int          # since the last cash-out (all of it if there's none)
    last_cashout: Optional[date]
    cashed_out_year_cents: int
    cashed_out_cents: int           # every cash-out, ever
    cashouts: Sequence[Transaction]  # newest first

    def _earned(self, spent: int) -> Optional[int]:
        return earned_cents(spent, self.pct) if self.pct is not None else None

    @property
    def month_earned_cents(self) -> Optional[int]:
        return self._earned(self.month_spent_cents)

    @property
    def year_earned_cents(self) -> Optional[int]:
        return self._earned(self.year_spent_cents)

    @property
    def since_earned_cents(self) -> Optional[int]:
        """Roughly what's waiting to be cashed out."""
        return self._earned(self.since_spent_cents)


def summarize(charges: Sequence[Charge], cashouts: Sequence[Transaction], pct: Optional[float],
              today: date) -> CashbackSummary:
    """Add up a card's purchases and cash-outs. Anything dated after today
    waits for its day. A purchase counts as "since the last cash-out" if it's
    dated after it, or that same day but added afterwards."""
    charges = [c for c in charges if c[1] <= today]
    taken = sorted((tx for tx in cashouts if tx.occurred_on <= today),
                   key=lambda tx: (tx.occurred_on, tx.id or 0), reverse=True)
    last = taken[0] if taken else None
    month, year = (today.year, today.month), today.year

    def spent(keep) -> int:
        return sum(cents for tx_id, day, cents in charges if keep(tx_id, day))

    return CashbackSummary(
        pct=pct,
        month_spent_cents=spent(lambda _, day: (day.year, day.month) == month),
        year_spent_cents=spent(lambda _, day: day.year == year),
        since_spent_cents=spent(lambda tx_id, day: last is None or (day, tx_id) > (last.occurred_on, last.id or 0)),
        last_cashout=last.occurred_on if last else None,
        cashed_out_year_cents=sum(tx.paid_cents for tx in taken if tx.occurred_on.year == year),
        cashed_out_cents=sum(tx.paid_cents for tx in taken),
        cashouts=taken,
    )


def card_cashback(store: "Store", card: Holding, today: date) -> CashbackSummary:
    """A card's cash back, read from the database."""
    assert card.id is not None
    return summarize(store.card_charges(card.id), store.cashouts(card.id), card.cashback_pct, today)


def describe_cards(cards: Sequence[Tuple[Holding, int, CashbackSummary]], today: date) -> List[str]:
    """Lines for the AI: (card, its balance in US cents, its cash back) for
    each card. Every number is worked out here, because the model gets
    arithmetic wrong."""
    lines: List[str] = []
    owed = [(card.name, -balance) for card, balance, _ in cards if balance < 0]
    if owed:
        total = sum(cents for _, cents in owed)
        each = ", ".join(f"{name} {format_money(cents)}" for name, cents in owed)
        lines.append(f"Owed on credit cards right now: {format_money(total)} ({each}). Paying it off comes out "
                     f"of the cash above. Card purchases already count as spending when they're made, so paying "
                     f"the card off isn't new spending.")
    for card, _, summary in cards:
        if summary.pct is None:
            continue
        earned = format_amount(summary.year_earned_cents or 0, card.currency)
        text = (f"{card.name} gives {summary.pct:g}% cash back on every purchase: about {earned} earned "
                f"on the purchases logged with it in {today.year}")
        if summary.cashed_out_year_cents:
            text += f", and {format_amount(summary.cashed_out_year_cents, card.currency)} cashed out so far this year"
        lines.append(text + ".")
    return lines


# ---------------------------------------------------------------- due dates


def due_in(due_day: int, year: int, month: int) -> date:
    """A month's due date: a day past the month's end (the 31st in April) is its last day."""
    return date(year, month, min(due_day, calendar.monthrange(year, month)[1]))


def next_due(due_day: int, today: date) -> date:
    """The next payment due date: today, or the first one after it."""
    this_month = due_in(due_day, today.year, today.month)
    if this_month >= today:
        return this_month
    year, month = (today.year + 1, 1) if today.month == 12 else (today.year, today.month + 1)
    return due_in(due_day, year, month)


def previous_due(due_day: int, due: date) -> date:
    """The due date the month before ``due``: payments after it count toward ``due``."""
    year, month = (due.year - 1, 12) if due.month == 1 else (due.year, due.month - 1)
    return due_in(due_day, year, month)
