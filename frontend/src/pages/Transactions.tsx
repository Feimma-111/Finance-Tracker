import { useState, type ReactNode } from "react";
import { api, CSV_EXPORT_URL, type Transaction, type TransferItem } from "../api";
import { accountLabel, useCashAccounts } from "../components/AccountField";
import { RecurringList } from "../components/RecurringList";
import { SubscriptionSuggestions } from "../components/Subscriptions";
import { TransactionList } from "../components/TransactionList";
import { TransferSheet } from "../components/TransferSheet";
import { dateLabel, moneyIn, monthLabel } from "../format";
import { pressRow, useAsync } from "../hooks";
import { TabIcons } from "../icons";
import { AnimatedNumber, SkeletonRows } from "../motion";
import { transactionMatcher } from "../search";

export function Transactions({ version, onChanged }: { version: number; onChanged: () => void }) {
  const [month, setMonth] = useState<string>(""); // "" = all time
  const [search, setSearch] = useState("");
  // Filters: "" = everything. Account is an id, or "none" for ones not linked to an account.
  const [account, setAccount] = useState("");
  const [category, setCategory] = useState("");
  const [kind, setKind] = useState("");
  const months = useAsync(api.months, [version]);
  // Kept with the month it's for: while another month loads, the list still shows this one.
  const list = useAsync(async () => ({ month, ...(await api.transactions(month || null)) }), [month, version]);
  const accounts = useCashAccounts(version);

  // Name, category, or amount ("coffee", "12.50", ">100", "50-100"); see search.ts.
  const needle = search.trim();
  const all = list.data?.items ?? [];
  const categories = [...new Set(all.map((t) => t.category))].sort((a, b) => a.localeCompare(b));
  const filtered = (t: Transaction) =>
    (!account || (account === "none" ? t.account_id === null : t.account_id === Number(account))) &&
    (!category || t.category === category) &&
    (!kind || t.kind === kind);
  const items = all.filter(transactionMatcher(needle)).filter(filtered);
  const filtering = !!(account || category || kind);
  const clearFilters = () => {
    setAccount("");
    setCategory("");
    setKind("");
  };
  const view = JSON.stringify([list.data?.month, needle, account, category, kind]);
  const spent = items.filter((t) => t.kind === "expense").reduce((s, t) => s + t.amount_cents, 0);
  const income = items.filter((t) => t.kind === "income").reduce((s, t) => s + t.amount_cents, 0);

  return (
    <>
      <h1 className="page-title">Transactions</h1>
      <div className="grid grid-3">
        <div className="stack span-2" style={{ alignContent: "start" }}>
          <div className="toolbar">
            <label className="search-field">
              {TabIcons.search}
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by name or amount (coffee, 12.50, >100)"
                aria-label="Search transactions by name, category, or amount"
              />
            </label>
            <select aria-label="Month" value={month} onChange={(e) => setMonth(e.target.value)}>
              <option value="">All time</option>
              {months.data?.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
            </select>
          </div>
          <div className="filters" role="group" aria-label="Filters">
            <select aria-label="Account" value={account} onChange={(e) => setAccount(e.target.value)}
              className={account ? "active" : undefined}>
              <option value="">All accounts</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
              <option value="none">Not from an account</option>
            </select>
            <select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}
              className={category ? "active" : undefined}>
              <option value="">All categories</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <select aria-label="Type" value={kind} onChange={(e) => setKind(e.target.value)}
              className={kind ? "active" : undefined}>
              <option value="">Spending and income</option>
              <option value="expense">Spending only</option>
              <option value="income">Income only</option>
            </select>
            {filtering && <button className="btn-link" type="button" onClick={clearFilters}>Clear filters</button>}
          </div>
          {list.data && (
            <div className="summary-strip">
              <span><strong><AnimatedNumber value={items.length} format={String} /></strong> transactions</span>
              <span>Spent <strong><AnimatedNumber value={spent} /></strong></span>
              <span>Income <strong className="amount-income"><AnimatedNumber value={income} /></strong></span>
              <a className="btn btn-small" href={CSV_EXPORT_URL} download>Export CSV</a>
            </div>
          )}
          <div className={`card ${list.loading && list.data ? "refreshing" : ""}`}>
            {list.error && <p className="message error">{list.error}</p>}
            {!list.data && !list.error && <SkeletonRows rows={7} />}
            {list.data && (
              <TransactionList
                items={items}
                onChanged={onChanged}
                view={view}
                empty={
                  needle || filtering ? (
                    <Empty icon={TabIcons.search}
                      title={needle ? `Nothing matches “${needle}”` : "Nothing matches these filters"}
                      hint={filtering && needle ? "The filters above are narrowing it too." : "Try a name, a category, or an amount like >100."}>
                      <button className="btn btn-small" type="button" onClick={() => {
                        setSearch("");
                        clearFilters();
                      }}>
                        {needle && filtering ? "Clear search and filters" : needle ? "Clear search" : "Clear filters"}
                      </button>
                    </Empty>
                  ) : (
                    <Empty icon={TabIcons.transactions} title={month ? "Nothing this month" : "No transactions yet"}
                      hint="Press Add to record one." />
                  )
                }
              />
            )}
          </div>
        </div>
        <div className="card" style={{ alignSelf: "start" }}>
          <SubscriptionSuggestions version={version} onChanged={onChanged} />
          <div className="card-head">
            <h2 className="card-title">Recurring</h2>
            <span className="card-subtitle">Added automatically when due</span>
          </div>
          <RecurringList version={version} onChanged={onChanged} />
          <TransferList version={version} onChanged={onChanged} />
        </div>
      </div>
    </>
  );
}

/** Nothing in the list: why, and a way back. */
function Empty({ icon, title, hint, children }: { icon: ReactNode; title: string; hint: string; children?: ReactNode }) {
  return (
    <div className="empty-state" role="status">
      <span className="empty-icon" aria-hidden="true">{icon}</span>
      <strong>{title}</strong>
      <span>{hint}</span>
      {children}
    </div>
  );
}

/** Moves between your own accounts. They aren't spending, so they live here, not in the list.
    Click one to change or delete it. */
function TransferList({ version, onChanged }: { version: number; onChanged: () => void }) {
  const list = useAsync(api.transfers, [version]);
  const [editing, setEditing] = useState<TransferItem | null>(null);
  if (!list.data?.length) return null;

  return (
    <div style={{ marginTop: 22 }}>
      <div className="card-head">
        <h2 className="card-title">Transfers</h2>
        <span className="card-subtitle">Between your accounts · not spending</span>
      </div>
      <ul className="transfer-list">
        {list.data.slice(0, 20).map((t) => (
          <li key={t.id} className="pressable" {...pressRow(() => setEditing(t))}
            aria-label={`Edit transfer from ${t.from_name} to ${t.to_name}`}>
            <div>
              {t.from_name} → {t.to_name}
              <div className="subtle">{dateLabel(t.occurred_on)}{t.note && ` · ${t.note}`}</div>
            </div>
            <div className="right num">
              {moneyIn(t.from_cents, t.from_currency)}
              {t.from_currency !== t.to_currency && <div className="subtle">{moneyIn(t.to_cents, t.to_currency)}</div>}
            </div>
            <span className="row-chevron" aria-hidden="true">›</span>
          </li>
        ))}
      </ul>
      {editing && (
        <TransferSheet
          transfer={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onChanged();
          }}
        />
      )}
    </div>
  );
}
