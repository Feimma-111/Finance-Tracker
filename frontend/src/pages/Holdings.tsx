import { Fragment, useState, type FormEvent } from "react";
import {
  api, type AssetType, type Cashback, type Change, type HoldingsReview, type NetWorthLine, type Period, type PortfolioHolding,
  type Position, type Transaction, type TransferItem,
} from "../api";
import { accountLabel, useCashAccounts } from "../components/AccountField";
import { AiStatusLine, isOnline } from "../components/AiParts";
import { analysisText, FollowUpChat } from "../components/FollowUpChat";
import { AllocationDonut, ValueChart } from "../components/charts";
import { HoldingForm, DueDayField } from "../components/forms";
import { Sheet } from "../components/Sheet";
import {
  assetMeta, currencySymbol, dateCompact, dateLabel, money, moneyIn, quantity, seriesVar, signedMoney, todayIso,
} from "../format";
import { pressRow, useAsync, useNarrow } from "../hooks";
import { AssetIcon } from "../icons";
import { AnimatedNumber, Segmented, Skeleton, SkeletonLines, SkeletonRows } from "../motion";
import { DateInput } from "../components/DateInput";
import { EditTransactionSheet } from "../components/TransactionList";
import { payingBanks, payOffInFull, PayCardSheet } from "../components/PayCardSheet";
import { TransferSheet } from "../components/TransferSheet";

export function Holdings({ version, onChanged }: { version: number; onChanged: () => void }) {
  const worth = useAsync(api.netWorth, [version]);
  const [editing, setEditing] = useState<NetWorthLine | null>(null);
  const [addingTo, setAddingTo] = useState<NetWorthLine | null>(null); // another purchase of this investment
  const edit = (id: number) => setEditing(worth.data?.lines.find((l) => l.id === id) ?? null);
  const hasCash = !!worth.data?.lines.some((l) => l.asset_type === "cash" && !l.is_card);
  const hasInvestments = !!worth.data?.lines.some(isPriced);
  const owed = worth.data ? -worth.data.cards_cents : 0; // negative: the cards have a credit

  return (
    <>
      <h1 className="page-title">Holdings</h1>
      <div className="grid grid-3">
        <div className="stack span-2" style={{ alignContent: "start" }}>
          <div className={`card ${worth.loading && worth.data ? "refreshing" : ""}`}>
            <div className="worth-head">
              <div>
                <div className="eyebrow">Net worth</div>
                {worth.data && <div className="hero"><AnimatedNumber value={worth.data.total_cents} /></div>}
              </div>
              <div className="worth-side">
                {worth.data && hasCash && (
                  <div className="liquid" title="Every cash account together: what you could spend right now">
                    <div className="eyebrow">Liquid</div>
                    <div className="tile-value"><AnimatedNumber value={worth.data.liquid_cents} /></div>
                  </div>
                )}
                {owed !== 0 && (
                  <div className="liquid" title="Every credit card together: what you owe on them now">
                    <div className="eyebrow">{owed > 0 ? "Owed on cards" : "Card credit"}</div>
                    <div className="tile-value"><AnimatedNumber value={Math.abs(owed)} /></div>
                  </div>
                )}
              </div>
            </div>
            {worth.error && <p className="message error">{worth.error}</p>}
            {worth.data ? (
              <>
                {!worth.data.complete && (
                  <p className="message error">Some holdings couldn't be priced and aren't in this total.</p>
                )}
                <div style={{ marginTop: 12 }}>
                  <AllocationDonut worth={worth.data} />
                </div>
                {owed > 0 && (
                  <p className="hint" style={{ margin: "10px 0 0" }}>
                    The ring is what you own. Net worth is that minus the {money(owed)} you owe on your
                    card{worth.data.lines.filter((l) => l.is_card).length > 1 ? "s" : ""}.
                  </p>
                )}
              </>
            ) : (
              !worth.error && (
                <div className="skeleton-lines" role="status" aria-label="Loading">
                  <Skeleton height={40} width={210} />
                  <Skeleton height={180} style={{ marginTop: 8 }} />
                </div>
              )
            )}
          </div>

          {hasInvestments && <Investments version={version} onEdit={edit} />}
          {hasInvestments && <HoldingsAi />}

          <div className={`card ${worth.loading && worth.data ? "refreshing" : ""}`}>
            <div className="card-head">
              <h2 className="card-title">Everything you own</h2>
              <span className="card-subtitle">Click one to see its purchases or activity · prices refresh every 15 minutes</span>
            </div>
            {worth.data ? (
              <HoldingsTable lines={worth.data.lines} onEdit={setEditing} onAddPurchase={setAddingTo} onChanged={onChanged} version={version} />
            ) : !worth.error && <SkeletonRows rows={4} />}
          </div>
        </div>

        <div className="card" style={{ alignSelf: "start" }}>
          <div className="card-head">
            <h2 className="card-title">Add a holding</h2>
          </div>
          <HoldingForm onSaved={onChanged} />
        </div>
      </div>
      {addingTo && (
        <PurchaseSheet
          of={addingTo}
          onClose={() => setAddingTo(null)}
          onSaved={() => {
            setAddingTo(null);
            onChanged();
          }}
        />
      )}
      {editing && (
        <EditHoldingSheet
          line={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onChanged();
          }}
        />
      )}
    </>
  );
}

const isPriced = (line: { asset_type: string }) => line.asset_type !== "cash" && line.asset_type !== "other";

/* ------------------------------------------------------------------ investments */

