import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, type Cap } from "../api";
import { currencySymbol, displayCurrency, displayRate, money, monthLabel } from "../format";
import { useAsync } from "../hooks";
import { CategoryIcon } from "../icons";
import { AnimatedNumber, BarFill, EASE, Reveal, SLOW, still, useFlipList } from "../motion";
import { PurchaseBars } from "./charts";
import { Sheet } from "./Sheet";

/* Monthly spending caps. Each capped category gets a bar of how much of its cap
   is spent, with a marker for how much of the month has gone, and a status
   that says it in words too (never color alone): on track, close (85%+), over.
   Close or over caps offer "Why?", which runs the AI on just that category.
   Click a cap to see the purchases behind it. */

const STATUS = {
  ok: { icon: "✓", label: "On track" },
  near: { icon: "!", label: "Close to the cap" },
  over: { icon: "▲", label: "Over" },
} as const;
const LEVEL = { ok: 0, near: 1, over: 2 };

/** The server says "near" from 90% (the AI is told the same); the bar warns a little sooner. */
const WARN_AT = 0.85;
const toneOf = (cap: Cap): Cap["status"] => (cap.status === "ok" && cap.share >= WARN_AT ? "near" : cap.status);

export function CapsCard({
  month,
  version,
  categories,
  onChanged,
  onWhy,
}: {
  month: string;
  version: number;
  categories: string[]; // every spending category, for the editor
  onChanged: () => void;
  onWhy: (category: string) => void;
}) {
  const caps = useAsync(() => api.caps(month), [month, version]);
  const [editing, setEditing] = useState(false);
  const data = caps.data;
  const monthGone = data ? Math.round(data.month_share * 100) : 0;
  const rows = useRef<HTMLUListElement>(null);
  useFlipList(rows); // the fullest caps come first, so a purchase can move one up

  return (
    <section className={`card ${caps.loading && data ? "refreshing" : ""}`} style={{ marginTop: 16 }}>
      <div className="card-head">
        <h2 className="card-title">Category caps</h2>
        {data && data.caps.length > 0 && (
          <span className="card-subtitle">
            {monthLabel(month)}{data.month_share > 0 && data.month_share < 1 ? ` · ${monthGone}% of the month gone` : ""}
          </span>
        )}
        <button className="btn btn-small card-action" type="button" onClick={() => setEditing(true)}>
          {data?.caps.length ? "Edit caps" : "Set caps"}
        </button>
      </div>
      {caps.error && <p className="message error">{caps.error}</p>}
      {data && !data.caps.length && (
        <p className="hint" style={{ margin: 0 }}>
          Give any category a monthly limit, like $300 for Food. You'll see how close you are, and if one goes over,
          the AI can look at what pushed it there.
        </p>
      )}
      {data && data.caps.length > 0 && (
        <ul className="cap-list flip-list" ref={rows}>
          {data.caps.map((cap) => (
            <CapRow key={cap.category} cap={cap} month={data.month} version={version} monthShare={data.month_share}
              onWhy={() => onWhy(cap.category)} />
          ))}
        </ul>
      )}
      {editing && (
        <CapEditor
          caps={data?.caps ?? []}
          categories={categories}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            onChanged();
          }}
        />
      )}
    </section>
  );
}

