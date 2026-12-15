import { useEffect, useState, type FormEvent } from "react";
import {
  api, BACKUP_DOWNLOAD_URL, CSV_EXPORT_URL, forgetSavedCopy, LOCKED_EVENT, type AiStatus, type OllamaCheck, type PaySchedule,
  type Settings as SettingsData,
} from "../api";
import { useCashAccounts } from "../components/AccountField";
import { currencySymbol, moneyIn } from "../format";
import { CsvImport } from "../components/CsvImport";
import { useAsync, type ThemeChoice } from "../hooks";

/** "4B" or "500M": under 7 billion parameters, reviews tend to just repeat the facts. */
function isSmall(size: string | undefined): boolean {
  const match = /^([\d.]+)\s*([BM])$/i.exec(size?.trim() ?? "");
  if (!match) return false;
  const billions = Number(match[1]) * (match[2].toUpperCase() === "M" ? 0.001 : 1);
  return billions < 7;
}

/** The settings behind each Ollama: your PC's, and the backup's. */
const OLLAMA_KEYS = {
  main: { url: "ai_url", model: "ai_model" },
  backup: { url: "ai_backup_url", model: "ai_backup_model" },
} as const;

/** One Ollama's address, whether it answers, and which of its models to use. */
function OllamaField({
  which, settings, check, checking, placeholder, offlineHint, onSaved, onCheck,
}: {
  which: keyof typeof OLLAMA_KEYS;
  settings: SettingsData;
  check: OllamaCheck | null | undefined; // undefined = not checked yet
  checking: boolean;
  placeholder: string;
  offlineHint: string;
  onSaved: (s: SettingsData) => void;
  onCheck: () => Promise<void>;
}) {
  const keys = OLLAMA_KEYS[which];
  const [url, setUrl] = useState(settings[keys.url]);
  const [error, setError] = useState<string | null>(null);

  async function save(body: Parameters<typeof api.saveSettings>[0]) {
    setError(null);
    try {
      const saved = await api.saveSettings(body);
      setUrl(saved[keys.url]);
      onSaved(saved);
      await onCheck();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function saveUrl(event: FormEvent) {
    event.preventDefault();
    save(which === "main" ? { ai_url: url } : { ai_backup_url: url });
  }

  return (
    <>
      <form className="inline-form" onSubmit={saveUrl}>
        <input type="text" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={placeholder}
          aria-label={which === "main" ? "Ollama address" : "Backup Ollama address"} />
        <button className="btn" type="submit">Save &amp; test</button>
      </form>
      {error && <span className="message error">{error}</span>}
      {checking && settings[keys.url] && <span className="subtle">Checking…</span>}
      {!checking && check && (
        check.reachable ? (
          <>
            <span className="ai-status online">● Connected to {check.url}</span>
            {check.models.length > 0 && (
              <label className="field" style={{ maxWidth: 360 }}>
                <span>Model</span>
                <select value={check.model ?? ""}
                  onChange={(e) => save(which === "main" ? { ai_model: e.target.value } : { ai_backup_model: e.target.value })}>
                  {check.models.map((m) => (
                    <option key={m} value={m}>{m}{check.sizes?.[m] ? ` · ${check.sizes[m]}` : ""}</option>
                  ))}
                </select>
                <span className="hint">
                  {isSmall(check.sizes?.[check.model ?? ""])
                    ? "This is a small model: it tends to repeat your numbers back instead of reviewing them. Pick one of 7B or more if you can."
                    : "Unless you pick one, the biggest installed model is used."}
                </span>
              </label>
            )}
          </>
        ) : (
          <span className="ai-status offline">
            ● Can't reach {check.url}. {offlineHint}{" "}
            <button className="btn-link" type="button" onClick={onCheck}>Try again</button>
          </span>
        )
      )}
    </>
  );
}

/** Where the AI analyst lives: Ollama on your PC, and optionally a backup for when the PC is off. */
function AiSettings({ settings, onSaved }: { settings: SettingsData; onSaved: (s: SettingsData) => void }) {
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function check() {
    setChecking(true);
    try {
      setStatus(await api.aiStatus());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setChecking(false);
    }
  }

  useEffect(() => {
    if (settings.ai_url || settings.ai_backup_url) check();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const shared = { settings, checking, onSaved, onCheck: check };
  return (
    <section className="setting-row">
      <h3>AI analyst</h3>
      <span className="hint">
        Reviews are written by Ollama on your own PC, reached over Tailscale. Enter the PC's Tailscale address,
        e.g. <code>http://100.101.102.103:11434</code>. Leave it blank to turn the AI off.
      </span>
      <OllamaField which="main" check={status?.main} placeholder="http://100.x.y.z:11434"
        offlineHint="Is the PC on, with Ollama and Tailscale running?" {...shared} />
      {error && <span className="message error">{error}</span>}
      <h4 className="setting-subhead">Backup for when the PC is off</h4>
      <span className="hint">
        When your PC doesn't answer, the AI uses this Ollama instead. It starts as Ollama on the computer running
        this app (<code>http://localhost:11434</code>); clear it to have no backup. A smaller model writes simpler
        answers, but the numbers still come from the app's own math. To answer questions, the model needs
        tool support (qwen3 does; llama3 doesn't).
      </span>
      <OllamaField which="backup" check={status?.backup} placeholder="http://localhost:11434"
        offlineHint="Is Ollama running on it?" {...shared} />
    </section>
  );
}

/** Automatic backups: when the last one ran, back up now, or download a copy. */
function BackupSettings() {
  const [refresh, setRefresh] = useState(0);
  const list = useAsync(api.backups, [refresh]);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  async function backupNow() {
    setBusy(true);
    try {
      const made = await api.backupNow();
      setMessage({ text: `Backed up as ${made.name}.`, error: false });
      setRefresh((r) => r + 1);
    } catch (e) {
      setMessage({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  }

  const latest = list.data?.backups[0];
  return (
    <section className="setting-row">
      <h3>Backups</h3>
      <span className="hint">
        Your data is backed up automatically once a day, and before every import or restore. The last 30 daily
        backups are kept. These copies are on this Mac, so also keep one somewhere else (an external drive, or
        Download a copy).
      </span>
      {list.data && (
        <span className="subtle">
          {latest
            ? `Last backup: ${new Date(latest.created).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} · ${list.data.backups.length} saved`
            : "No backups yet."}
        </span>
      )}
      {list.data && <code className="path">{list.data.location}</code>}
      <div className="inline-form">
        <button className="btn" type="button" onClick={backupNow} disabled={busy}>Back up now</button>
        <a className="btn" href={BACKUP_DOWNLOAD_URL} download>Download a copy</a>
      </div>
      {message && <span className={`message ${message.error ? "error" : "success"}`}>{message.text}</span>}
      <span className="hint">
        To restore one, run on the Mac: <code>.venv/bin/python main.py --restore-backup finance-YYYY-MM-DD.db</code>.
        Your current data is backed up first, so restoring can't lose anything.
      </span>
    </section>
  );
}

/** Change the passcode, or lock this device now. */
function PasscodeSettings() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const digitsOnly = (value: string) => value.replace(/[^0-9]/g, "").slice(0, 6);

  async function change(event: FormEvent) {
    event.preventDefault();
    if (next !== confirm) {
      setMessage({ text: "The new passcodes don't match.", error: true });
      return;
    }
    setBusy(true);
    try {
      const result = await api.changePasscode(current, next);
      const others = result.signed_out_devices;
      setMessage({
        text: `Passcode changed.${others ? ` Signed out ${others} other device${others === 1 ? "" : "s"}.` : ""}`,
        error: false,
      });
      setCurrent("");
      setNext("");
      setConfirm("");
    } catch (e) {
      setMessage({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  }

  async function lockNow() {
    await api.logout().catch(() => {});
    forgetSavedCopy(); // the copy kept for when the Mac sleeps
    window.dispatchEvent(new Event(LOCKED_EVENT));
  }

  const passcodeField = (label: string, value: string, set: (v: string) => void, autoComplete: string) => (
    <label className="field">
      <span>{label}</span>
      <input
        type="password"
        inputMode="numeric"
        autoComplete={autoComplete}
        maxLength={6}
        value={value}
        onChange={(e) => set(digitsOnly(e.target.value))}
        required
        minLength={6}
      />
    </label>
  );

  return (
    <section className="setting-row">
      <h3>Passcode</h3>
      <span className="hint">
        Each device asks for your 6-digit passcode, then stays signed in for 30 days. Forgot it? On the Mac, run{" "}
        <code>.venv/bin/python main.py --reset-passcode</code> and you'll choose a new one.
      </span>
      <form className="form" onSubmit={change} style={{ maxWidth: 420 }}>
        {passcodeField("Current passcode", current, setCurrent, "current-password")}
        <div className="field-row">
          {passcodeField("New passcode", next, setNext, "new-password")}
          {passcodeField("Confirm new", confirm, setConfirm, "new-password")}
        </div>
        <div className="inline-form">
          <button className="btn" type="submit" disabled={busy || current.length < 6 || next.length < 6}>
            Change passcode
          </button>
          <button className="btn btn-danger" type="button" onClick={lockNow}>Lock now</button>
        </div>
        {message && <span className={`message ${message.error ? "error" : "success"}`}>{message.text}</span>}
        <span className="hint">Changing it signs out your other devices.</span>
      </form>
    </section>
  );
}

/** Categories someone else pays for, so the AI doesn't suggest cutting them. */
function CoveredSettings({ settings, onSaved }: { settings: SettingsData; onSaved: (s: SettingsData) => void }) {
  const categories = useAsync(() => api.categories("expense"), []);
  const incomeCategories = useAsync(() => api.categories("income"), []);
  const paidBy = new Set(settings.covered_income_categories);
  const [note, setNote] = useState(settings.covered_note);
  const [error, setError] = useState<string | null>(null);
  const covered = new Set(settings.covered_categories);

  async function save(patch: Partial<Pick<SettingsData, "covered_categories" | "covered_note" | "covered_income_categories">>) {
    setError(null);
    try {
      onSaved(await api.saveSettings(patch));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function toggle(name: string) {
    const next = new Set(covered);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    save({ covered_categories: [...next] });
  }

  function toggleIncome(name: string) {
    const next = new Set(paidBy);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    save({ covered_income_categories: [...next] });
  }

  return (
    <section className="setting-row">
      <h3>Covered by someone else</h3>
      <span className="hint">
        Pick expenses you don't pay for yourself, like rent a family member pays or costs an employer reimburses. They still count in your
        totals, but the AI won't suggest cutting them and judges your month on the spending you control.
      </span>
      {categories.data?.length ? (
        <div className="toggle-list" role="group" aria-label="Covered categories">
          {categories.data.map((name) => (
            <label key={name} className={`toggle ${covered.has(name) ? "on" : ""}`}>
              <input type="checkbox" checked={covered.has(name)} onChange={() => toggle(name)} />
              {name}
            </label>
          ))}
        </div>
      ) : (
        <span className="subtle">Your categories will show up here once you've added some transactions.</span>
      )}
      <h4 className="setting-subhead">Money that pays for them</h4>
      <span className="hint">
        If someone sends you money for these (say, your parents send money for tuition and rent), tick the income
        category it's under. The savings check then doesn't count it as income you earned. Instead it subtracts the
        covered costs from it, and anything left is counted once as yours, not as monthly income.
      </span>
      {incomeCategories.data?.length ? (
        <div className="toggle-list" role="group" aria-label="Income that pays for covered costs">
          {incomeCategories.data.map((name) => (
            <label key={name} className={`toggle ${paidBy.has(name) ? "on" : ""}`}>
              <input type="checkbox" checked={paidBy.has(name)} onChange={() => toggleIncome(name)} />
              {name}
            </label>
          ))}
        </div>
      ) : (
        <span className="subtle">Your income categories will show up here once you've recorded some income.</span>
      )}
      <label className="field" style={{ maxWidth: 380 }}>
        <span>Who covers them?</span>
        <input
          type="text"
          value={note}
          placeholder="Family pays for these"
          maxLength={120}
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => note !== settings.covered_note && save({ covered_note: note })}
        />
      </label>
      {error && <span className="message error">{error}</span>}
    </section>
  );
}

const THEMES: { value: ThemeChoice; label: string }[] = [
  { value: "system", label: "Match system" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** How often you're paid, as reports.PAY_SCHEDULES on the server. */
const PAY_SCHEDULES: { value: PaySchedule; label: string }[] = [
  { value: "biweekly", label: "Every two weeks" },
  { value: "semimonthly", label: "Twice a month" },
  { value: "weekly", label: "Every week" },
  { value: "monthly", label: "Once a month" },
];

/** Social Security (6.2%) and Medicare (1.45%): taken out of most US paychecks. */
const FICA_PCT = 7.65;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Your pay, for the AI savings check: per hour, hours a week, and roughly how much tax comes out. */
function PaySettings({ settings, onSaved }: { settings: SettingsData; onSaved: (s: SettingsData) => void }) {
  const income = settings.income;
  const currency = income.hourly_cents ? income.currency : settings.display_currency;
  const whole = currency === "TWD" || currency === "JPY" || currency === "KRW";
  const [hourly, setHourly] = useState(income.hourly_cents ? (income.hourly_cents / 100).toFixed(whole ? 0 : 2) : "");
  const [hours, setHours] = useState(income.hours_per_week ? String(income.hours_per_week) : "");
  // What's taken out is saved as one %, shown here as two parts: Social Security and Medicare
  // (unless you're exempt), and everything else. If you've never said, a total of at least
  // 7.65% most likely includes them.
  const withheld = income.fica_exempt === null
    ? income.tax_pct === 0 || income.tax_pct >= FICA_PCT
    : !income.fica_exempt;
  const startOther = withheld ? Math.max(0, round2(income.tax_pct - FICA_PCT)) : income.tax_pct;
  const [other, setOther] = useState(startOther ? String(startOther) : "");
  const [ficaExempt, setFicaExempt] = useState(!withheld);
  const total = round2(Number(other || 0) + (ficaExempt ? 0 : FICA_PCT));
  const [schedule, setSchedule] = useState<PaySchedule | "">(income.pay_schedule ?? "");
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    setMessage(null);
    try {
      onSaved(await api.saveSettings({
        income_hourly: hourly.trim(),
        income_currency: currency,
        income_hours_per_week: Number(hours || 0),
        income_tax_pct: total,
        income_fica_exempt: ficaExempt,
        income_pay_schedule: schedule,
      }));
      setMessage({ text: "Saved.", error: false });
    } catch (e) {
      setMessage({ text: (e as Error).message, error: true });
    }
  }

  return (
    <section className="setting-row">
      <h3>Your pay</h3>
      <span className="hint">
        Used by the AI savings check on the Home screen, to work out what you can save and what each goal costs in
        hours of work. It's only stored in your own database.
      </span>
      <form className="form" onSubmit={save} style={{ maxWidth: 420 }}>
        <div className="field-row">
          <label className="field">
            <span>Pay per hour</span>
            <div className="money-input">
              <i>{currencySymbol(currency)}</i>
              <input type="text" inputMode="decimal" value={hourly} onChange={(e) => setHourly(e.target.value)} placeholder="e.g. 18.50" />
            </div>
          </label>
          <label className="field">
            <span>Hours a week, normally</span>
            <input type="number" inputMode="decimal" min={0} max={100} step="0.5" value={hours} onChange={(e) => setHours(e.target.value)} placeholder="e.g. 20" />
          </label>
        </div>
        <label className="field">
          <span>How often you're paid</span>
          <select value={schedule} onChange={(e) => setSchedule(e.target.value as PaySchedule | "")}>
            <option value="">Not set (think in months)</option>
            {PAY_SCHEDULES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
          <span className="hint">
            With this set, the AI plans per paycheck: what's left over from each one and what each goal needs from it.
            Paid every two weeks, two months a year have three paychecks, so months aren't a steady measure.
          </span>
        </label>
        <div className="field-row">
          <label className="field">
            <span>Income tax and other (%)</span>
            <input type="number" inputMode="decimal" min={0} max={ficaExempt ? 60 : 60 - FICA_PCT} step="any"
                   value={other} onChange={(e) => setOther(e.target.value)} placeholder="e.g. 12" />
          </label>
          <label className="field">
            <span>Social Security & Medicare</span>
            <select value={ficaExempt ? "exempt" : "taken"} onChange={(e) => setFicaExempt(e.target.value === "exempt")}>
              <option value="taken">Taken out: {FICA_PCT}%</option>
              <option value="exempt">Exempt: 0%</option>
            </select>
          </label>
        </div>
        <span className="hint">
          {total > 0 && <>About {total}% of your pay comes out in all. </>}
          Your payslip lists each deduction: federal income tax and any state taxes or programs go in the first box.
          Some workers are exempt from Social Security and Medicare, like nonresident students on an F-1 or J-1 visa.
        </span>
        {income.monthly_cents && (
          <span className="hint">
            About {moneyIn(income.monthly_cents, income.currency)} a month take-home (hourly × hours × 52 weeks ÷ 12, minus tax)
            {income.per_paycheck_cents ? <>, or {moneyIn(income.per_paycheck_cents, income.currency)} per paycheck</> : null}.
          </span>
        )}
        <div className="inline-form" style={{ alignItems: "center" }}>
          <button className="btn" type="submit">Save</button>
          {message && <span className={`message ${message.error ? "error" : "success"}`}>{message.text}</span>}
        </div>
      </form>
    </section>
  );
}

/** Display currency (everything is converted at today's rate) and travel mode. */
function MoneySettings({ settings, onSaved }: { settings: SettingsData; onSaved: (s: SettingsData) => void }) {
  const accounts = useCashAccounts();
  const [error, setError] = useState<string | null>(null);
  async function save(body: Parameters<typeof api.saveSettings>[0]) {
    setError(null);
    try {
      onSaved(await api.saveSettings(body));
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <section className="setting-row">
      <h3>Money & travel</h3>
      <label className="field" style={{ maxWidth: 380 }}>
        <span>Show amounts in</span>
        <select value={settings.display_currency} onChange={(e) => save({ display_currency: e.target.value })}>
          {settings.currencies.map((c) => (
            <option key={c.code} value={c.code}>{c.code} ({c.symbol})</option>
          ))}
        </select>
      </label>
      <span className="hint">
        Totals and charts are converted at today's rate. Each transaction still shows what you actually paid, in the
        currency you paid it in.
      </span>
      <label className="field" style={{ maxWidth: 380 }}>
        <span>Travel mode</span>
        <select
          value={settings.travel_account_id ?? ""}
          onChange={(e) => save({ travel_account_id: e.target.value ? Number(e.target.value) : null })}
          disabled={!accounts.length}
        >
          <option value="">Off</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>On: new transactions go to {a.name} ({a.currency})</option>
          ))}
        </select>
      </label>
      <span className="hint">
        {accounts.length
          ? "While traveling, new transactions start out in this account (you can still pick another, like a US card). Trips count toward your normal spending."
          : "Add a cash account on the Holdings page to use travel mode."}
      </span>
      {error && <span className="message error">{error}</span>}
    </section>
  );
}

export function Settings({
  name,
  settings,
  onTheme,
  onRenamed,
  onSettings,
  onDataChanged,
}: {
  name: string;
  settings: SettingsData | undefined;
  onTheme: (theme: ThemeChoice) => void;
  onRenamed: () => void;
  onSettings: (settings: SettingsData) => void;
  onDataChanged: () => void;
}) {
  const [draftName, setDraftName] = useState(name);
  const [nameMessage, setNameMessage] = useState<{ text: string; error: boolean } | null>(null);

  async function rename(event: FormEvent) {
    event.preventDefault();
    try {
      await api.renameProfile(draftName);
      setNameMessage({ text: "Saved.", error: false });
      onRenamed();
    } catch (e) {
      setNameMessage({ text: (e as Error).message, error: true });
    }
  }

  return (
    <>
      <h1 className="page-title">Settings</h1>
      <div className="card settings">
        <section className="setting-row">
          <h3>Appearance</h3>
          <div className="segmented" role="group" aria-label="Theme">
            {THEMES.map((t) => (
              <button
                key={t.value}
                type="button"
                aria-pressed={(settings?.theme ?? "system") === t.value}
                onClick={() => onTheme(t.value)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <span className="hint">"Match system" follows your device's light or dark mode.</span>
        </section>

        <PasscodeSettings />

        <section className="setting-row">
          <h3>Your name</h3>
          <form className="inline-form" onSubmit={rename}>
            <input type="text" value={draftName} onChange={(e) => setDraftName(e.target.value)} required aria-label="Your name" />
            <button className="btn" type="submit" disabled={!draftName.trim() || draftName.trim() === name}>
              Save
            </button>
          </form>
          {nameMessage && <span className={`message ${nameMessage.error ? "error" : "success"}`}>{nameMessage.text}</span>}
        </section>

        {settings && <AiSettings settings={settings} onSaved={onSettings} />}
        {settings && <CoveredSettings settings={settings} onSaved={onSettings} />}
        {settings && <MoneySettings settings={settings} onSaved={onSettings} />}
        {settings && <PaySettings settings={settings} onSaved={onSettings} />}

        <CsvImport onImported={onDataChanged} />

        <BackupSettings />

        <section className="setting-row">
          <h3>Your data</h3>
          <span className="hint">
            Everything is stored in this one file. It's never sent to a bank or finance company. The AI runs on your
            own PC, and only ticker symbols (never amounts) go to the price service.
          </span>
          {settings && <code className="path">{settings.database}</code>}
          <div>
            <a className="btn btn-small" href={CSV_EXPORT_URL} download>Export transactions as CSV</a>
          </div>
        </section>
      </div>
    </>
  );
}