const PERIODS: { id: Period; label: string; long: string }[] = [
  { id: "1W", label: "1W", long: "past week" },
  { id: "1M", label: "1M", long: "past month" },
  { id: "3M", label: "3M", long: "past 3 months" },
  { id: "YTD", label: "YTD", long: "this year" },
  { id: "1Y", label: "1Y", long: "past year" },
  { id: "ALL", label: "All", long: "since you bought" },
];

const PERIOD_OPTIONS = PERIODS.map((p) => ({ value: p.id, label: p.label }));

/** "+$72.20 (+2.1%)", green when up and red when down (it's money you own). */
function ChangeText({ change, suffix }: { change?: Change | null; suffix?: string }) {
  if (!change) return <span className="subtle">—</span>;
  const up = change.change_cents > 0;
  const down = change.change_cents < 0;
  return (
    <span className={up ? "delta-good" : down ? "delta-bad" : undefined}>
      <span style={{ whiteSpace: "nowrap" }}>
        {up ? "▲ " : down ? "▼ " : ""}
        {signedMoney(change.change_cents)}
      </span>
      {change.pct !== null && ` (${change.pct > 0 ? "+" : ""}${change.pct.toFixed(1)}%)`}
      {suffix && <span className="subtle"> {suffix}</span>}
    </span>
  );
}

function rememberedPeriod(): Period {
  try {
    const saved = localStorage.getItem("finance-tracker:portfolio-period");
    if (PERIODS.some((p) => p.id === saved)) return saved as Period;
  } catch {
    // ignore
  }
  return "1M";
}

