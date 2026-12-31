import { useState, type FormEvent } from "react";
import { api, type Goal } from "../api";
import { resolveAmount } from "../amountMath";
import { currencyDecimals, moneyIn, todayIso } from "../format";
import { useAsync } from "../hooks";
import { AccountField, lastAccount, useCashAccounts } from "./AccountField";
import { AmountField } from "./AmountField";
import { DateInput } from "./DateInput";
import { Sheet } from "./Sheet";
import { showToast } from "./Toasts";

/** The goal's amount in ``currency``, or null when that would need an exchange rate we don't have here. */
function goalAmount(goal: Goal, currency: string): number | null {
  if (currency === goal.currency) return goal.target_set_cents;
  return currency === "USD" ? goal.target_cents : null;
}

/** You got what you were saving for: what it really cost becomes an expense,
    and the goal is removed. The server does both or neither, and Undo reverses both. */
export function GotGoalSheet({ goal, version, onClose, onSaved }: {
  goal: Goal; version: number; onClose: () => void; onSaved: () => void;
}) {
  // Until you change a box, it follows the best guess: the account you saved
  // in, the category of similar purchases, and the goal's own amount.
  const accounts = useCashAccounts(version);
  const [accountChoice, setAccountChoice] = useState<number | null | undefined>(undefined);
  const savedIn = accounts.some((a) => a.id === goal.account_id) ? goal.account_id : lastAccount(accounts);
  const accountId = accountChoice !== undefined ? accountChoice : savedIn;
  const currency = accounts.find((a) => a.id === accountId)?.currency ?? "USD";

  const [typedAmount, setTypedAmount] = useState<string | null>(null);
  const expected = goalAmount(goal, currency);
  const amount = typedAmount ?? (expected === null ? "" : (expected / 100).toFixed(currencyDecimals(currency)));

  const categories = useAsync(() => api.categories("expense"), [version]);
  const suggested = useAsync(() => api.suggestCategory(goal.name, "expense"), [goal.name]).data?.category;
  const [typedCategory, setTypedCategory] = useState<string | null>(null);
  const category = typedCategory ?? suggested ?? "";

  const [date, setDate] = useState(todayIso());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const got = await api.gotGoal(goal.id, {
        amount: resolveAmount(amount, currencyDecimals(currency)), category, occurred_on: date, account_id: accountId,
      });
      showToast({
        text: `Got ${goal.name} for ${moneyIn(got.transaction.paid_cents, got.transaction.currency)}`,
        action: { label: "Undo", run: () => api.restoreGoal(got.undo) },
      });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Sheet title={`You got it: ${goal.name}`} onClose={onClose}>
      <form className="form" onSubmit={save}>
        <div className="field-row">
          <AmountField label="What it cost" value={amount} onChange={setTypedAmount} currency={currency} required />
          <label className="field">
            <span>Date</span>
            <DateInput value={date} max={todayIso()} onChange={setDate} />
          </label>
        </div>
        <p className="hint" style={{ margin: 0 }}>
          Your goal was {moneyIn(goal.target_set_cents, goal.currency)}. If that was before tax or shipping, enter what
          you really paid. You can add tax right in the box, like {goal.target_set_cents / 100}+10%.
        </p>
        <label className="field">
          <span>Category</span>
          <input type="text" list="categories-got" value={category} onChange={(e) => setTypedCategory(e.target.value)}
            placeholder="Pick or type a new one" maxLength={60} required />
          <datalist id="categories-got">
            {categories.data?.map((c) => <option key={c} value={c} />)}
          </datalist>
        </label>
        {!!categories.data?.length && (
          <div className="chips" aria-label="Recent categories">
            {categories.data.slice(0, 8).map((c) => (
              <button key={c} type="button" className="chip" onClick={() => setTypedCategory(c)}>{c}</button>
            ))}
          </div>
        )}
        <AccountField kind="expense" accounts={accounts} value={accountId} onChange={setAccountChoice} />
        {error && <p className="message error" style={{ margin: 0 }}>{error}</p>}
        <button className="btn btn-primary" type="submit" disabled={busy}>
          {busy ? "Saving…" : "Add expense and remove goal"}
        </button>
      </form>
    </Sheet>
  );
}
