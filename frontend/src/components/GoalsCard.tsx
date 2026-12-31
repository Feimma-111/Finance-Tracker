import { useRef, useState, type CSSProperties, type FormEvent } from "react";
import { api, type AiStatus, type Goal, type PaySchedule, type SavingsCheck, type Transaction } from "../api";
import { currencySymbol, dateCompact, displayCurrency, money, moneyIn } from "../format";
import { useAsync, type AsyncState } from "../hooks";
import { BarFill, useFlipList } from "../motion";
import { useCashAccounts } from "./AccountField";
import { AiStatusLine, isOnline } from "./AiParts";
import { DateInput } from "./DateInput";
import { analysisText, FollowUpChat } from "./FollowUpChat";
import { GotGoalSheet } from "./GotGoalSheet";
import { Sheet } from "./Sheet";

/* Savings goals ("Japan trip, $1,500 by June"), in the order you rank them,
   each with what it needs per month, plus the AI's savings check: from your
   pay, recorded income, the spending you control and your goals, how much you
   can save -- all the numbers worked out by the app, described by the model
   on your PC. Money in an account fills the top goal first, then the next one
   using that account, so no dollar counts twice. "I got it" turns a goal into
   the expense it became (GotGoalSheet). */

/** Goal colors, by Google Calendar's names, in the order new goals get them (as in models.GOAL_COLORS). */
const GOAL_COLORS = [
  { id: "peacock", name: "Peacock" },
  { id: "tangerine", name: "Tangerine" },
  { id: "sage", name: "Sage" },
  { id: "grape", name: "Grape" },
  { id: "flamingo", name: "Flamingo" },
  { id: "blueberry", name: "Blueberry" },
  { id: "banana", name: "Banana" },
  { id: "basil", name: "Basil" },
];

const SCHEDULE_WORDS: Record<PaySchedule, string> = {
  biweekly: "every two weeks", semimonthly: "twice a month", weekly: "every week", monthly: "once a month",
};

/** Sets --goal for everything inside: the bar, the badge, the ladder part. */
const goalColor = (color: string) => ({ "--goal": `var(--goal-${color})` }) as CSSProperties;

/** What a new goal gets: the first color no goal has, else round again (the server does the same). */
function nextColor(goals: Goal[]): string {
  const free = GOAL_COLORS.find((c) => !goals.some((g) => g.color === c.id));
  return free ? free.id : GOAL_COLORS[goals.length % GOAL_COLORS.length].id;
}

export function GoalsCard({ version, onChanged, status }: { version: number; onChanged: () => void; status: AsyncState<AiStatus> }) {
  const goals = useAsync(api.goals, [version]);
  const [editing, setEditing] = useState<Goal | "new" | null>(null);
  const [getting, setGetting] = useState<Goal | null>(null);
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const list = goals.data ?? [];

  /** Swap a goal with the one above (-1) or below (+1) it. */
  async function move(index: number, step: -1 | 1) {
    const ids = list.map((g) => g.id);
    [ids[index], ids[index + step]] = [ids[index + step], ids[index]];
    setMoving(true);
    setMoveError(null);
    try {
      await api.rankGoals(ids);
      onChanged();
    } catch (e) {
      setMoveError((e as Error).message);
    } finally {
      setMoving(false);
    }
  }

  const rows = useRef<HTMLUListElement>(null);
  useFlipList(rows); // moving a goal up or down slides it there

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
      {list.length > 1 && <GoalLadder goals={list} />}
      {list.length > 0 && (
        <ul className="goal-list flip-list" ref={rows}>
          {list.map((goal, i) => (
            <GoalRow
              key={goal.id}
              goal={goal}
              onEdit={() => setEditing(goal)}
              onGot={() => setGetting(goal)}
              onUp={i > 0 ? () => move(i, -1) : undefined}
              onDown={i < list.length - 1 ? () => move(i, 1) : undefined}
              busy={moving}
            />
          ))}
        </ul>
      )}
      {moveError && <p className="message error" style={{ margin: 0 }}>{moveError}</p>}
      {list.length > 1 && (
        <p className="hint" style={{ margin: "0 0 4px" }}>
          Money in an account goes to your top goal first. Once that one is reached, the rest moves on to the next goal
          using the same account. Use the arrows to change the order.
        </p>
      )}
      <SavingsCheckPanel status={status} hasGoals={list.length > 0} version={version} />
      {editing && (
        <GoalSheet
          goal={editing === "new" ? null : editing}
          startColor={editing === "new" ? nextColor(list) : editing.color}
          version={version}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onChanged();
          }}
        />
      )}
      {getting && (
        <GotGoalSheet
          goal={getting}
          version={version}
          onClose={() => setGetting(null)}
          onSaved={() => {
            setGetting(null);
            onChanged();
          }}
        />
      )}
    </section>
  );
}

