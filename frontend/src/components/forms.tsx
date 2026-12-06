import { useEffect, useState, type FormEvent } from "react";
import { api, type AssetType, type FrequentEntry, type Frequency, type Kind, type Quote } from "../api";
import { resolveAmount } from "../amountMath";
import {
  ASSET_TYPES, currencyDecimals, currencySymbol, dateLabel, FREQUENCIES, frequencyText, moneyIn, todayIso,
} from "../format";
import { useAsync } from "../hooks";
import { AccountField, accountLabel, lastAccount, rememberAccount, useCashAccounts } from "./AccountField";
import { AmountField } from "./AmountField";
import { DateInput } from "./DateInput";

const CURRENCY_CHOICES: [string, string][] = [
  ["USD", "US dollar ($)"], ["TWD", "New Taiwan dollar (NT$)"], ["CNY", "Chinese yuan (CN¥)"],
  ["HKD", "Hong Kong dollar (HK$)"], ["JPY", "Japanese yen (¥)"], ["KRW", "Korean won (₩)"],
  ["EUR", "Euro (€)"], ["GBP", "British pound (£)"], ["CAD", "Canadian dollar (CA$)"],
];

export function oneYearFromToday(): string {
  const [y, m, d] = todayIso().split("-");
  return `${Number(y) + 1}-${m}-${d}`;
}

/* ------------------------------------------------------------------ add a transaction
   Validation happens on the server (the same rules as the terminal app);
   this form just shows the server's message if something's off. */

/** What to fill the form in with, e.g. a paycheck that just arrived. */
export interface EntryStart {
  kind: Kind;
  description: string;
  amount: string;
  currency?: string; // the amount's currency: an account in it is picked
  date: string;
}

export function TransactionForm({ onSaved, version, start }: { onSaved: () => void; version: number; start?: EntryStart }) {
  const [mode, setMode] = useState<Kind | "transfer">(start?.kind ?? "expense");
  return (
    <div className="form">
      <div className="segmented" role="group" aria-label="Transaction type">
        {(["expense", "income", "transfer"] as const).map((k) => (
          <button key={k} type="button" aria-pressed={mode === k} onClick={() => setMode(k)}>
            {k === "expense" ? "Expense" : k === "income" ? "Income" : "Transfer"}
          </button>
        ))}
      </div>
      {mode === "transfer" ? (
        <TransferForm onSaved={onSaved} version={version} />
      ) : (
        <EntryForm kind={mode} onSaved={onSaved} version={version} start={start} />
      )}
    </div>
  );
}

