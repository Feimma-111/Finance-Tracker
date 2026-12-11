import { useState, type FormEvent } from "react";
import { api, type Holding } from "../api";
import { resolveAmount } from "../amountMath";
import { currencyDecimals, dateLabel, moneyIn, todayIso } from "../format";
import { useAsync } from "../hooks";
import { accountLabel, lastAccount } from "./AccountField";
import { AmountField } from "./AmountField";
import { DateInput } from "./DateInput";
import { Sheet } from "./Sheet";
import { showToast } from "./Toasts";

/** The card being paid: what you owe on it now is in its own currency. */
export interface CardToPay {
  id: number;
  name: string;
  currency: string;
  owed_cents: number;
  balance_as_of?: string | null; // when what it owes was last entered
}

/** Bank accounts a card can be paid from, the one you'd most likely use first:
    the last account you used, if it's a bank in the card's currency, else the first such bank. */
export function payingBanks(holdings: Holding[] | undefined, currency: string): Holding[] {
  const banks = (holdings ?? []).filter((h) => h.asset_type === "cash" && !h.is_card);
  const preferred = lastAccount(banks.filter((b) => b.currency === currency));
  return [...banks].sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred));
}

/** Pay off everything the card owes, today, from ``bank``; the bar along the bottom offers Undo. */
export async function payOffInFull(card: CardToPay, bank: Holding): Promise<void> {
  const paid = await api.payOff(card.id, bank.id);
  showToast({
    text: `Paid off ${card.name}: ${moneyIn(paid.from_cents, paid.from_currency)} from ${bank.name}`,
    action: { label: "Undo", run: () => api.deleteTransfer(paid.id) },
  });
}

/** Paying a card off: a transfer from a bank account into the card, not new spending.
    Used from the card's panel on Holdings, Upcoming, and the due-date reminder. */
export function PayCardSheet({ card, version, onClose, onSaved }: {
  card: CardToPay; version?: number; onClose: () => void; onSaved: () => void;
}) {
  const holdings = useAsync(api.holdings, [version]);
  const banks = payingBanks(holdings.data, card.currency);
  const owed = card.owed_cents;
  const [from, setFrom] = useState<number | null>(null);
  const [amount, setAmount] = useState(owed > 0 ? (owed / 100).toFixed(currencyDecimals(card.currency)) : "");
  const [date, setDate] = useState(todayIso());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const source = banks.find((b) => b.id === from) ?? banks[0];
  // Dated before what it owes was entered: the card takes it as already in that number, so only the bank changes.
  const beforeOwedSet = !!card.balance_as_of && date < card.balance_as_of;

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.addTransfer({
        from_account_id: source.id, to_account_id: card.id, amount: resolveAmount(amount, currencyDecimals(source.currency)),
        occurred_on: date, note: "Card payment",
      });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  async function payAll() {
    setBusy(true);
    setError(null);
    try {
      await payOffInFull(card, source);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Sheet title={`Pay ${card.name}`} onClose={onClose}>
      {holdings.data && !source ? (
        <p className="hint" style={{ margin: 0 }}>Add your bank account on the Holdings page first, so the payment has somewhere to come from.</p>
      ) : source && (
        <form className="form" onSubmit={save}>
          <label className="field">
            <span>Paid from</span>
            <select value={source.id} onChange={(e) => setFrom(Number(e.target.value))}>
              {banks.map((b) => <option key={b.id} value={b.id}>{accountLabel(b)}</option>)}
            </select>
          </label>
          {owed > 0 && (
            <div className="payoff">
              <button className="btn btn-primary payoff-button" type="button" onClick={payAll} disabled={busy}>
                Pay off in full · {moneyIn(owed, card.currency)}
              </button>
              <span className="hint">Everything {card.name} owes now, paid today from {source.name}. You can undo it.</span>
            </div>
          )}
          <div className="payoff-or"><span>{owed > 0 ? "or pay part of it" : "Payment"}</span></div>
          <div className="field-row">
            <AmountField value={amount} onChange={setAmount} currency={source.currency} required />
            <label className="field">
              <span>Date</span>
              <DateInput value={date} onChange={setDate} />
            </label>
          </div>
          {beforeOwedSet && (
            <p className="message warning" style={{ margin: 0 }}>
              That's before {dateLabel(card.balance_as_of!)}, when you last set what {card.name} owes, so the card
              takes it as already counted: it won't lower what it owes, but it will come out of {source.name}. If you
              paid after checking the card's app, use today's date instead.
            </p>
          )}
          <p className="hint" style={{ margin: 0 }}>
            {owed > 0 ? `You owe ${moneyIn(owed, card.currency)} now. ` : ""}
            A payment moves money from your bank to the card. It isn't new spending: the purchases already counted when
            you made them.
          </p>
          {error && <p className="message error" style={{ margin: 0 }}>{error}</p>}
          <button className="btn" type="submit" disabled={busy}>{busy ? "Paying…" : "Record this payment"}</button>
        </form>
      )}
    </Sheet>
  );
}
