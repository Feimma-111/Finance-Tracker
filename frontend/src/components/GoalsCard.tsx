import { useState, type FormEvent } from "react";
import { api, type AiStatus, type Goal, type SavingsCheck, type Transaction } from "../api";
import { currencySymbol, dateCompact, displayCurrency, money, moneyIn } from "../format";
import { useAsync, type AsyncState } from "../hooks";
import { useCashAccounts } from "./AccountField";
import { AiStatusLine, isOnline } from "./AiParts";
import { DateInput } from "./DateInput";
import { FollowUpChat } from "./FollowUpChat";
import { Sheet } from "./Sheet";

/* Savings goals ("Japan trip, $1,500 by June"), each with what it needs per
   month, plus the AI's savings check: from your pay, recorded income, the
   spending you control and your goals, how much you can save -- all the
   numbers worked out by the app, described by the model on your PC. */

export function GoalsCard({ version, onChanged, status }: { version: number; onChanged: () => void; status: AsyncState<AiStatus> }) {
  const goals = useAsync(api.goals, [version]);
  const [editing, setEditing] = useState<Goal | "new" | null>(null);
  const list = goals.data ?? [];

  return (
    <section className={`card ${goals.loading && goals.data ? "refreshing" : ""}`} style={{ marginTop: 16 }}>
      <div className="card-head">
        <h2 className="card-title">Savings goals</h2>
        <button className="btn btn-small card-action" type="button" onClick={() => setEditing("new")}>Add goal</button>
      </div>
      {goals.error && <p className="message error">{goals.error}</p>}
      {goals.data && !list.length && (
        <p className="hint" style={{ margin: 0 }}>
          Saving for something, like a trip or a laptop? Add it with an amount and a date, and you'll see how much to
          put aside each month.
        </p>
      )}
      {list.length > 0 && (
        <ul className="goal-list">
          {list.map((goal) => (
            <GoalRow key={goal.id} goal={goal} onEdit={() => setEditing(goal)} />
          ))}
        </ul>
      )}
      <SavingsCheckPanel status={status} hasGoals={list.length > 0} version={version} />
      {editing && (
        <GoalSheet
          goal={editing === "new" ? null : editing}
          version={version}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onChanged();
          }}
        />
      )}
    </section>
  );
}

function GoalRow({ goal, onEdit }: { goal: Goal; onEdit: () => void }) {
  const done = goal.left_cents === 0;
  const share = goal.share ?? 0;
  let plan: string;
  if (goal.target_cents === null) plan = `Couldn't get the ${goal.currency} exchange rate right now.`;
  else if (done) plan = "Reached. Nice work!";
  else if (!goal.target_date) plan = `${money(goal.left_cents ?? 0)} to go · no date set`;
  else if (goal.months_left !== null && goal.months_left <= 0) plan = `${money(goal.left_cents ?? 0)} to go · the date has passed`;
  else plan = `${money(goal.per_month_cents ?? 0)} a month to reach it by ${dateCompact(goal.target_date)}`;

  return (
    <li>
      <button type="button" className={`goal ${done ? "done" : ""}`} onClick={onEdit} aria-label={`Edit ${goal.name}`}>
        <span className="goal-icon" aria-hidden="true">{done ? "🎉" : "🎯"}</span>
        <span className="goal-main">
          <span className="goal-top">
            <strong>{goal.name}</strong>
            {goal.saved_cents !== null && goal.target_cents !== null && (
              <span className="num">
                {money(goal.saved_cents)} <span className="subtle">of {money(goal.target_cents)}</span>
              </span>
            )}
          </span>
          <span className="goal-track" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}
            aria-label={`${goal.name}: ${Math.round(share * 100)}% saved`}>
            <span className="goal-fill" style={{ width: `${share * 100}%` }} />
          </span>
          <span className="goal-bottom">
            <span>{plan}</span>
            <span className="subtle">{goal.account_name ? `In ${goal.account_name}` : "Set aside by hand"}</span>
          </span>
        </span>
      </button>
    </li>
  );
}