function EntryForm({ kind, onSaved, version, start }: { kind: Kind; onSaved: () => void; version: number; start?: EntryStart }) {
  const [description, setDescription] = useState(start?.description ?? "");
  const [amount, setAmount] = useState(start?.amount ?? "");
  const [category, setCategory] = useState("");
  // The category you've used before for this description fills itself in;
  // once you type or pick one yourself, yours wins.
  const [picked, setPicked] = useState(false);
  const [suggested, setSuggested] = useState<{ count: number; match?: string } | null>(null);
  const chooseCategory = (value: string) => {
    setCategory(value);
    setPicked(true);
    setSuggested(null);
  };
  useEffect(() => {
    const text = description.trim();
    if (picked || text.length < 2) return;
    const timer = setTimeout(() => {
      api.suggestCategory(text, kind).then(
        (s) => {
          if (s.category) {
            setCategory(s.category);
            setSuggested({ count: s.count ?? 1, match: s.match });
          } else if (suggested) {
            setCategory(""); // it was only our guess; don't leave a wrong one behind
            setSuggested(null);
          }
        },
        () => {},
      );
    }, 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [description, kind, picked]);
  const [date, setDate] = useState(start?.date ?? todayIso());
  const [repeat, setRepeat] = useState<Frequency | "">("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const categories = useAsync(() => api.categories(kind), [kind, version]);
  const listId = `categories-${kind}`;
  // Which cash account: the last one used, but "not from my accounts" for
  // costs someone else covers (rent a family member pays) -- unless you pick one.
  const accounts = useCashAccounts(version);
  const settings = useAsync(api.settings, [version]);
  const [accountChoice, setAccountChoice] = useState<number | null | undefined>(undefined);
  const covered = (settings.data?.covered_categories ?? []).some(
    (c) => c.toLowerCase() === category.trim().toLowerCase(),
  );
  // Travel mode's account wins over the last one used.
  const travel = settings.data?.travel_account_id ?? null;
  let fallback = travel !== null && accounts.some((a) => a.id === travel) ? travel : lastAccount(accounts);
  // Filled in with an amount in a known currency (a paycheck): an account in that currency.
  if (start?.currency && accounts.find((a) => a.id === fallback)?.currency !== start.currency) {
    fallback = accounts.find((a) => a.currency === start.currency)?.id ?? fallback;
  }
  const accountId = accountChoice !== undefined ? accountChoice : covered ? null : fallback;
  // The amount is typed in the account's currency.
  const currency = accounts.find((a) => a.id === accountId)?.currency ?? "USD";

  // What you add often: one tap fills the whole form in, ready to save (or adjust first).
  const frequent = useAsync(() => api.frequent(kind), [kind, version]);
  function fillFrom(entry: FrequentEntry) {
    setDescription(entry.description);
    setAmount((entry.paid_cents / 100).toFixed(currencyDecimals(entry.currency)));
    setCategory(entry.category);
    setPicked(true); // it's what you used last time; don't swap in a guess
    setSuggested(null);
    if (entry.account_id === null || accounts.some((a) => a.id === entry.account_id)) setAccountChoice(entry.account_id);
    setMessage(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const amountToSave = resolveAmount(amount, currencyDecimals(currency)); // "18.40+15%" -> "21.16"
      if (repeat) {
        const rule = await api.addRecurring({
          kind, description, amount: amountToSave, category, frequency: repeat, start_on: date, account_id: accountId,
        });
        const added = rule.created ? `Added ${rule.created} so far. ` : "";
        setMessage({
          text: `Repeats ${frequencyText(rule.frequency)}. ${added}Next on ${dateLabel(rule.next_due)}.`,
          error: false,
        });
        setRepeat("");
        setDate(todayIso());
      } else {
        const saved = await api.addTransaction({
          kind, description, amount: amountToSave, category, occurred_on: date, account_id: accountId,
        });
        setMessage({ text: `Saved ${moneyIn(saved.paid_cents, saved.currency)} for ${saved.description}.`, error: false });
      }
      setDescription("");
      setAmount("");
      rememberAccount(accountId);
      setAccountChoice(undefined);
      setPicked(false); // the next description gets a fresh suggestion
      setSuggested(null);
      onSaved();
    } catch (error) {
      setMessage({ text: (error as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="form" onSubmit={submit}>
      {!description && !!frequent.data?.length && (
        <div className="quick-adds">
          <span className="quick-adds-label">Add again</span>
          <div className="chips">
            {frequent.data.map((entry) => (
              <button key={entry.description} type="button" className="chip quick-add" onClick={() => fillFrom(entry)}
                title={`${entry.category} · added ${entry.uses} times lately`}>
                {entry.description}
                <span className="num">{moneyIn(entry.paid_cents, entry.currency)}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <label className="field">
        <span>Description</span>
        <input
          type="text"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={kind === "expense" ? "e.g. Groceries at Safeway" : "e.g. Paycheck"}
          required
        />
      </label>
      <div className="field-row">
        <AmountField value={amount} onChange={setAmount} currency={currency} required />
        <label className="field">
          <span>{repeat ? "First date" : "Date"}</span>
          <DateInput value={date} max={repeat ? oneYearFromToday() : todayIso()} onChange={setDate} />
        </label>
      </div>
      <label className="field">
        <span>Repeat</span>
        <select
          value={repeat}
          onChange={(e) => {
            const next = e.target.value as Frequency | "";
            setRepeat(next);
            // A one-off can't be in the future; snap back if switching off repeat.
            if (!next && date > todayIso()) setDate(todayIso());
          }}
        >
          <option value="">Doesn't repeat</option>
          {FREQUENCIES.map((f) => (
            <option key={f.value} value={f.value}>{f.label}</option>
          ))}
        </select>
        {repeat && (
          <span className="hint">
            Added automatically {frequencyText(repeat)} from the first date. If that date is in the past,
            the payments since then are filled in too.
          </span>
        )}
      </label>
      <label className="field">
        <span>Category</span>
        <input type="text" list={listId} value={category} onChange={(e) => chooseCategory(e.target.value)} placeholder="Pick or type a new one" required />
        {suggested && category && (
          <span className="hint suggested">
            ✨ Filled in from {suggested.count} past{" "}
            {suggested.match === "same" ? `“${description.trim()}”` : "similar"} transaction{suggested.count === 1 ? "" : "s"}
          </span>
        )}
        <datalist id={listId}>
          {categories.data?.map((c) => <option key={c} value={c} />)}
        </datalist>
      </label>
      {!!categories.data?.length && (
        <div className="chips" aria-label="Recent categories">
          {categories.data.slice(0, 8).map((c) => (
            <button key={c} type="button" className="chip" onClick={() => chooseCategory(c)}>
              {c}
            </button>
          ))}
        </div>
      )}
      <AccountField
        kind={kind}
        accounts={accounts}
        value={accountId}
        onChange={setAccountChoice}
        hint={
          accountChoice === undefined && covered
            ? "Someone else covers this category, so it doesn't come out of your accounts."
            : undefined
        }
      />
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <button className="btn btn-primary" type="submit" disabled={busy}>
          {busy ? "Saving…" : repeat ? `Add recurring ${kind}` : `Add ${kind}`}
        </button>
        {message && <span className={`message ${message.error ? "error" : "success"}`}>{message.text}</span>}
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------ transfer between your accounts
   Not spending or income: it only moves money between two balances. Between
   currencies, "received" is prefilled at today's rate by the server if left
   blank -- type what your bank actually gave you when you know it. */

function TransferForm({ onSaved, version }: { onSaved: () => void; version: number }) {
  const accounts = useCashAccounts(version);
  const [from, setFrom] = useState<number | null>(null);
  const [to, setTo] = useState<number | null>(null);
  const [amount, setAmount] = useState("");
  const [received, setReceived] = useState("");
  const [date, setDate] = useState(todayIso());
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  if (accounts.length < 2) {
    return <p className="hint" style={{ margin: 0 }}>Add at least two cash accounts on the Holdings page to move money between them.</p>;
  }
  const source = accounts.find((a) => a.id === (from ?? accounts[0].id))!;
  const target = accounts.find((a) => a.id === (to ?? accounts.find((a) => a.id !== source.id)!.id))!;
  const converting = source.currency !== target.currency;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const saved = await api.addTransfer({
        from_account_id: source.id, to_account_id: target.id, amount: resolveAmount(amount, currencyDecimals(source.currency)),
        received: converting && received.trim() ? resolveAmount(received, currencyDecimals(target.currency)) : undefined,
        occurred_on: date, note,
      });
      setMessage({
        text: `Moved ${moneyIn(saved.from_cents, saved.from_currency)} to ${saved.to_name}` +
          (converting ? ` (${moneyIn(saved.to_cents, saved.to_currency)} received).` : "."),
        error: false,
      });
      setAmount("");
      setReceived("");
      setNote("");
      onSaved();
    } catch (error) {
      setMessage({ text: (error as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  }

  const pick = (value: number, set: (id: number) => void) => (
    <select value={value} onChange={(e) => set(Number(e.target.value))}>
      {accounts.map((a) => (
        <option key={a.id} value={a.id}>{accountLabel(a)}</option>
      ))}
    </select>
  );

  return (
    <form className="form" onSubmit={submit}>
      <div className="field-row">
        <label className="field"><span>From</span>{pick(source.id, setFrom)}</label>
        <label className="field"><span>To</span>{pick(target.id, setTo)}</label>
      </div>
      <div className="field-row">
        <AmountField label="Amount sent" value={amount} onChange={setAmount} currency={source.currency} required />
        {converting ? (
          <label className="field">
            <span>Amount received</span>
            <div className="money-input">
              <i>{currencySymbol(target.currency)}</i>
              <input type="text" inputMode="decimal" value={received} onChange={(e) => setReceived(e.target.value)} placeholder="today's rate" />
            </div>
          </label>
        ) : (
          <label className="field">
            <span>Date</span>
            <DateInput value={date} onChange={setDate} />
          </label>
        )}
      </div>
      {converting && (
        <label className="field">
          <span>Date</span>
          <DateInput value={date} onChange={setDate} />
        </label>
      )}
      <label className="field">
        <span>Note (optional)</span>
        <input type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder={converting ? "e.g. Wise" : "e.g. to savings"} maxLength={200} />
      </label>
      <p className="hint" style={{ margin: 0 }}>
        Transfers move money between your own accounts. They change both balances but never count as spending or income.
      </p>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <button className="btn btn-primary" type="submit" disabled={busy || source.id === target.id}>
          {busy ? "Saving…" : "Move money"}
        </button>
        {message && <span className={`message ${message.error ? "error" : "success"}`}>{message.text}</span>}
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------ add a holding */

/* A credit card is added as a cash account whose balance is what you owe, so
   it gets its own choice here (after Cash) rather than an asset type. */
const HOLDING_CHOICES: { type: AssetType | "card"; label: string; hint: string }[] = [
  ASSET_TYPES[0],
  { type: "card", label: "Card", hint: "A credit card: what you owe on it, and the cash back it gives you" },
  ...ASSET_TYPES.slice(1),
];

export function HoldingForm({ onSaved }: { onSaved: () => void }) {
  const [type, setType] = useState<AssetType | "card">("cash");
  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [quantity, setQuantity] = useState("");
  const [value, setValue] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [cashback, setCashback] = useState("");
  const [dueDay, setDueDay] = useState("");
  const [boughtOn, setBoughtOn] = useState("");
  const [avgPrice, setAvgPrice] = useState("");
  const [quote, setQuote] = useState<{ quote?: Quote; error?: string; symbol: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  const card = type === "card";
  const priced = type === "stock" || type === "crypto" || type === "gold";
  const needsSymbol = type === "stock" || type === "crypto";
  const meta = HOLDING_CHOICES.find((a) => a.type === type)!;

  async function checkSymbol() {
    const s = symbol.trim().toUpperCase();
    if (!s || quote?.symbol === s) return;
    setQuote({ symbol: s });
    try {
      setQuote({ symbol: s, quote: await api.quote(s) });
    } catch (error) {
      setQuote({ symbol: s, error: (error as Error).message });
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const qty = Number(quantity.replace(/,/g, ""));
      const saved = await api.addHolding({
        asset_type: card ? "cash" : type,
        name: name || undefined,
        symbol: needsSymbol ? symbol : undefined,
        quantity: priced ? qty : undefined,
        value: priced ? undefined : value,
        currency: type === "cash" ? currency : undefined,
        bought_on: priced && boughtOn ? boughtOn : undefined,
        avg_price: priced && avgPrice.trim() ? avgPrice : undefined,
        ...(card ? {
          is_card: true, cashback_pct: cashback.trim() || undefined, due_day: dueDay.trim() ? Number(dueDay) : undefined,
        } : {}),
      });
      setMessage({ text: `Added ${saved.name}.`, error: false });
      setName("");
      setSymbol("");
      setQuantity("");
      setValue("");
      setCashback("");
      setDueDay("");
      setBoughtOn("");
      setAvgPrice("");
      setQuote(null);
      onSaved();
    } catch (error) {
      setMessage({ text: (error as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="form" onSubmit={submit}>
      <div className="segmented" role="group" aria-label="Asset type">
        {HOLDING_CHOICES.map((a) => (
          <button
            key={a.type}
            type="button"
            aria-pressed={type === a.type}
            onClick={() => {
              setType(a.type);
              setMessage(null);
            }}
          >
            {a.label}
          </button>
        ))}
      </div>
      <p className="hint" style={{ margin: 0 }}>{meta.hint}</p>

      {needsSymbol && (
        <label className="field">
          <span>Symbol</span>
          <input
            type="text"
            value={symbol}
            onChange={(e) => setSymbol(e.target.value)}
            onBlur={checkSymbol}
            placeholder={type === "crypto" ? "BTC-USD" : "AAPL"}
            autoCapitalize="characters"
            required
          />
          {quote && (
            <span className={`message ${quote.error ? "error" : ""}`}>
              {quote.error
                ? quote.error
                : quote.quote
                  ? `${quote.quote.symbol} is at ${quote.quote.price.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${quote.quote.currency}`
                  : "Looking up…"}
            </span>
          )}
        </label>
      )}

      <div className="field-row">
        {type !== "gold" && (
          <label className="field">
            <span>{priced ? "Name (optional)" : "Name"}</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={type === "cash" ? "Checking" : card ? "My card" : type === "other" ? "Car" : symbol.toUpperCase() || "Apple"}
              required={!priced}
            />
          </label>
        )}
        {priced ? (
          <label className="field">
            <span>{type === "gold" ? "Troy ounces" : type === "crypto" ? "Amount owned" : "Shares"}</span>
            <input type="text" inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} placeholder="0" required />
          </label>
        ) : (
          <label className="field">
            <span>{type === "cash" ? "Balance today" : card ? "Owed today" : "Current value"}</span>
            <div className="money-input">
              <i>{currencySymbol(type === "cash" ? currency : "USD")}</i>
              <input type="text" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="0.00" required />
            </div>
          </label>
        )}
      </div>
      {priced && (
        <div className="field-row">
          <label className="field">
            <span>Bought on (optional)</span>
            <DateInput value={boughtOn} onChange={setBoughtOn} />
          </label>
          <label className="field">
            <span>Price paid {type === "gold" ? "per oz" : type === "crypto" ? "per coin" : "per share"} (optional)</span>
            <div className="money-input">
              <i>$</i>
              <input type="text" inputMode="decimal" value={avgPrice} onChange={(e) => setAvgPrice(e.target.value)} placeholder="average" />
            </div>
          </label>
        </div>
      )}
      {priced && (
        <p className="hint" style={{ margin: 0 }}>
          With these, the app shows how much it's gained since you bought it, and over any period.
        </p>
      )}
      {type === "cash" && (
        <label className="field">
          <span>Currency</span>
          <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {CURRENCY_CHOICES.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
          </select>
        </label>
      )}
      {type === "cash" && (
        <p className="hint" style={{ margin: 0 }}>
          Enter what your bank shows today. Transactions you add from now on and mark as paid from (or into) this
          account keep the balance up to date.
        </p>
      )}
      {card && (
        <div className="field-row">
          <label className="field">
            <span>Cash back on every purchase</span>
            <div className="money-input percent-input">
              <input type="text" inputMode="decimal" value={cashback} onChange={(e) => setCashback(e.target.value)} placeholder="1.5" />
              <i>%</i>
            </div>
          </label>
          <DueDayField value={dueDay} onChange={setDueDay} />
        </div>
      )}
      {card && (
        <p className="hint" style={{ margin: 0 }}>
          Enter the current balance from your card's app. Purchases you add with this card under “Paid from” add to
          what you owe, and paying it off is a transfer from your bank. Then the app adds up the cash back you earn.
        </p>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <button className="btn btn-primary" type="submit" disabled={busy}>
          {busy ? "Adding…" : "Add holding"}
        </button>
        {message && <span className={`message ${message.error ? "error" : "success"}`}>{message.text}</span>}
      </div>
    </form>
  );
}

/** A card's payment due day of the month, for the reminder. Blank = no reminder. */
export function DueDayField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label className="field">
      <span>Payment due on day</span>
      <input type="number" inputMode="numeric" min={1} max={31} value={value} placeholder="e.g. 12"
        onChange={(e) => onChange(e.target.value)} />
      <span className="hint">You get a reminder when it's close. 31 means the month's last day.</span>
    </label>
  );
}
