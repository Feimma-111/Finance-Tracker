import { useState, type FormEvent } from "react";
import { api, type CardDue, type Paycheck } from "../api";
import { currencySymbol, dateShort, FREQUENCIES, moneyIn, todayIso } from "../format";
import { pressRow, useAsync } from "../hooks";
import { CategoryIcon } from "../icons";
import { SkeletonRows } from "../motion";
import { CardDueRow, cardsDueSoon, PayDueSheet } from "./CardDue";
import { DateInput } from "./DateInput";
import { oneYearFromToday, TransactionForm } from "./forms";
import { Sheet } from "./Sheet";

const WINDOW_DAYS = 30;

function daysUntil(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  const [ty, tm, td] = todayIso().split("-").map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ty, tm - 1, td)) / 86_400_000);
}

function when(days: number): string {
  if (days <= 0) return "Today";
  if (days === 1) return "Tomorrow";
  return `In ${days} days`;
}

/** Currencies shown without cents (NT$, ¥, ₩). */
const WHOLE = ["TWD", "JPY", "KRW"];
/** 61240 -> "612.40", for a text field. */
const plain = (cents: number, currency: string) => (cents / 100).toFixed(WHOLE.includes(currency) ? 0 : 2);
const hoursText = (hours: number) => `${hours} hour${hours === 1 ? "" : "s"}`;
/** "612.40" or "1,000" -> cents, for a hint while you type (the server does the real parsing). */
const typedCents = (text: string) => {
  const value = Number(text.replace(/[,\s]/g, ""));
  return text.trim() && Number.isFinite(value) && value > 0 ? Math.round(value * 100) : null;
};

/** Your next paycheck (if you've added it), then recurring bills, paychecks and card payments due in
    the next 30 days (Rocket Money's "Upcoming"). */