function GoalSheet({ goal, version, onClose, onSaved }: { goal: Goal | null; version: number; onClose: () => void; onSaved: () => void }) {
  const accounts = useCashAccounts(version);
  const currency = goal?.currency ?? displayCurrency();
  const whole = currency === "TWD" || currency === "JPY" || currency === "KRW";
  const amount = (cents: number) => (cents / 100).toFixed(whole ? 0 : 2);
  const [name, setName] = useState(goal?.name ?? "");
  const [target, setTarget] = useState(goal ? amount(goal.target_set_cents) : "");
  const [date, setDate] = useState(goal?.target_date ?? "");
  const [account, setAccount] = useState<number | null>(goal?.account_id ?? null);
  const [saved, setSaved] = useState(goal && !goal.account_id ? amount(goal.saved_set_cents) : "");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const body = { name, target, currency, target_date: date, account_id: account, saved: account === null ? saved : "" };
    try {
      if (goal) await api.updateGoal(goal.id, body);
      else await api.addGoal(body);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  async function remove() {
    if (!goal) return;
    setBusy(true);
    try {
      await api.deleteGoal(goal.id);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Sheet title={goal ? `Edit ${goal.name}` : "New savings goal"} onClose={onClose}>
      <form className="form" onSubmit={save}>
        <label className="field">
          <span>What for</span>
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Japan trip" required maxLength={80} />
        </label>
        <div className="field-row">
          <label className="field">
            <span>Amount</span>
            <div className="money-input">
              <i>{currencySymbol(currency)}</i>
              <input type="text" inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="0" required />
            </div>
          </label>
          <label className="field">
            <span>By (optional)</span>
            <DateInput value={date} onChange={setDate} min={new Date().toISOString().slice(0, 10)} max="2100-12-31" />
          </label>
        </div>
        <label className="field">
          <span>Progress comes from</span>
          <select value={account ?? ""} onChange={(e) => setAccount(e.target.value ? Number(e.target.value) : null)}>
            <option value="">An amount I enter</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>The balance of {a.name}</option>
            ))}
          </select>
          <span className="hint">
            {account === null
              ? "Update it whenever you put more aside."
              : "A savings account just for this works best: its balance is your progress."}
          </span>
        </label>
        {account === null && (
          <label className="field">
            <span>Saved so far</span>
            <div className="money-input">
              <i>{currencySymbol(currency)}</i>
              <input type="text" inputMode="decimal" value={saved} onChange={(e) => setSaved(e.target.value)} placeholder="0" />
            </div>
          </label>
        )}
        {error && <p className="message error" style={{ margin: 0 }}>{error}</p>}
        <button className="btn btn-primary" type="submit" disabled={busy}>{goal ? "Save" : "Add goal"}</button>
        {goal && (
          <div className="sheet-danger">
            {confirmRemove ? (
              <>
                <span className="subtle">Remove {goal.name}?</span>
                <button type="button" className="btn btn-small btn-danger" onClick={remove} disabled={busy}>Remove</button>
                <button type="button" className="btn btn-small" onClick={() => setConfirmRemove(false)}>Keep</button>
              </>
            ) : (
              <button type="button" className="btn-link danger-link" onClick={() => setConfirmRemove(true)}>Remove goal</button>
            )}
          </div>
        )}
      </form>
    </Sheet>
  );
}

/* ------------------------------------------------------------------ the AI's savings check */

const CHECK_KEY = "finance-tracker:savings-check";
const FOLLOW_UPS = ["How can I reach my goals sooner?", "How many hours do I work for my food spending?", "What if I worked 5 more hours a week?"];

function savedCheck(): SavingsCheck | null {
  try {
    return JSON.parse(sessionStorage.getItem(CHECK_KEY) ?? "null");
  } catch {
    return null;
  }
}