/** All your goals as one bar, in rank order: each part is as wide as the goal is big, and fills as it's saved. */
function GoalLadder({ goals }: { goals: Goal[] }) {
  const known = goals.filter((g) => g.target_cents !== null);
  const target = known.reduce((sum, g) => sum + (g.target_cents ?? 0), 0);
  const saved = known.reduce((sum, g) => sum + (g.saved_cents ?? 0), 0);
  const next = goals.find((g) => g.left_cents !== null && g.left_cents > 0);
  if (!target) return null;

  return (
    <div className="goal-ladder">
      <div className="goal-ladder-bar" role="img"
        aria-label={`${money(saved)} saved of ${money(target)} for all your goals`}>
        {known.map((g) => (
          <span key={g.id} className={`goal-step ${g.left_cents === 0 ? "done" : ""}`}
            style={{ ...goalColor(g.color), flexGrow: g.target_cents ?? 0 }}
            title={`#${g.rank} ${g.name}: ${money(g.saved_cents ?? 0)} of ${money(g.target_cents ?? 0)}`}>
            <BarFill className="goal-fill" share={g.share ?? 0} />
          </span>
        ))}
      </div>
      <div className="goal-bottom">
        <span><strong className="num">{money(saved)}</strong> <span className="subtle">of {money(target)} for all your goals</span></span>
        <span>{next ? <>Next up: <strong>{next.name}</strong>, {money(next.left_cents ?? 0)} to go</> : "All reached. Nice work!"}</span>
      </div>
    </div>
  );
}