export function Upcoming({ version, onChanged }: { version: number; onChanged: () => void }) {
  const rules = useAsync(api.recurring, [version]);
  const pay = useAsync(api.paycheck, [version]);
  const [editing, setEditing] = useState(false);
  const [recording, setRecording] = useState(false);
  const cards = useAsync(api.cardsDue, [version]);
  const [paying, setPaying] = useState<CardDue | null>(null);
  const bills = (rules.data ?? []).filter((r) => r.active && daysUntil(r.next_due) <= WINDOW_DAYS);
  // Bills and card payments together, soonest first.
  const due = [
    ...bills.map((rule) => ({ day: rule.next_due, rule, card: null })),
    ...cardsDueSoon(cards.data).map((card) => ({ day: card.next_due, rule: null, card })),
  ].sort((a, b) => a.day.localeCompare(b.day));
  const paycheck = pay.data ?? null;

  return (
    <>
      {!rules.data && !rules.error && <SkeletonRows rows={3} />}
      {(paycheck || due.length > 0) && (
        <ul className="upcoming">
          {paycheck && (
            <PaycheckRow paycheck={paycheck} onEdit={() => setEditing(true)} onRecord={() => setRecording(true)} />
          )}
          {due.map(({ rule, card }) => card ? (
            <CardDueRow key={`card-${card.card_id}`} card={card} onPay={() => setPaying(card)} />
          ) : rule && (
            <li key={rule.id}>
              <CategoryIcon category={rule.category} hint={rule.description} size={34} />
              <div className="tx-main">
                <span className="tx-name">{rule.description}</span>
                <span className="tx-sub" title={`Next on ${dateShort(rule.next_due)}`}>
                  {when(daysUntil(rule.next_due))} · {FREQUENCIES.find((f) => f.value === rule.frequency)?.label}
                </span>
              </div>
              <span className={`tx-amount num ${rule.kind === "income" ? "amount-income" : ""}`}>
                {rule.kind === "income" ? "+" : ""}{moneyIn(rule.amount_cents, rule.currency)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {rules.data && !due.length && (
        paycheck ? (
          <p className="hint" style={{ margin: "8px 0 0" }}>Nothing else due in the next 30 days.</p>
        ) : (
          <p className="hint" style={{ margin: 0 }}>
            Nothing due in the next 30 days. Choose a “Repeat” option when adding rent, subscriptions, or paychecks
            and they'll show up here.
          </p>
        )
      )}
      {pay.data === null && (
        <button type="button" className="btn btn-small add-paycheck" onClick={() => setEditing(true)}>
          + Add your next paycheck
        </button>
      )}
      {pay.error && <p className="message error" style={{ margin: "8px 0 0" }}>{pay.error}</p>}

      {paying && (
        <PayDueSheet
          card={paying}
          version={version}
          onClose={() => setPaying(null)}
          onSaved={() => {
            setPaying(null);
            onChanged();
          }}
        />
      )}
      {editing && (
        <PaycheckSheet
          current={paycheck}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            onChanged();
          }}
        />
      )}
      {recording && paycheck && (
        <Sheet title="Record your paycheck" onClose={() => setRecording(false)}>
          <p className="hint" style={{ margin: "0 0 12px" }}>
            {paycheck.extra_cents > 0 && (
              <>It includes the one-time {moneyIn(paycheck.extra_cents, paycheck.currency)}
                {paycheck.extra_note ? ` (${paycheck.extra_note})` : ""}. </>
            )}
            Change the amount if what came in is different. Once it's saved, the reminder goes away.
          </p>
          <TransactionForm
            version={version}
            start={{
              kind: "income",
              // Say what the extra was, so the AI can tell why this one is bigger.
              description: paycheck.extra_cents > 0 ? `Paycheck + ${paycheck.extra_note || "one-time amount"}` : "Paycheck",
              amount: plain(paycheck.total_cents, paycheck.currency),
              currency: paycheck.currency, date: paycheck.pay_on,
            }}
            onSaved={() => {
              // It's income now, so it's no longer on its way.
              api.clearPaycheck().catch(() => {}).finally(() => {
                setRecording(false);
                onChanged();
              });
            }}
          />
        </Sheet>
      )}
    </>
  );
}

/** Coming up: click to change it. On pay day or after: record it as income. */
function PaycheckRow({ paycheck: p, onEdit, onRecord }: { paycheck: Paycheck; onEdit: () => void; onRecord: () => void }) {
  const arrived = p.days_until <= 0;
  const details = [
    p.days_until < 0 ? `Was due ${dateShort(p.pay_on)}` : when(p.days_until),
    p.hours ? hoursText(p.hours) : null,
    p.estimated ? "estimated" : null,
    p.extra_cents > 0 ? `includes ${moneyIn(p.extra_cents, p.currency)} ${p.extra_note || "one-time"}` : null,
  ].filter(Boolean).join(" · ");

  return (
    <li
      className={`paycheck-row ${arrived ? "arrived" : "pressable"}`}
      {...(arrived ? {} : { ...pressRow(onEdit), "aria-label": "Change your next paycheck" })}
    >
      <CategoryIcon category="Paycheck" size={34} />
      <div className="tx-main">
        <span className="tx-name">Next paycheck</span>
        <span className="tx-sub" title={`Pay day ${dateShort(p.pay_on)}`}>{details}</span>
        {arrived && (
          <span className="paycheck-actions">
            <span className="subtle">Did it come in?</span>
            <button type="button" className="btn btn-small btn-primary" onClick={onRecord}>Record it</button>
            <button type="button" className="btn btn-small" onClick={onEdit}>Change</button>
          </span>
        )}
      </div>
      <span className="tx-amount num amount-income">
        {p.estimated ? "≈ " : ""}+{moneyIn(p.total_cents, p.currency)}
      </span>
    </li>
  );
}

/** Pay day, the hours it pays for, and the amount (or leave it blank to work it out from your hours). */
function PaycheckSheet({ current, onClose, onSaved }: { current: Paycheck | null; onClose: () => void; onSaved: () => void }) {
  const settings = useAsync(api.settings, []);
  const income = settings.data?.income;
  const currency = current?.currency ?? income?.currency ?? "USD";
  const [payOn, setPayOn] = useState(current && current.days_until >= 0 ? current.pay_on : "");
  const [hours, setHours] = useState(current?.hours ? String(current.hours) : "");
  const [amount, setAmount] = useState(current && !current.estimated ? plain(current.cents, currency) : "");
  const [extra, setExtra] = useState(current?.extra_cents ? plain(current.extra_cents, currency) : "");
  const [extraNote, setExtraNote] = useState(current?.extra_note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Your hourly pay, if it's in the same currency: hourly x hours, minus tax (the server does the same).
  const hourly = income?.currency === currency ? income.hourly_cents : null;
  const worked = Number(hours);
  const estimate = hourly && worked > 0 ? Math.round((hourly * worked * (100 - (income?.tax_pct ?? 0))) / 100) : null;
  // With a one-time amount: everything that comes in, so you can check it against the payslip.
  const pay = amount.trim() ? typedCents(amount) : estimate;
  const extraCents = typedCents(extra);
  const total = pay !== null && extraCents !== null ? pay + extraCents : null;

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.savePaycheck({
        pay_on: payOn, hours: hours.trim() ? worked : null, amount: amount.trim(),
        extra: extra.trim(), extra_note: extra.trim() ? extraNote.trim() : "",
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
      await api.clearPaycheck();
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  let amountHint: string;
  if (estimate !== null && hourly) {
    const tax = income?.tax_pct ? `, minus ${income.tax_pct}% tax` : "";
    amountHint = `Leave it blank to use about ${moneyIn(estimate, currency)} (${hoursText(worked)} × ${moneyIn(hourly, currency)}${tax}).`;
  } else if (hourly) {
    amountHint = "Leave it blank to work it out from your hours and hourly pay.";
  } else {
    amountHint = "Add your hourly pay in Settings → Your pay to have it worked out from your hours instead.";
  }

  return (
    <Sheet title={current ? "Your next paycheck" : "Add your next paycheck"} onClose={onClose}>
      <form className="form" onSubmit={save}>
        <label className="field">
          <span>Pay day</span>
          <DateInput value={payOn} min={todayIso()} max={oneYearFromToday()} onChange={setPayOn} required />
        </label>
        <div className="field-row">
          <label className="field">
            <span>Hours worked for it</span>
            <input type="number" inputMode="decimal" min={0} step="0.25" value={hours}
                   onChange={(e) => setHours(e.target.value)} placeholder="e.g. 38" />
          </label>
          <label className="field">
            <span>Take-home pay</span>
            <div className="money-input">
              <i>{currencySymbol(currency)}</i>
              <input type="text" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)}
                     placeholder={estimate !== null ? plain(estimate, currency) : "0.00"} />
            </div>
          </label>
        </div>
        <p className="hint" style={{ margin: 0 }}>
          Hours: the time this paycheck pays for. If the pay period isn't over yet, put what you'll have worked by the
          end. {amountHint}
        </p>
        <div className="field-row">
          <label className="field">
            <span>Plus a one-time amount</span>
            <div className="money-input">
              <i>{currencySymbol(currency)}</i>
              <input type="text" inputMode="decimal" value={extra} onChange={(e) => setExtra(e.target.value)}
                     placeholder="optional" />
            </div>
          </label>
          <label className="field">
            <span>What it is</span>
            <input type="text" value={extraNote} maxLength={60} onChange={(e) => setExtraNote(e.target.value)}
                   placeholder="e.g. Tax refund" disabled={!extra.trim()} />
          </label>
        </div>
        <p className="hint" style={{ margin: 0 }}>
          A refund, bonus or back pay that comes with this paycheck. It's added to what you'll get, but it isn't pay for
          your hours, so it's left out of your take-home per hour.
          {total !== null && <> In all: {amount.trim() ? "" : "about "}{moneyIn(total, currency)}.</>}
        </p>
        <p className="hint" style={{ margin: 0 }}>
          The AI uses this in the savings check and when you ask questions, until pay day. It isn't counted as income
          until you record it.
        </p>
        {error && <p className="message error" style={{ margin: 0 }}>{error}</p>}
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
          {current && (
            <button className="btn" type="button" onClick={remove} disabled={busy}>Remove</button>
          )}
        </div>
      </form>
    </Sheet>
  );
}