/** "Is this $19,980 in Family money for Rent and Tuition?" -- one tap marks it. */
function OneOffQuestion({ covered, onMarked }: { covered: string[]; onMarked: () => void }) {
  const deposits = useAsync(api.oneOffDeposits, []);
  const [dismissed, setDismissed] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem("finance-tracker:not-family") ?? "[]");
    } catch {
      return [];
    }
  });
  const [error, setError] = useState<string | null>(null);
  const byCategory = new Map<string, Transaction[]>();
  for (const t of deposits.data ?? []) {
    if (!dismissed.includes(t.category)) byCategory.set(t.category, [...(byCategory.get(t.category) ?? []), t]);
  }
  if (!covered.length || !byCategory.size) return null;

  async function yes(category: string) {
    setError(null);
    try {
      const settings = await api.settings();
      await api.saveSettings({ covered_income_categories: [...settings.covered_income_categories, category] });
      onMarked();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function no(category: string) {
    const next = [...dismissed, category];
    setDismissed(next);
    try {
      localStorage.setItem("finance-tracker:not-family", JSON.stringify(next));
    } catch {
      // ignore
    }
  }

  return (
    <>
      {[...byCategory].map(([category, items]) => {
        const total = items.reduce((sum, t) => sum + t.amount_cents, 0);
        const first = items[items.length - 1];
        return (
          <div key={category} className="notice one-off">
            <span>
              <strong>{money(total)}</strong> came in under “{category}”
              {items.length === 1 ? ` (${first.description}, ${dateCompact(first.occurred_on)})` : ` in ${items.length} big deposits`}.
              Is it money for {covered.join(" and ")}? If so, it isn't counted as money you can save.
            </span>
            <span className="one-off-actions">
              <button type="button" className="btn btn-small btn-primary" onClick={() => yes(category)}>Yes, it pays for them</button>
              <button type="button" className="btn btn-small" onClick={() => no(category)}>No, it's mine</button>
            </span>
          </div>
        );
      })}
      {error && <p className="message error" style={{ margin: 0 }}>{error}</p>}
    </>
  );
}

function SavingsCheckPanel({ status, hasGoals, version }: { status: AsyncState<AiStatus>; hasGoals: boolean; version: number }) {
  const [settingsVersion, setSettingsVersion] = useState(0);
  const settings = useAsync(api.settings, [settingsVersion]);
  const paycheck = useAsync(api.paycheck, [version]).data;
  const [result, setResult] = useState<SavingsCheck | null>(savedCheck);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const online = isOnline(status.data);
  const income = settings.data?.income;
  // Goals, pay, covered costs or transactions changed after this check was written?
  const changed = useAsync(api.aiChanged, [result?.created_at]);
  const outdated = !!(result && changed.data?.changed_at && Date.parse(changed.data.changed_at) > Date.parse(result.created_at));
  const unmarkedFamilyMoney = !!settings.data?.covered_categories.length && !settings.data.covered_income_categories.length;

  async function check() {
    setBusy(true);
    setError(null);
    try {
      const next = await api.savingsCheck();
      setResult(next);
      try {
        sessionStorage.setItem(CHECK_KEY, JSON.stringify(next));
      } catch {
        // storage blocked: it still shows until reload
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const section = (title: string, items: string[]) =>
    items.length > 0 && (
      <div>
        <h3 className="ai-heading">{title}</h3>
        <ul>{items.map((item, i) => <li key={i}>{item}</li>)}</ul>
      </div>
    );

  return (
    <div className="savings-check">
      <div className="activity-head">
        <strong>AI savings check</strong>
        {online && (
          <button className="btn btn-small btn-primary" type="button" onClick={check} disabled={busy}>
            {busy ? "Thinking…" : result ? "Check again" : "How much can I save?"}
          </button>
        )}
      </div>
      <AiStatusLine status={status} />
      {income && !income.hourly_cents && (
        <p className="hint" style={{ margin: 0 }}>
          Add your hourly pay in <a href="#/settings">Settings → Your pay</a> so the check can use it (and say what each
          goal costs in hours of work).
        </p>
      )}
      {income?.monthly_cents && (
        <p className="hint" style={{ margin: 0 }}>
          Using your pay: {moneyIn(income.hourly_cents ?? 0, income.currency)} an hour × {income.hours_per_week} hours a week,
          about {moneyIn(income.monthly_cents, income.currency)} a month take-home.
        </p>
      )}
      {paycheck && paycheck.days_until >= 0 && (
        <p className="hint" style={{ margin: 0 }}>
          Also using your next paycheck: {paycheck.estimated ? "about " : ""}{moneyIn(paycheck.total_cents, paycheck.currency)} on{" "}
          {dateCompact(paycheck.pay_on)}{paycheck.hours ? `, for ${paycheck.hours} hours of work` : ""}
          {paycheck.extra_cents > 0 ? `, with a one-time ${moneyIn(paycheck.extra_cents, paycheck.currency)}` : ""}.
        </p>
      )}
      <OneOffQuestion
        key={settingsVersion}
        covered={settings.data?.covered_categories ?? []}
        onMarked={() => setSettingsVersion((v) => v + 1)}
      />
      {unmarkedFamilyMoney && (
        <p className="hint" style={{ margin: 0 }}>
          Does someone send you money for your covered costs (like tuition or rent)? Tick that income in{" "}
          <a href="#/settings">Settings → Covered by someone else</a>, or it gets counted as money you can save.
        </p>
      )}
      {busy && <p className="hint" style={{ margin: 0 }}>Asking the model on your PC. This usually takes 5–30 seconds.</p>}
      {error && <p className="message error" style={{ margin: 0 }}>{error}</p>}
      {result ? (
        <div className={`ai-review ${busy ? "refreshing" : ""}`}>
          {outdated && (
            <div className="notice">
              <span>Your goals, pay, covered costs or transactions changed after this check, so it may not reflect them.</span>
              {online && <button className="btn btn-small" type="button" onClick={check} disabled={busy}>Check again</button>}
            </div>
          )}
          <p className="ai-headline">{result.review.headline}</p>
          <div className="grid grid-2 ai-columns">
            {section("What you can save", result.review.can_save)}
            {section(hasGoals ? "Your goals" : "Goals", result.review.goals)}
          </div>
          <div style={{ marginTop: 14 }}>{section("Ideas", result.review.ideas)}</div>
          <p className="subtle ai-meta">
            Written {new Date(result.created_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
            {" "}by {result.model}. AI can make mistakes, and this isn't financial advice.
          </p>
          <details className="table-view">
            <summary>What the AI was shown</summary>
            <pre className="ai-facts">{result.facts}</pre>
          </details>
          <FollowUpChat
            chatKey={`savings:${result.created_at}`}
            analysis={[result.review.headline, ...result.review.can_save, ...result.review.goals, "Ideas:", ...result.review.ideas].join("\n")}
            about={{ savings: true }}
            online={online}
            suggestions={FOLLOW_UPS}
          />
        </div>
      ) : (
        !busy && (
          <p className="hint" style={{ margin: 0 }}>
            The app works out what you typically earn, what you spend that's under your control, what's left over,
            and what each goal needs per month. Then the model says what you can realistically save.
          </p>
        )
      )}
    </div>
  );
}