const Chevron = ({ up }: { up: boolean }) => (
  <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
    <path d={up ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6"} fill="none" stroke="currentColor" strokeWidth="2.4"
      strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

function GoalRow({ goal, onEdit, onGot, onUp, onDown, busy }: {
  goal: Goal; onEdit: () => void; onGot: () => void; onUp?: () => void; onDown?: () => void; busy: boolean;
}) {
  const done = goal.left_cents === 0;
  const share = goal.share ?? 0;
  let plan: string;
  if (goal.target_cents === null) plan = `Couldn't get the ${goal.currency} exchange rate right now.`;
  else if (done) plan = "Reached. Nice work!";
  else if (!goal.target_date) plan = `${money(goal.left_cents ?? 0)} to go · no date set`;
  else if (goal.months_left !== null && goal.months_left <= 0) plan = `${money(goal.left_cents ?? 0)} to go · the date has passed`;
  else if (goal.per_paycheck_cents !== null && goal.paychecks_left) {
    // Paid every two weeks (say): per paycheck first, the way you'd actually set it aside.
    plan = `${money(goal.per_paycheck_cents)} a paycheck to reach it by ${dateCompact(goal.target_date)} ` +
      `(${goal.paychecks_left} paycheck${goal.paychecks_left === 1 ? "" : "s"}, ${money(goal.per_month_cents ?? 0)} a month)`;
  } else plan = `${money(goal.per_month_cents ?? 0)} a month to reach it by ${dateCompact(goal.target_date)}`;

  let source = "Set aside by hand";
  if (goal.account_name) source = goal.waiting_for ? `In ${goal.account_name}, after ${goal.waiting_for}` : `In ${goal.account_name}`;

  return (
    <li className="goal-item" style={goalColor(goal.color)} data-color={goal.color} data-flip={goal.id}>
      <button type="button" className={`goal ${done ? "done" : ""}`} onClick={onEdit}
        aria-label={`Edit ${goal.name}, number ${goal.rank}`}>
        <span className="goal-icon goal-rank num" aria-hidden="true">{goal.rank}</span>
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
            <BarFill className="goal-fill" share={share} />
          </span>
          <span className="goal-bottom">
            <span>{plan}</span>
            <span className="subtle">{source}</span>
          </span>
        </span>
      </button>
      <button type="button" className={`btn btn-small goal-got ${done ? "btn-primary" : ""}`} onClick={onGot}
        aria-label={`I got it: ${goal.name}`}>I got it</button>
      {(onUp || onDown) && (
        <span className="goal-move">
          <button type="button" className="goal-move-btn" onClick={onUp} disabled={!onUp || busy}
            aria-label={`Move ${goal.name} up`}><Chevron up /></button>
          <button type="button" className="goal-move-btn" onClick={onDown} disabled={!onDown || busy}
            aria-label={`Move ${goal.name} down`}><Chevron up={false} /></button>
        </span>
      )}
    </li>
  );
}

function GoalSheet({ goal, startColor, version, onClose, onSaved }: {
  goal: Goal | null; startColor: string; version: number; onClose: () => void; onSaved: () => void;
}) {
  const accounts = useCashAccounts(version).filter((a) => !a.is_card); // a card holds what you owe, not savings
  const currency = goal?.currency ?? displayCurrency();
  const whole = currency === "TWD" || currency === "JPY" || currency === "KRW";
  const amount = (cents: number) => (cents / 100).toFixed(whole ? 0 : 2);
  const [name, setName] = useState(goal?.name ?? "");
  const [target, setTarget] = useState(goal ? amount(goal.target_set_cents) : "");
  const [date, setDate] = useState(goal?.target_date ?? "");
  const [account, setAccount] = useState<number | null>(goal?.account_id ?? null);
  const [saved, setSaved] = useState(goal && !goal.account_id ? amount(goal.saved_set_cents) : "");
  const [color, setColor] = useState(startColor);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const body = { name, target, currency, target_date: date, account_id: account, saved: account === null ? saved : "", color };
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
        <div className="field">
          <span id="goal-color-label">Color</span>
          <div className="color-swatches" role="radiogroup" aria-labelledby="goal-color-label">
            {GOAL_COLORS.map((c) => (
              <button key={c.id} type="button" role="radio" aria-checked={color === c.id} aria-label={c.name} title={c.name}
                className={`color-swatch ${color === c.id ? "on" : ""}`} data-color={c.id} style={goalColor(c.id)}
                onClick={() => setColor(c.id)}>
                {color === c.id && (
                  <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="2.6"
                      strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
              </button>
            ))}
          </div>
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
              : "Its balance is your progress. If other goals use this account too, the higher-ranked one fills first, so no dollar counts twice."}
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
          about {moneyIn(income.monthly_cents, income.currency)} a month take-home
          {!!income.per_paycheck_cents && income.pay_schedule && (
            <>, {moneyIn(income.per_paycheck_cents, income.currency)} per paycheck {SCHEDULE_WORDS[income.pay_schedule]}</>
          )}.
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
      {busy && <p className="hint" style={{ margin: 0 }}>Asking the model. This usually takes 5–30 seconds.</p>}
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
            <summary>The facts behind this</summary>
            <pre className="ai-facts">{result.facts}</pre>
          </details>
          <FollowUpChat
            about={{
              kind: "savings", key: `savings:${result.created_at}`, title: "Savings check",
              analysis: analysisText(result.review.headline, [
                ["What you can save", result.review.can_save], [hasGoals ? "Your goals" : "Goals", result.review.goals],
                ["Ideas", result.review.ideas],
              ]),
              facts: result.facts, model: result.model,
            }}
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
