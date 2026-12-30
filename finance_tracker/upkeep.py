"""What has to happen each day whether or not anyone opens the app.

The web app does this as you use it. On an always-on computer, a daily timer
runs ``python main.py --snapshot`` as well (see deploy/), so the net-worth chart
has no gaps. Standard library only, like the terminal app.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from typing import Dict

from . import portfolio, reports
from .models import AssetType, fx_symbol
from .prices import PriceService, PriceUnavailable, Quote
from .store import Store


def catch_up(store: Store, prices: PriceService, today: date) -> int:
    """Create recurring transactions that are due. Rules in another currency
    need that day's exchange rate, so fetch it first (cached; offline, those
    occurrences simply wait for the next time this runs)."""
    for currency in store.currencies_due(today):
        symbol = fx_symbol(currency)
        prices.history(symbol)
        try:
            prices.quote(symbol)
        except PriceUnavailable:
            pass
    return store.apply_recurring(today)


@dataclass(frozen=True)
class NetWorth:
    report: reports.NetWorthReport
    balances: Dict[int, int]  # each cash account now, in its own currency
    changes: Dict[int, int]   # how much of that moved since its balance was entered
    fresh: bool               # no price or exchange rate was an old one, reused because a new one couldn't be had


def net_worth(store: Store, prices: PriceService, today: date) -> NetWorth:
    """Value every holding at live prices."""
    holdings = store.holdings()
    changes = store.account_changes(today)
    balances = portfolio.account_balances([h for h in holdings if h.asset_type is AssetType.CASH], changes)
    stale = []

    def quote(symbol: str) -> Quote:
        q = prices.quote(symbol)
        if q.stale:
            stale.append(symbol)
        return q

    def fx(currency: str) -> float:
        return quote(fx_symbol(currency)).price

    report = reports.value_holdings(holdings, quote, balances, fx=fx)
    return NetWorth(report, balances, changes, fresh=not stale)


@dataclass(frozen=True)
class SnapshotResult:
    ok: bool  # False: try again later
    message: str


def take_snapshot(store: Store, prices: PriceService, today: date) -> SnapshotResult:
    """Add what's due, then record today's net worth -- only if every holding
    was priced just now, so an outage leaves a gap instead of a wrong point."""
    added = catch_up(store, prices, today)
    note = f" Added {added} recurring transaction(s) that came due." if added else ""
    if not store.holdings():
        return SnapshotResult(True, f"No holdings yet, so there's no net worth to record.{note}")
    worth = net_worth(store, prices, today)
    if not (worth.report.complete and worth.fresh):
        problems = "; ".join(f"{line.holding.name}: {line.note}" for line in worth.report.lines if line.note)
        return SnapshotResult(False, f"No snapshot for {today.isoformat()}: "
                                     f"{problems or 'an exchange rate is out of date'}.{note}")
    store.record_net_worth(today, worth.report.total_cents)
    return SnapshotResult(True, f"Recorded net worth for {today.isoformat()}.{note}")
