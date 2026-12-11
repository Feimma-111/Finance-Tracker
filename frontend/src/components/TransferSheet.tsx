import { useState, type FormEvent } from "react";
import { api, type TransferItem } from "../api";
import { resolveAmount } from "../amountMath";
import { currencyDecimals, moneyIn } from "../format";
import { AmountField } from "./AmountField";
import { DateInput } from "./DateInput";
import { Sheet } from "./Sheet";
import { showToast } from "./Toasts";

/** Fix a transfer (a card payment, say): its amount, date or note, or delete it, with Undo. */
export function TransferSheet({ transfer: t, onClose, onSaved }: {
  transfer: TransferItem; onClose: () => void; onSaved: () => void;
}) {
  const converting = t.from_currency !== t.to_currency;
  const [amount, setAmount] = useState((t.from_cents / 100).toFixed(currencyDecimals(t.from_currency)));
  const [received, setReceived] = useState((t.to_cents / 100).toFixed(currencyDecimals(t.to_currency)));
  const [date, setDate] = useState(t.occurred_on);
  const [note, setNote] = useState(t.note);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.updateTransfer(t.id, {
        amount: resolveAmount(amount, currencyDecimals(t.from_currency)),
        ...(converting ? { received: resolveAmount(received, currencyDecimals(t.to_currency)) } : {}),
        occurred_on: date,
        note,
      });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await api.deleteTransfer(t.id);
      onSaved();
      showToast({
        text: `Deleted ${moneyIn(t.from_cents, t.from_currency)} to ${t.to_name}`,
        action: {
          label: "Undo",
          run: () => api.addTransfer({
            from_account_id: t.from_account_id, to_account_id: t.to_account_id,
            amount: (t.from_cents / 100).toFixed(2), received: (t.to_cents / 100).toFixed(2),
            occurred_on: t.occurred_on, note: t.note,
          }),
        },
      });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Sheet title={`${t.from_name} → ${t.to_name}`} onClose={onClose}>
      <form className="form" onSubmit={save}>
        <div className="field-row">
          <AmountField label={converting ? "Amount sent" : "Amount"} value={amount} onChange={setAmount}
            currency={t.from_currency} required />
          {converting ? (
            <AmountField label="Amount received" value={received} onChange={setReceived} currency={t.to_currency} required />
          ) : (
            <label className="field">
              <span>Date</span>
              <DateInput value={date} onChange={setDate} required />
            </label>
          )}
        </div>
        {converting && (
          <label className="field">
            <span>Date</span>
            <DateInput value={date} onChange={setDate} required />
          </label>
        )}
        <label className="field">
          <span>Note</span>
          <input type="text" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
        </label>
        <p className="hint" style={{ margin: 0 }}>
          Each account counts entries dated after the day its balance (or what a card owes) was last entered.
          If a payment doesn't change what the card owes, its date is probably before that day.
        </p>
        {error && <p className="message error" style={{ margin: 0 }}>{error}</p>}
        <button className="btn btn-primary" type="submit" disabled={busy}>Save</button>
        <div className="sheet-danger">
          <button type="button" className="btn-link danger-link" onClick={remove} disabled={busy}>Delete transfer</button>
        </div>
      </form>
    </Sheet>
  );
}