function Investments({ version, onEdit }: { version: number; onEdit: (id: number) => void }) {
  const [period, setPeriodState] = useState<Period>(rememberedPeriod);
  const setPeriod = (p: Period) => {
    setPeriodState(p);
    try {
      localStorage.setItem("finance-tracker:portfolio-period", p);
    } catch {
      // ignore
    }
  };
  const report = useAsync(() => api.portfolio(period), [period, version]);
  const data = report.data;
  // Named after the period on screen, which is still the last one while a new one loads.
  const info = PERIODS.find((p) => p.id === (data?.period ?? period))!;
  // The day being pointed at on the chart: the big number is that day's value.
  const [at, setAt] = useState<number | null>(null);
  const day = at !== null ? data?.series[at] : undefined;
  const missingCost = !!data?.holdings.some((h) => h.value_cents !== null && h.cost_basis_cents === null);

  return (
    <div className="card">
      <div className="card-head">
        <h2 className="card-title">Investments</h2>
        <div className="card-action">
          <Segmented label="Period" options={PERIOD_OPTIONS} value={period} onChange={setPeriod} />
        </div>
      </div>
      {report.error && <p className="message error">{report.error}</p>}
      {!data && !report.error && (
        <div className="skeleton-lines" role="status" aria-label="Loading">
          <Skeleton height={40} width={210} />
          <Skeleton height={14} width={240} />
          <Skeleton height={190} style={{ marginTop: 8 }} />
        </div>
      )}
      {data && (
        <>
          <div className="investment-summary">
            <div>
              <div className="hero"><AnimatedNumber value={day?.value_cents ?? data.value_cents} instant={!!day} /></div>
              {/* No gain for a single day: the line also steps up when you buy more, and that isn't one. */}
              <div className="delta">
                {day ? <>on {dateLabel(day.date)}</> : <ChangeText change={data.period_change} suffix={info.long} />}
              </div>
            </div>
            <dl className="investment-stats">
              <div>
                <dt>Today</dt>
                <dd><ChangeText change={data.today} /></dd>
              </div>
              <div>
                <dt>Since you bought</dt>
                <dd>{data.total ? <ChangeText change={data.total} /> : <span className="subtle">add what you paid</span>}</dd>
              </div>
              {data.cost_cents !== null && (
                <div>
                  <dt>You paid</dt>
                  <dd className="num">{money(data.cost_cents)}</dd>
                </div>
              )}
            </dl>
          </div>
          <ValueChart name="Investments" history={data.series.map((p) => ({ date: p.date, total_cents: p.value_cents }))}
            at={at} onMove={setAt} trend={data.period_change?.change_cents ?? 0} />
          <InvestmentTable positions={data.positions} lots={data.holdings} periodLabel={info.label} onEdit={onEdit} />
          {missingCost && (
            <p className="hint" style={{ margin: "10px 0 0" }}>
              Open an investment, click a purchase, and add when you bought it and the price you paid to see its gain.
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** "4 shares", "0.25 oz". */
const amountOf = (type: string, n: number) => `${quantity(n)} ${type === "stock" ? "shares" : type === "gold" ? "oz" : "units"}`;
/** All purchases of the same investment share this (matches the server's position key). */
const positionKey = (h: { asset_type: string; symbol: string | null; name: string }) =>
  `${h.asset_type}:${(h.symbol ?? h.name).toUpperCase()}`;
/** One row per investment; open it to see each purchase's gains, and click one to edit it. */
function InvestmentTable({
  positions, lots, periodLabel, onEdit,
}: {
  positions: Position[]; lots: PortfolioHolding[]; periodLabel: string; onEdit: (id: number) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const byId = new Map(lots.map((l) => [l.id, l]));
  return (
    <div className="table-wrap" style={{ marginTop: 14 }}>
      <table className="clickable-rows">
        <thead>
          <tr>
            <th>Investment</th>
            <th className="right">Value</th>
            <th className="right hide-narrow">Today</th>
            <th className="right">{periodLabel}</th>
            <th className="right hide-narrow">Since bought</th>
          </tr>
        </thead>
        <tbody>
          {positions.map((p) => {
            const isOpen = open === p.key;
            const purchases = p.lot_ids.map((id) => byId.get(id)).filter((l): l is PortfolioHolding => !!l)
              .sort((a, b) => (b.bought_on ?? "").localeCompare(a.bought_on ?? ""));
            return (
              <Fragment key={p.key}>
                <tr className={isOpen ? "open" : undefined} aria-expanded={isOpen} aria-label={`${p.name}: show purchases`}
                  {...pressRow(() => setOpen(isOpen ? null : p.key))}>
                  <td>
                    <div className="holding-name">
                      <AssetIcon type={p.asset_type} size={28} />
                      <div>
                        {p.name}
                        <div className="subtle">
                          {amountOf(p.asset_type, p.quantity)}
                          {p.avg_price != null && ` · ${money(Math.round(p.avg_price * 100))} avg`}
                          {p.lot_ids.length > 1 && ` · ${p.lot_ids.length} purchases`}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="right num">{money(p.value_cents)}</td>
                  <td className="right num hide-narrow"><ChangeText change={p.today} /></td>
                  <td className="right num"><ChangeText change={p.period} /></td>
                  <td className="right num hide-narrow" style={{ whiteSpace: "nowrap" }}>
                    <ChangeText change={p.total} />
                    <span className={`row-chevron disclosure ${isOpen ? "open" : ""}`} aria-hidden="true">›</span>
                  </td>
                </tr>
                {isOpen && purchases.map((lot) => (
                  <tr key={lot.id} className="lot-row" aria-label={`Edit this purchase of ${p.name}`} {...pressRow(() => onEdit(lot.id))}>
                    <td>
                      <div className="lot-label">
                        {lot.bought_on ? `Bought ${dateCompact(lot.bought_on)}` : "Purchase date not set"}
                        <div className="subtle">
                          {amountOf(lot.asset_type, lot.quantity)}
                          {lot.avg_price != null && ` at ${money(Math.round(lot.avg_price * 100))}`}
                        </div>
                      </div>
                    </td>
                    <td className="right num">{lot.value_cents !== null ? money(lot.value_cents) : "n/a"}</td>
                    <td className="right num hide-narrow"><ChangeText change={lot.today} /></td>
                    <td className="right num"><ChangeText change={lot.period} /></td>
                    <td className="right num hide-narrow" style={{ whiteSpace: "nowrap" }}>
                      <ChangeText change={lot.total} />
                      <span className="row-chevron" aria-hidden="true">›</span>
                    </td>
                  </tr>
                ))}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/* ------------------------------------------------------------------ AI on your investments
   Kept in sessionStorage like the other AI panels: it survives a reload and
   is gone when the tab closes. It describes; it never tells you what to buy. */

const AI_KEY = "finance-tracker:holdings-review";
const HOLDINGS_FOLLOW_UPS = ["What's moved my portfolio most?", "How concentrated am I?", "What did the market do this week?"];

function savedReview(): HoldingsReview | null {
  try {
    return JSON.parse(sessionStorage.getItem(AI_KEY) ?? "null");
  } catch {
    return null;
  }
}

function HoldingsAi() {
  const status = useAsync(api.aiStatus, []);
  const [result, setResult] = useState<HoldingsReview | null>(savedReview);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const online = isOnline(status.data);

  async function analyze() {
    setBusy(true);
    setError(null);
    try {
      const next = await api.holdingsReview();
      setResult(next);
      try {
        sessionStorage.setItem(AI_KEY, JSON.stringify(next));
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
    <div className="card ai-card">
      <div className="card-head">
        <h2 className="card-title">AI on your investments</h2>
        <span className="card-subtitle">Your holdings and the market, from your own computer</span>
        <div className="card-action">
          {online && (
            <button className="btn btn-small btn-primary" onClick={analyze} disabled={busy}>
              {busy ? "Thinking…" : result ? "Analyze again" : "Analyze my investments"}
            </button>
          )}
        </div>
      </div>
      <AiStatusLine status={status} />
      {busy && <p className="hint">Checking prices and news, then asking the model. This takes 10–40 seconds.</p>}
      {busy && !result && <SkeletonLines />}
      {error && <p className="message error">{error}</p>}
      {result ? (
        <div className={`ai-review ${busy ? "refreshing" : ""}`} style={{ marginTop: 10 }}>
          <p className="ai-headline">{result.review.headline}</p>
          <div className="grid grid-2 ai-columns">
            {section("Your investments", result.review.holdings)}
            {section("The market", result.review.market)}
          </div>
          <div style={{ marginTop: 14 }}>{section("Worth keeping in mind", result.review.keep_in_mind)}</div>
          <p className="subtle ai-meta">
            Written {new Date(result.created_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
            {" "}by {result.model}. It describes; it doesn't tell you what to buy or sell. AI can make mistakes, and
            this isn't financial advice.
          </p>
          <details className="table-view">
            <summary>The facts behind this</summary>
            <pre className="ai-facts">{result.facts}</pre>
          </details>
          <FollowUpChat
            about={{
              kind: "holdings", key: `holdings:${result.created_at}`, title: "Your investments",
              analysis: analysisText(result.review.headline, [
                ["Your investments", result.review.holdings], ["The market", result.review.market],
                ["Worth keeping in mind", result.review.keep_in_mind],
              ]),
              facts: result.facts, model: result.model,
            }}
            online={online}
            suggestions={HOLDINGS_FOLLOW_UPS}
          />
        </div>
      ) : (
        !busy && <p className="hint" style={{ margin: "8px 0 0" }}>
          The app works out your gains and the market's moves, adds this week's headlines about your holdings, and the
          model describes what's going on.
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ everything you own
   Grouped by type with a subtotal each. An investment bought more than once
   is one row; opening it lists each purchase (click one to edit it). A cash
   account opens to what moved it (click a transaction to edit it). */

/* Credit cards are cash accounts, but they hold what you owe, so they get a
   group of their own right after the bank accounts. */
type Group = AssetType | "card";
const GROUP_ORDER: Group[] = ["cash", "card", "stock", "crypto", "gold", "other"];
const groupOf = (line: NetWorthLine): Group => (line.is_card ? "card" : line.asset_type);
const groupLabel = (group: Group) => (group === "card" ? "Credit cards" : assetMeta(group).label);
// Cards aren't in the ring (it's what you own), so their dot is the neutral gray.
const groupColor = (group: Group) => (group === "card" ? "var(--other)" : seriesVar(assetMeta(group).slot));

/** A table row: one account / other holding, or one investment with all its purchases. */
interface Row {
  key: string;
  lines: NetWorthLine[];
}

function HoldingsTable({
  lines, onEdit, onAddPurchase, onChanged, version,
}: {
  lines: NetWorthLine[];
  onEdit: (line: NetWorthLine) => void;
  onAddPurchase: (of: NetWorthLine) => void;
  onChanged: () => void;
  version: number;
}) {
  const [open, setOpen] = useState<string | null>(null);
  // On phones the Price column is hidden; spanning it anyway would add a phantom column.
  const columns = useNarrow() ? 3 : 4;
  if (!lines.length) return <p className="empty">Nothing here yet. Add your first holding on the right.</p>;

  const groups = GROUP_ORDER.map((type) => {
    const ofType = lines.filter((l) => groupOf(l) === type);
    const rows: Row[] = [];
    for (const line of ofType) {
      const key = isPriced(line) ? positionKey(line) : `holding:${line.id}`;
      const row = rows.find((r) => r.key === key);
      if (row) row.lines.push(line);
      else rows.push({ key, lines: [line] });
    }
    return { type, lines: ofType, rows };
  }).filter((g) => g.lines.length);

  return (
    <div className="table-wrap">
      <table className="clickable-rows holdings-table">
        <thead>
          <tr>
            <th>Holding</th>
            <th className="right">
              <span className="hide-narrow">Quantity</span>
              <span className="show-narrow">Qty</span>
            </th>
            <th className="right hide-narrow">Price</th>
            <th className="right">Value</th>
          </tr>
        </thead>
        {groups.map((group) => {
          const subtotal = group.lines.reduce((sum, l) => sum + (l.value_cents ?? 0), 0);
          return (
            <tbody key={group.type} className="holding-group">
              <tr className="group-row">
                <th colSpan={columns - 1} scope="rowgroup">
                  <span className="swatch" style={{ background: groupColor(group.type) }} />
                  {groupLabel(group.type)}
                  <span className="subtle"> · {group.rows.length}</span>
                </th>
                <th className="right num">{money(subtotal)}</th>
              </tr>
              {group.rows.map((row) => (
                <HoldingRow
                  key={row.key}
                  lines={row.lines}
                  columns={columns}
                  open={open === row.key}
                  onToggle={() => setOpen((current) => (current === row.key ? null : row.key))}
                  onEdit={onEdit}
                  onAddPurchase={onAddPurchase}
                  onChanged={onChanged}
                  version={version}
                />
              ))}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}

function HoldingRow({
  lines, columns, open, onToggle, onEdit, onAddPurchase, onChanged, version,
}: {
  lines: NetWorthLine[];
  columns: number;
  open: boolean;
  onToggle: () => void;
  onEdit: (line: NetWorthLine) => void;
  onAddPurchase: (of: NetWorthLine) => void;
  onChanged: () => void;
  version: number;
}) {
  const line = lines[0];
  const priced = isPriced(line);
  const total = lines.every((l) => l.value_cents === null) ? null : lines.reduce((sum, l) => sum + (l.value_cents ?? 0), 0);
  const owned = lines.reduce((sum, l) => sum + l.quantity, 0);
  const note = lines.map((l) => l.note).find(Boolean);
  return (
    <>
      <tr
        aria-expanded={open}
        aria-label={`${line.name}: show ${priced ? "purchases" : "activity"}`}
        className={open ? "open" : undefined}
        {...pressRow(onToggle)}
      >
        <td>
          <div className="holding-name">
            <AssetIcon type={groupOf(line)} size={32} />
            <div>
              {line.name}
              {line.symbol && line.symbol !== line.name && line.asset_type !== "gold" && (
                <span className="subtle"> · {line.symbol}</span>
              )}
              {lines.length > 1 && <div className="subtle">{lines.length} purchases</div>}
              {note && <div className="subtle">{note}</div>}
              {line.is_card ? <CardNote line={line} /> : line.asset_type === "cash" && <BalanceNote line={line} />}
            </div>
          </div>
        </td>
        <td className="right num">{priced ? quantity(owned) : ""}</td>
        <td className="right num hide-narrow">
          {line.unit_price !== null
            ? `$${line.unit_price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
            : ""}
        </td>
        <td className="right num" style={{ whiteSpace: "nowrap" }}>
          {total !== null ? money(total) : <span className="subtle">n/a</span>}
          <span className={`row-chevron disclosure ${open ? "open" : ""}`} aria-hidden="true">›</span>
        </td>
      </tr>
      {open && (
        <tr className="activity-row">
          <td colSpan={columns}>
            {priced
              ? <Purchases lots={lines} onEdit={onEdit} onAdd={() => onAddPurchase(line)} />
              : <Activity line={line} onEdit={() => onEdit(line)} onChanged={onChanged} version={version} />}
          </td>
        </tr>
      )}
    </>
  );
}

/** An investment's purchases, newest first. Click one to edit it. */
function Purchases({ lots, onEdit, onAdd }: { lots: NetWorthLine[]; onEdit: (line: NetWorthLine) => void; onAdd: () => void }) {
  const sorted = [...lots].sort((a, b) => (b.bought_on ?? "").localeCompare(a.bought_on ?? ""));
  return (
    <div className="activity">
      <div className="activity-head">
        <strong>{lots.length > 1 ? `${lots.length} purchases` : "Purchase"}</strong>
        <button type="button" className="btn btn-small" onClick={onAdd}>Add another purchase</button>
      </div>
      <ol className="activity-list">
        {sorted.map((lot) => {
          const each = lot.cost_basis_cents !== null && lot.quantity ? Math.round(lot.cost_basis_cents / lot.quantity) : null;
          return (
            <li key={lot.id} className="activity-item pressable" aria-label={`Edit this purchase of ${lot.name}`} {...pressRow(() => onEdit(lot))}>
              <span className="activity-date">{lot.bought_on ? dateCompact(lot.bought_on) : "No date"}</span>
              <span className="activity-main">
                Bought {amountOf(lot.asset_type, lot.quantity)}
                {each !== null && ` at ${money(each)}`}
                {lot.value_cents !== null && <span className="subtle hide-narrow"> · worth {money(lot.value_cents)} now</span>}
              </span>
              <span className="num" style={{ whiteSpace: "nowrap" }}>
                {lot.cost_basis_cents !== null ? `paid ${money(lot.cost_basis_cents)}` : <span className="subtle">price not set</span>}
                <span className="row-chevron" aria-hidden="true">›</span>
              </span>
            </li>
          );
        })}
      </ol>
      <p className="hint" style={{ margin: 0 }}>Click a purchase to edit or remove it.</p>
    </div>
  );
}

/** A cash account's activity (newest first, in its own currency). Click a transaction to edit it. */
function Activity({ line, onEdit, onChanged, version }: { line: NetWorthLine; onEdit: () => void; onChanged: () => void; version: number }) {
  const activity = useAsync(() => api.holdingActivity(line.id), [line.id, version]);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [editingTransfer, setEditingTransfer] = useState<TransferItem | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<"pay" | "cashout" | null>(null);
  const [paying, setPaying] = useState(false);
  const accounts = useCashAccounts(version);
  const own = (cents: number) => moneyIn(cents, line.currency);
  const data = activity.data;
  const cash = line.asset_type === "cash";
  const card = line.is_card;
  const openTransaction = (id: number) => {
    setOpenError(null);
    api.getTransaction(id).then(setEditingTx, (e: Error) => setOpenError(e.message));
  };
  const openTransfer = (id: number) => {
    setOpenError(null);
    api.getTransfer(id).then(setEditingTransfer, (e: Error) => setOpenError(e.message));
  };
  const owed = card ? -(line.balance_cents ?? 0) : 0;
  const toPay = { id: line.id, name: line.name, currency: line.currency, owed_cents: owed, balance_as_of: line.balance_as_of };
  const bank = payingBanks(accounts, line.currency)[0];
  // One tap: everything it owes, today, from your usual bank. The bar at the bottom offers Undo.
  async function payAll() {
    if (!bank) return setSheet("pay"); // no bank yet: the sheet explains
    setPaying(true);
    setOpenError(null);
    try {
      await payOffInFull(toPay, bank);
      onChanged();
    } catch (e) {
      setOpenError((e as Error).message);
    } finally {
      setPaying(false);
    }
  }
  // Where the balance was entered: after the items that came later, before the ones it already includes.
  const markerAt = data?.balance ? data.items.findIndex((i) => !i.counted) : -1;
  const marker = data?.balance && (
    <li key="balance" className="activity-item balance-marker">
      <span className="activity-date">{dateCompact(data.balance.date)}</span>
      <span className="activity-main">
        {card ? `Owed set to ${own(-(data.balance.amount_cents ?? 0))}` : `Balance set to ${own(data.balance.amount_cents ?? 0)}`}
      </span>
      <span />
    </li>
  );
  const saved = () => {
    setSheet(null);
    onChanged();
  };

  return (
    <div className="activity">
      <div className="activity-head">
        <strong>{cash ? "Activity" : line.name}</strong>
        <div className="activity-actions">
          {card && owed > 0 && (
            <button type="button" className="btn btn-small btn-primary" onClick={payAll} disabled={paying}
              title={bank ? `Pay everything it owes today, from ${bank.name}` : undefined}>
              {paying ? "Paying…" : `Pay off ${moneyIn(owed, line.currency)}`}
            </button>
          )}
          {card && <button type="button" className="btn btn-small" onClick={() => setSheet("pay")}>Pay card</button>}
          {card && <button type="button" className="btn btn-small" onClick={() => setSheet("cashout")}>Cash out</button>}
          <button type="button" className="btn btn-small" onClick={onEdit}>Edit {card ? "card" : cash ? "account" : "holding"}</button>
        </div>
      </div>
      {activity.error && <p className="message error">{activity.error}</p>}
      {openError && <p className="message error">{openError}</p>}
      {data?.cashback && <CashbackPanel cashback={data.cashback} currency={line.currency} onOpen={openTransaction} />}
      {data && cash && !data.items.length && !data.balance && (
        <p className="hint" style={{ margin: 0 }}>
          {card
            ? "No purchases on this card yet. When you add one, choose this card under “Paid from”."
            : "Nothing linked yet. When you add a transaction, choose this account under “Paid from”."}
        </p>
      )}
      {data && (data.items.length > 0 || data.balance) && (
        <ol className="activity-list">
          {data.items.map((item, index) => {
            // Transactions and transfers (a card payment, say) open for editing.
            const editable = item.type === "expense" || item.type === "income" || item.type === "transfer";
            const open = () => (item.type === "transfer" ? openTransfer(item.id) : openTransaction(item.id));
            return (
              <Fragment key={`${item.type}-${item.id}`}>
                {index === markerAt && marker}
                <li
                  className={`activity-item ${item.counted ? "" : "settled"} ${editable ? "pressable" : ""}`}
                  {...(editable ? { ...pressRow(open), "aria-label": `Edit ${item.description}` } : {})}
                >
                  <span className="activity-date">{item.date ? dateCompact(item.date) : "—"}</span>
                  <span className="activity-main">
                    {item.type === "bought" ? `Bought ${amountOf(line.asset_type, item.quantity ?? 0)}` : item.description}
                    {item.type === "transfer" && <span className="activity-tag">Transfer</span>}
                    {item.category && <span className="subtle"> · {item.category}</span>}
                  </span>
                  <span className={`num ${item.amount_cents !== null && item.amount_cents > 0 && item.type !== "bought" ? "amount-income" : ""}`}
                    style={{ whiteSpace: "nowrap" }}>
                    {item.amount_cents === null ? "" : item.type === "bought"
                      ? `paid ${money(item.amount_cents)}`
                      : `${item.amount_cents > 0 ? "+" : "−"}${own(Math.abs(item.amount_cents))}`}
                    {editable && <span className="row-chevron" aria-hidden="true">›</span>}
                  </span>
                </li>
              </Fragment>
            );
          })}
          {markerAt === -1 && marker}
        </ol>
      )}
      {data && cash && data.items.some((i) => !i.counted) && (
        <p className="hint" style={{ margin: 0 }}>
          Greyed items came before the {card ? "amount owed" : "balance"} was set, so they're already in it.
        </p>
      )}
      {sheet === "pay" && (
        <PayCardSheet card={toPay} version={version} onClose={() => setSheet(null)} onSaved={saved} />
      )}
      {sheet === "cashout" && (
        <CashOutSheet card={line} version={version} onClose={() => setSheet(null)} onSaved={saved} />
      )}
      {editingTransfer && (
        <TransferSheet
          transfer={editingTransfer}
          onClose={() => setEditingTransfer(null)}
          onSaved={() => {
            setEditingTransfer(null);
            onChanged();
          }}
        />
      )}
      {editingTx && (
        <EditTransactionSheet
          tx={editingTx}
          onClose={() => setEditingTx(null)}
          onSaved={() => {
            setEditingTx(null);
            onChanged();
          }}
        />
      )}
    </div>
  );
}

/** Another purchase of an investment you already have: how much, when, at what price. */
function PurchaseSheet({ of, onClose, onSaved }: { of: NetWorthLine; onClose: () => void; onSaved: () => void }) {
  const [qty, setQty] = useState("");
  const [boughtOn, setBoughtOn] = useState("");
  const [price, setPrice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.addHolding({
        asset_type: of.asset_type,
        name: of.name,
        symbol: of.symbol ?? undefined,
        quantity: Number(qty.replace(/,/g, "")),
        bought_on: boughtOn || undefined,
        avg_price: price.trim() || undefined,
      });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const unit = of.asset_type === "gold" ? "Troy ounces bought" : of.asset_type === "crypto" ? "Amount bought" : "Shares bought";
  return (
    <Sheet title={`Another purchase of ${of.name}`} onClose={onClose}>
      <form className="form" onSubmit={save}>
        <label className="field">
          <span>{unit}</span>
          <input type="text" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="0" required autoFocus />
        </label>
        <div className="field-row">
          <label className="field">
            <span>Bought on</span>
            <DateInput value={boughtOn} onChange={setBoughtOn} />
          </label>
          <label className="field">
            <span>Price paid each</span>
            <div className="money-input">
              <i>$</i>
              <input type="text" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="0.00" />
            </div>
          </label>
        </div>
        <p className="hint" style={{ margin: 0 }}>It joins {of.name}'s row, with its own gain from this date and price.</p>
        {error && <p className="message error" style={{ margin: 0 }}>{error}</p>}
        <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? "Adding…" : "Add purchase"}</button>
      </form>
    </Sheet>
  );
}

/* ------------------------------------------------------------------ credit cards
   A card's balance is what you owe (a negative number), so purchases on it
   push it down and payments from your bank bring it back up. */

/** "1.5% cash back · Updated Nov 30 · $45.00 more owed since" -- in the card's currency. */
function CardNote({ line }: { line: NetWorthLine }) {
  const own = (cents: number) => moneyIn(cents, line.currency);
  const parts: string[] = [];
  if (line.cashback_pct !== null) parts.push(`${line.cashback_pct}% cash back`);
  if (line.currency !== "USD" && line.balance_cents !== null) parts.push(`${own(-line.balance_cents)} owed`);
  if (line.balance_as_of) {
    parts.push(`Updated ${dateLabel(line.balance_as_of)}`);
    const change = line.balance_change_cents;
    if (change < 0) parts.push(`${own(-change)} more owed since`);
    else if (change > 0) parts.push(`${own(change)} paid down since`);
  }
  return parts.length ? <div className="subtle">{parts.join(" · ")}</div> : null;
}

/** A card's cash back: what it has earned on the purchases you've added with
    it (estimated at its rate), and what you've actually cashed out. */
function CashbackPanel({ cashback: c, currency, onOpen }: { cashback: Cashback; currency: string; onOpen: (id: number) => void }) {
  const own = (cents: number) => moneyIn(cents, currency);
  const year = todayIso().slice(0, 4);
  const stat = (label: string, value: string, under?: string) => (
    <div>
      <dt>{label}</dt>
      <dd className="num">{value}</dd>
      {under && <dd className="subtle">{under}</dd>}
    </div>
  );
  return (
    <section className="cashback" aria-label="Cash back">
      <div className="cashback-head">
        <strong>Cash back</strong>
        <span className="subtle">{c.pct !== null ? `${c.pct}% on every purchase` : "Rate not set"}</span>
      </div>
      <dl className="cashback-stats">
        {c.pct !== null && stat(
          c.last_cashout ? "Since cashing out" : "Earned so far",
          own(c.since_earned_cents ?? 0),
          `on ${own(c.since_spent_cents)} of purchases`,
        )}
        {c.pct !== null && stat("This month", own(c.month_earned_cents ?? 0), `on ${own(c.month_spent_cents)}`)}
        {c.pct !== null && stat(`In ${year}`, own(c.year_earned_cents ?? 0), `on ${own(c.year_spent_cents)}`)}
        {stat(
          `Cashed out in ${year}`,
          own(c.cashed_out_year_cents),
          c.cashed_out_cents !== c.cashed_out_year_cents ? `${own(c.cashed_out_cents)} in all` : undefined,
        )}
      </dl>
      {c.pct === null ? (
        <p className="hint" style={{ margin: 0 }}>Add the card's cash back % under Edit card to see what you earn on purchases.</p>
      ) : (
        <p className="hint" style={{ margin: 0 }}>
          Earned is an estimate from the purchases you've added with this card. Your card's app has the exact amount.
        </p>
      )}
      {c.cashouts.length > 0 && (
        <ol className="activity-list">
          {c.cashouts.slice(0, 5).map((o) => (
            <li key={o.id} className="activity-item pressable" aria-label="Edit this cash-out" {...pressRow(() => onOpen(o.id))}>
              <span className="activity-date">{dateCompact(o.date)}</span>
              <span className="activity-main">
                {o.statement_credit ? "Statement credit" : o.into ? `Cashed out to ${o.into}` : "Cashed out"}
              </span>
              <span className="num amount-income" style={{ whiteSpace: "nowrap" }}>
                +{own(o.amount_cents)}
                <span className="row-chevron" aria-hidden="true">›</span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** Cash back you cashed out: income into a bank account, or a statement credit on the card. */
function CashOutSheet({ card, version, onClose, onSaved }: { card: NetWorthLine; version: number; onClose: () => void; onSaved: () => void }) {
  const holdings = useAsync(api.holdings, [version]);
  // Same currency as the card, so the amount means the same thing on both ends.
  const banks = (holdings.data ?? []).filter((h) => h.asset_type === "cash" && !h.is_card && h.currency === card.currency);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayIso());
  const [into, setInto] = useState<string | null>(null); // an account id, or "none"
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = into ?? String(banks[0]?.id ?? card.id);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.cashOut(card.id, { amount, occurred_on: date, account_id: chosen === "none" ? null : Number(chosen) });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Sheet title={`Cash out from ${card.name}`} onClose={onClose}>
      <form className="form" onSubmit={save}>
        <div className="field-row">
          <label className="field">
            <span>Amount</span>
            <div className="money-input">
              <i>{currencySymbol(card.currency)}</i>
              <input type="text" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" required autoFocus />
            </div>
          </label>
          <label className="field">
            <span>Date</span>
            <DateInput value={date} onChange={setDate} />
          </label>
        </div>
        <label className="field">
          <span>Where it went</span>
          <select value={chosen} onChange={(e) => setInto(e.target.value)}>
            {banks.map((b) => <option key={b.id} value={b.id}>{accountLabel(b)}</option>)}
            <option value={card.id}>This card, as a statement credit</option>
            <option value="none">Not one of my accounts</option>
          </select>
        </label>
        <p className="hint" style={{ margin: 0 }}>
          {chosen === String(card.id)
            ? "A statement credit lowers what you owe on the card."
            : "It's added as income (Cash back), so that account's balance goes up."}
        </p>
        {error && <p className="message error" style={{ margin: 0 }}>{error}</p>}
        <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Record cash-out"}</button>
      </form>
    </Sheet>
  );
}

/** "NT$31,650 · updated Nov 22 · −NT$350 since" -- in the account's own currency. */
function BalanceNote({ line }: { line: NetWorthLine }) {
  const foreign = line.currency !== "USD";
  const own = (cents: number) => moneyIn(cents, line.currency);
  const balance = foreign && line.balance_cents !== null ? `${own(line.balance_cents)} · ` : "";
  if (!line.balance_as_of) return <div className="subtle">{balance}Update the balance to start following it</div>;
  const change = line.balance_change_cents;
  return (
    <div className="subtle">
      {balance}Updated {dateLabel(line.balance_as_of)}
      {change !== 0 && ` · ${change > 0 ? "+" : ""}${own(change)} since`}
    </div>
  );
}

function EditHoldingSheet({ line, onClose, onSaved }: { line: NetWorthLine; onClose: () => void; onSaved: () => void }) {
  const priced = isPriced(line);
  const cash = line.asset_type === "cash";
  const card = line.is_card;
  const hasSymbol = line.asset_type === "stock" || line.asset_type === "crypto";
  const [name, setName] = useState(line.name);
  const [symbol, setSymbol] = useState(line.symbol ?? "");
  const [qty, setQty] = useState(String(line.quantity));
  // Cash shows the balance now (with linked transactions), in the account's
  // own currency; saving a new one makes that the starting point. A card
  // shows what you owe (its balance, the other way round).
  const balance = (cash ? line.balance_cents : line.manual_value_cents) ?? 0;
  const startValue = ((card ? -balance : balance) / 100).toFixed(2);
  const [value, setValue] = useState(startValue);
  const startPct = line.cashback_pct !== null ? String(line.cashback_pct) : "";
  const [pct, setPct] = useState(startPct);
  const startDue = line.due_day !== null ? String(line.due_day) : "";
  const [dueDay, setDueDay] = useState(startDue);
  const [boughtOn, setBoughtOn] = useState(line.bought_on ?? "");
  const [avgPrice, setAvgPrice] = useState(
    line.cost_basis_cents !== null && line.quantity ? (line.cost_basis_cents / 100 / line.quantity).toFixed(2) : "",
  );
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const originalValue = startValue;

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.updateHolding(line.id, {
        name,
        ...(hasSymbol ? { symbol } : {}),
        ...(priced
          ? { quantity: Number(qty.replace(/,/g, "")), bought_on: boughtOn, avg_price: avgPrice }
          // Only send the balance if it changed, so saving a rename doesn't reset the "as of" date.
          : value !== originalValue ? { value } : {}),
        ...(card && pct.trim() !== startPct ? { cashback_pct: pct.trim() } : {}),
        ...(card && dueDay.trim() !== startDue ? { due_day: Number(dueDay.trim() || 0) } : {}),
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
      await api.removeHolding(line.id);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const unit = line.asset_type === "gold" ? "Troy ounces" : line.asset_type === "crypto" ? "Amount owned" : "Shares";
  return (
    <Sheet title={priced ? `Edit this purchase of ${line.name}` : `Edit ${line.name}`} onClose={onClose}>
      <form className="form" onSubmit={save}>
        <label className="field">
          <span>Name</span>
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        {hasSymbol && (
          <label className="field">
            <span>Symbol</span>
            <input type="text" value={symbol} onChange={(e) => setSymbol(e.target.value)} autoCapitalize="characters" required />
          </label>
        )}
        {priced ? (
          <>
            <label className="field">
              <span>{unit}</span>
              <input type="text" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} required />
            </label>
            <div className="field-row">
              <label className="field">
                <span>Bought on</span>
                <DateInput value={boughtOn} onChange={setBoughtOn} />
              </label>
              <label className="field">
                <span>Price paid each</span>
                <div className="money-input">
                  <i>$</i>
                  <input type="text" inputMode="decimal" value={avgPrice} onChange={(e) => setAvgPrice(e.target.value)} placeholder="per unit" />
                </div>
              </label>
            </div>
            <p className="hint" style={{ margin: 0 }}>
              Bought more later? Add it as another purchase instead. Leave both blank to stop tracking this one's gain.
            </p>
          </>
        ) : (
          <label className="field">
            <span>{card ? "Owed today" : cash ? "Balance today" : "Current value"}</span>
            <div className="money-input">
              <i>{currencySymbol(line.currency)}</i>
              <input type="text" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} required />
            </div>
            {cash && (
              <span className="hint">
                {line.balance_as_of ? `Includes linked transactions since ${dateLabel(line.balance_as_of)}. ` : ""}
                {card
                  ? "Change it to match your card's app, and it'll follow your purchases and payments from today."
                  : "Change it to match your bank, and it'll follow your transactions from today."}
              </span>
            )}
          </label>
        )}
        {card && (
          <div className="field-row">
            <label className="field">
              <span>Cash back on every purchase</span>
              <div className="money-input percent-input">
                <input type="text" inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} placeholder="1.5" />
                <i>%</i>
              </div>
            </label>
            <DueDayField value={dueDay} onChange={setDueDay} />
          </div>
        )}
        {error && <p className="message error" style={{ margin: 0 }}>{error}</p>}
        <button className="btn btn-primary" type="submit" disabled={busy}>Save</button>
        <div className="sheet-danger">
          {confirmRemove ? (
            <>
              <span className="subtle">
                Remove {priced ? "this purchase" : line.name}?
                {cash && " Its transactions stay; they just won't be linked to it."}
              </span>
              <button type="button" className="btn btn-small btn-danger" onClick={remove} disabled={busy}>Remove</button>
              <button type="button" className="btn btn-small" onClick={() => setConfirmRemove(false)}>Keep</button>
            </>
          ) : (
            <button type="button" className="btn-link danger-link" onClick={() => setConfirmRemove(true)}>
              {priced ? "Remove this purchase" : card ? "Remove card" : "Remove holding"}
            </button>
          )}
        </div>
      </form>
    </Sheet>
  );
}