/** One cap. Click it to see what it went on. */
function CapRow({ cap, month, version, monthShare, onWhy }: {
  cap: Cap; month: string; version: number; monthShare: number; onWhy: () => void;
}) {
  const tone = toneOf(cap);
  const status = STATUS[tone];
  const [open, setOpen] = useState(false);
  const purchases = useAsync(
    () => (open ? api.purchases(cap.category, month) : Promise.resolve(null)), [open, cap.category, month, version],
  );

  // One pulse when spending crosses into amber or rose while you're looking.
  // Not on load, and not for switching to a month that was already over.
  const pulse = useRef<HTMLSpanElement>(null);
  const seen = useRef({ month, level: LEVEL[tone] });
  useEffect(() => {
    const crossed = seen.current.month === month && LEVEL[tone] > seen.current.level;
    seen.current = { month, level: LEVEL[tone] };
    if (crossed && !still()) {
      pulse.current?.animate(
        [{ opacity: 0.5, transform: "scale(1)" }, { opacity: 0, transform: "scale(1.02, 3)" }],
        { duration: 700, delay: SLOW, easing: EASE },
      );
    }
  }, [tone, month]);

  return (
    <li className={`cap cap-${tone}`} data-flip={cap.category}>
      <div className="cap-row">
        <CategoryIcon category={cap.category} size={32} />
        <div className="cap-main">
          <div className="cap-top">
            <button type="button" className="cap-open" aria-expanded={open} onClick={() => setOpen(!open)}
              title={`${open ? "Hide" : "Show"} what it went on`}>
              {cap.category}
              <span className={`row-chevron disclosure ${open ? "open" : ""}`} aria-hidden="true">›</span>
            </button>
            <span>
              <AnimatedNumber value={cap.spent_cents} /> <span className="subtle">of {money(cap.cap_cents)}</span>
            </span>
          </div>
          <div
            className="cap-track"
            role="meter"
            aria-valuemin={0}
            aria-valuemax={cap.cap_cents}
            aria-valuenow={cap.spent_cents}
            aria-label={`${cap.category}: ${Math.round(cap.share * 100)}% of the cap`}
          >
            <span className="cap-pulse" ref={pulse} />
            <span className="cap-bar"><BarFill className="cap-fill" share={cap.share} /></span>
            {monthShare > 0 && monthShare < 1 && (
              <span className="cap-pace" style={{ left: `${monthShare * 100}%` }} title="How much of the month has gone" />
            )}
          </div>
          <div className="cap-bottom">
            <span className="cap-status">
              <span aria-hidden="true">{status.icon}</span>{" "}
              {tone === "over"
                ? <>Over by <AnimatedNumber value={-cap.left_cents} /></>
                : <>{status.label} · <AnimatedNumber value={cap.left_cents} /> left</>}
            </span>
            {tone !== "ok" && (
              <button type="button" className="btn-link" onClick={onWhy}>Why?</button>
            )}
          </div>
        </div>
      </div>
      <Reveal open={open && !!(purchases.data || purchases.error)}>
        <div className="cap-detail">
          {purchases.error && <p className="message error">{purchases.error}</p>}
          {purchases.data && <PurchaseBars report={purchases.data} />}
        </div>
      </Reveal>
    </li>
  );
}

/** Caps for every category, in the display currency. Blank = no cap. */
function CapEditor({
  caps,
  categories,
  onClose,
  onSaved,
}: {
  caps: Cap[];
  categories: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const currency = displayCurrency();
  const start = (name: string) => {
    const cap = caps.find((c) => c.category === name);
    if (!cap) return "";
    // Shown in the display currency: exactly as set if it was set in it, else converted.
    const cents = cap.set_currency === currency ? cap.set_cents : Math.round(cap.cap_cents * displayRate());
    return (cents / 100).toFixed(currency === "TWD" || currency === "JPY" || currency === "KRW" ? 0 : 2);
  };
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(categories.map((c) => [c, start(c)])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    // Only send what changed, so caps set in another currency stay exactly as they were.
    const changed = categories
      .filter((c) => values[c].trim() !== start(c))
      .map((c) => ({ category: c, amount: values[c].trim() || null }));
    try {
      if (changed.length) await api.saveCaps(changed, currency);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Sheet title="Category caps" onClose={onClose}>
      <form className="form" onSubmit={save}>
        <p className="hint" style={{ margin: 0 }}>
          A monthly limit for each category, in {currency}. Leave one blank for no cap.
        </p>
        <div className="cap-editor">
          {categories.map((name) => (
            <label key={name} className="cap-edit-row">
              <CategoryIcon category={name} size={28} />
              <span>{name}</span>
              <div className="money-input">
                <i>{currencySymbol(currency)}</i>
                <input
                  type="text"
                  inputMode="decimal"
                  value={values[name]}
                  placeholder="no cap"
                  onChange={(e) => setValues((v) => ({ ...v, [name]: e.target.value }))}
                  aria-label={`Monthly cap for ${name}`}
                />
              </div>
            </label>
          ))}
        </div>
        {error && <p className="message error" style={{ margin: 0 }}>{error}</p>}
        <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Save caps"}</button>
      </form>
    </Sheet>
  );
}
