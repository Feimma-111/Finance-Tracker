import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { api, LOCKED_EVENT, OFFLINE_EVENT, offlineCopy, retryConnection, type Settings as SettingsData } from "./api";
import { useCashAccounts } from "./components/AccountField";
import { CardDueReminder } from "./components/CardDue";
import { TransactionForm } from "./components/forms";
import { PasscodeScreen } from "./components/Passcode";
import { Sheet } from "./components/Sheet";
import { Toasts } from "./components/Toasts";
import { UpdateNotice } from "./components/UpdateNotice";
import { currencySymbol, displayCurrency, displayRate, setDisplayCurrency } from "./format";
import { applyTheme, useAsync, type ThemeChoice } from "./hooks";
import { TabIcons } from "./icons";
import { useSlidingClip } from "./motion";
import { Ask } from "./pages/Ask";
import { Dashboard } from "./pages/Dashboard";
import { Holdings } from "./pages/Holdings";
import { Settings } from "./pages/Settings";
import { Transactions } from "./pages/Transactions";

type Page = "dashboard" | "transactions" | "holdings" | "ask" | "settings";
const PAGES: { id: Page; label: string; short: string }[] = [
  { id: "dashboard", label: "Dashboard", short: "Home" },
  { id: "transactions", label: "Transactions", short: "Activity" },
  { id: "holdings", label: "Holdings", short: "Net worth" },
  { id: "ask", label: "Ask AI", short: "Ask AI" },
  { id: "settings", label: "Settings", short: "Settings" },
];

