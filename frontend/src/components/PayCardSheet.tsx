import { useState, type FormEvent } from "react";
import { api } from "../api";
import { resolveAmount } from "../amountMath";
import { currencyDecimals, moneyIn, todayIso } from "../format";
import { useAsync } from "../hooks";
import { accountLabel } from "./AccountField";
import { AmountField } from "./AmountField";
import { DateInput } from "./DateInput";
import { Sheet } from "./Sheet";

/** The card being paid: what you owe on it now is in its own currency. */
export interface CardToPay {
  id: number;
  name: string;
  currency: string;
  owed_cents: number;
}

/** Paying a card off: a transfer from a bank account into the card, not new spending.
    Used from the card's panel on Holdings, Upcoming, and the due-date reminder. */
export function PayCardSheet({ card, version, onClose, onSaved }: {
  card: CardToPay; version?: number; onClose: () => void; onSaved: () => void;
}) {
  const holdings = useAsync(api.holdings, [version]);
  const banks = (holdings.data ?? []).filter((h) => h.asset_type === "cash" && !h.is_card);
  const owed = card.owed_cents;
  const [from, setFrom] = useState<number | null>(null);
  const [amount, setAmount] = useState(owed > 0 ? (owed / 100).toFixed(currencyDecimals(card.currency)) : "");
  const [date, setDate] = useState(todayIso());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const source = banks.find((b) => b.id === from) ?? banks[0];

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
          <div className="field-row">
            <AmountField value={amount} onChange={setAmount} currency={source.currency} required autoFocus />
            <label className="field">
              <span>Date</span>
              <DateInput value={date} onChange={setDate} />
            </label>
          </div>
          <p className="hint" style={{ margin: 0 }}>
            {owed > 0 ? `You owe ${moneyIn(owed, card.currency)} now. ` : ""}
            A payment moves money from your bank to the card. It isn't new spending: the purchases already counted when
            you made them.
          </p>
          {error && <p className="message error" style={{ margin: 0 }}>{error}</p>}
          <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? "Paying…" : "Record payment"}</button>
        </form>
      )}
    </Sheet>
  );
}