function greeting(): string {
  const hour = new Date().getHours();
  return hour < 5 ? "Good evening" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

// The page lives in the URL hash (#/holdings, or #/ask/12 for one chat), so
// refreshing or bookmarking keeps your place without needing a router library.
function pageFromHash(): Page {
  const id = window.location.hash.replace(/^#\/?/, "").split("/")[0];
  return PAGES.some((p) => p.id === id) ? (id as Page) : "dashboard";
}

/**
 * The passcode gate. Nothing below it (and none of your data) loads until this
 * browser is signed in; if it gets signed out (session expired, "Lock" pressed),
 * MainApp is removed and the lock screen comes back.
 */
export default function App() {
  const [authVersion, setAuthVersion] = useState(0);
  const status = useAsync(api.authStatus, [authVersion]);
  const recheck = () => setAuthVersion((v) => v + 1);

  useEffect(() => {
    window.addEventListener(LOCKED_EVENT, recheck);
    return () => window.removeEventListener(LOCKED_EVENT, recheck);
  }, []);

  if (status.error && !status.data) {
    return (
      <div className="center-screen">
        <div className="card welcome">
          <h1>Can't reach the server</h1>
          <p>{status.error}</p>
          <p className="hint">Start it on your Mac with <strong>Finance Tracker.command</strong>, then reload.</p>
        </div>
      </div>
    );
  }
  if (!status.data) return <div className="center-screen subtle">Loading…</div>;
  if (!status.data.passcode_set) return <PasscodeScreen mode="setup" onDone={recheck} />;
  if (!status.data.signed_in) return <PasscodeScreen mode="unlock" onDone={recheck} />;
  return <MainApp />;
}

function MainApp() {
  const [page, setPage] = useState<Page>(pageFromHash);
  const [profileVersion, setProfileVersion] = useState(0);
  // Bumped after any change (new transaction, edited holding...). Every screen
  // lists it as a dependency, so all of them reload their data together.
  const [version, setVersion] = useState(0);
  const onChanged = () => setVersion((v) => v + 1);
  const [adding, setAdding] = useState(false);
  const offlineSince = useOffline();

  const profile = useAsync(api.profile, [profileVersion]);

  // Settings live on the server (so every device gets the same theme);
  // applyTheme also caches the choice so the next page load starts right.
  const [settings, setSettings] = useState<SettingsData>();
  useEffect(() => {
    api.settings().then((s) => {
      setSettings(s);
      applyTheme(s.theme);
    }, () => {});
  }, []);

  // Display currency: amounts come from the server in USD and are shown in
  // this currency at today's rate. Changing it reloads every screen.
  const display = settings?.display_currency ?? "USD";
  const [rateError, setRateError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    const apply = (currency: string, rate: number) => {
      if (cancelled || (currency === displayCurrency() && rate === displayRate())) return;
      setDisplayCurrency(currency, rate);
      onChanged();
    };
    if (display === "USD") {
      apply("USD", 1);
      setRateError(null);
    } else {
      api.fx(display).then(
        (fx) => {
          apply(fx.currency, fx.rate);
          setRateError(null);
        },
        () => {
          apply("USD", 1); // offline: dollars rather than a wrong conversion
          setRateError(`Couldn't get today's ${display} rate, so amounts are in US dollars for now.`);
        },
      );
    }
    return () => {
      cancelled = true;
    };
  }, [display]);

  // Travel mode: new transactions default to this account (e.g. your NT$ bank).
  const accounts = useCashAccounts(version);
  const travel = accounts.find((a) => a.id === settings?.travel_account_id);
  async function endTravel() {
    try {
      setSettings(await api.saveSettings({ travel_account_id: null }));
    } catch {
      // stays on; it can be turned off in Settings
    }
  }

  async function changeTheme(theme: ThemeChoice) {
    applyTheme(theme); // instant; then save
    setSettings((s) => (s ? { ...s, theme } : s));
    try {
      setSettings(await api.saveSettings({ theme }));
    } catch {
      // keep the local choice; it'll be retried next time it's changed
    }
  }

  useEffect(() => {
    const update = () => setPage(pageFromHash());
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);

  // A page you go to starts at its top, not wherever the last one was scrolled to.
  const lastPage = useRef(page);
  useLayoutEffect(() => {
    if (lastPage.current !== page) window.scrollTo(0, 0);
    lastPage.current = page;
  }, [page]);

  if (profile.error && !profile.data) {
    return (
      <div className="center-screen">
        <div className="card welcome">
          <h1>Can't reach the server</h1>
          <p>{profile.error}</p>
          <p className="hint">Start it from the project folder with <code>.venv/bin/python main.py --web</code>, then reload.</p>
        </div>
      </div>
    );
  }
  if (!profile.data) return <div className="center-screen subtle">Loading…</div>;
  if (!profile.data.name) return <Welcome onDone={() => setProfileVersion((v) => v + 1)} />;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <img className="brand-mark" src="/icon-192.png" alt="" width={28} height={28} />
          Finance Tracker
        </div>
        <PageTabs page={page} />
        <button className="btn add-button" type="button" onClick={() => setAdding(true)}>
          <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 3v9" stroke="#ea4335" strokeWidth="3" strokeLinecap="round" />
            <path d="M12 12h9" stroke="#4285f4" strokeWidth="3" strokeLinecap="round" />
            <path d="M12 12v9" stroke="#34a853" strokeWidth="3" strokeLinecap="round" />
            <path d="M3 12h9" stroke="#fbbc04" strokeWidth="3" strokeLinecap="round" />
          </svg>
          <span>Add</span>
        </button>
      </header>
      <main>
        {offlineSince !== null && (
          <div className="offline-banner" role="status">
            <span>
              Your Mac is asleep or offline, so this is what you last saw
              {offlineSince ? ` (${savedAtText(offlineSince)})` : ""}. Changes can wait until it's back.
            </span>
            <button className="btn-link" type="button" onClick={() => {
              retryConnection();
              onChanged();
            }}>Try again</button>
          </div>
        )}
        {travel && (
          <div className="travel-banner" role="status">
            <span>
              ✈ Travel mode: new transactions go to <strong>{travel.name}</strong> ({currencySymbol(travel.currency)})
            </span>
            <button className="btn-link" type="button" onClick={endTravel}>Turn off</button>
          </div>
        )}
        {rateError && <p className="message error">{rateError}</p>}
        {/* Keyed by page, so each one settles into place as you arrive. */}
        <div className="page" key={page}>
          {page === "dashboard" && (
            <h1 className="page-title">{greeting()}, {profile.data.name}</h1>
          )}
          {page === "dashboard" && <Dashboard version={version} onChanged={onChanged} />}
          {page === "transactions" && <Transactions version={version} onChanged={onChanged} />}
          {page === "holdings" && <Holdings version={version} onChanged={onChanged} />}
          {page === "ask" && <Ask version={version} />}
          {page === "settings" && (
            <Settings
              name={profile.data.name}
              settings={settings}
              onTheme={changeTheme}
              onRenamed={() => setProfileVersion((v) => v + 1)}
              onSettings={setSettings}
              onDataChanged={onChanged}
            />
          )}
        </div>
      </main>
      <UpdateNotice />
      <Toasts onChanged={onChanged} />
      {offlineSince === null && <CardDueReminder version={version} onChanged={onChanged} />}

      {/* Phones: a tab bar at the bottom replaces the top navigation. */}
      <nav className="tabbar" aria-label="Main">
        <span className="tabbar-pill" aria-hidden="true" style={{ "--at": PAGES.findIndex((p) => p.id === page) } as CSSProperties}>
          <i />
        </span>
        {PAGES.map((p) => (
          <a key={p.id} href={`#/${p.id}`} className={page === p.id ? "active" : undefined} aria-current={page === p.id ? "page" : undefined}>
            {TabIcons[p.id]}
            <span>{p.short}</span>
          </a>
        ))}
      </nav>

      {adding && (
        <Sheet title="Add a transaction" onClose={() => setAdding(false)}>
          <TransactionForm
            version={version}
            onSaved={() => {
              setAdding(false);
              onChanged();
            }}
          />
        </Sheet>
      )}
    </div>
  );
}

/** The page links along the top, with a pill that slides to the one you're on. */
function PageTabs({ page }: { page: Page }) {
  const { box, layer } = useSlidingClip<HTMLElement>(PAGES.findIndex((p) => p.id === page), 9);
  return (
    <nav className="nav" aria-label="Main" ref={box}>
      {PAGES.map((p) => (
        <a key={p.id} href={`#/${p.id}`} aria-current={page === p.id ? "page" : undefined}>{p.label}</a>
      ))}
      <span className="nav-on" aria-hidden="true" ref={layer}>
        {PAGES.map((p) => <span key={p.id}>{p.label}</span>)}
      </span>
    </nav>
  );
}

/** null while the Mac answers; when it doesn't, when the copy being shown was saved ("" if unknown). */
function useOffline(): string | null {
  const [since, setSince] = useState<string | null>(offlineCopy);
  useEffect(() => {
    const update = (event: Event) => setSince((event as CustomEvent<string | null>).detail);
    window.addEventListener(OFFLINE_EVENT, update);
    return () => window.removeEventListener(OFFLINE_EVENT, update);
  }, []);
  return since;
}

/** "saved 9:41 PM" today, or "saved Dec 3, 9:41 PM". */
function savedAtText(iso: string): string {
  const saved = new Date(iso);
  if (Number.isNaN(saved.getTime())) return "";
  const time = saved.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return saved.toDateString() === new Date().toDateString()
    ? `saved ${time}`
    : `saved ${saved.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${time}`;
}

function Welcome({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    try {
      await api.createProfile(name);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="center-screen">
      <form className="card welcome form" onSubmit={submit}>
        <div>
          <h1>Welcome to your finance tracker</h1>
          <p>Track spending, income, and everything you own in one place. Your data lives in a file you control, with no bank logins and no finance-company servers.</p>
        </div>
        <label className="field">
          <span>What should we call you?</span>
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} autoFocus required />
        </label>
        {error && <p className="message error">{error}</p>}
        <button className="btn btn-primary" type="submit">Get started</button>
      </form>
    </div>
  );
}
