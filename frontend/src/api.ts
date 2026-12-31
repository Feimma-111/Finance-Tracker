// Typed wrappers around the Python REST API (finance_tracker/api.py).
// Every screen talks to the backend through this file only.

export type Kind = "expense" | "income";
export type AssetType = "cash" | "stock" | "crypto" | "gold" | "other";

export interface Transaction {
  id: number;
  description: string;
  amount_cents: number;
  category: string;
  occurred_on: string; // YYYY-MM-DD
  kind: Kind;
  recurring_id: number | null; // set when a recurring rule created it
  account_id: number | null; // the cash account it came out of / went into
  currency: string; // what it was paid in (its account's currency); amount_cents is always USD
  paid_cents: number; // the amount in that currency
}

export type Frequency = "weekly" | "biweekly" | "monthly" | "yearly";

export interface RecurringRule {
  id: number;
  description: string;
  amount_cents: number;
  category: string;
  kind: Kind;
  frequency: Frequency;
  start_on: string;
  next_due: string;
  active: boolean;
  account_id: number | null;
  currency: string; // amount_cents is in this currency
}

export interface Settings {
  theme: "system" | "light" | "dark";
  database: string;
  ai_url: string; // "" = AI analyst not set up
  ai_model: string;
  ai_backup_url: string; // "" = no backup: Ollama to use when the PC doesn't answer
  ai_backup_model: string;
  covered_categories: string[]; // expenses someone else pays for (e.g. a family member pays rent)
  covered_note: string;
  covered_income_categories: string[]; // income that pays for the covered costs (e.g. money from parents)
  display_currency: string; // amounts are shown in this (USD by default)
  travel_account_id: number | null; // travel mode: new transactions default to this account
  currencies: { code: string; symbol: string; decimals: number }[];
  income: Income;
}

export type PaySchedule = "biweekly" | "semimonthly" | "weekly" | "monthly";

/** Your pay, for the savings check. monthly_cents is take-home, in ``currency``. */
export interface Income {
  hourly_cents: number | null;
  currency: string;
  hours_per_week: number | null;
  tax_pct: number; // everything taken out, all in
  fica_exempt: boolean | null; // no Social Security or Medicare comes out; null = never set
  pay_schedule: PaySchedule | null; // how often you're paid; null = not set
  per_paycheck_cents: number | null; // take-home per paycheck, in ``currency``
  monthly_cents: number | null;
}

/** Your next paycheck, before it's paid: extra context for the AI. Amounts are in ``currency`` (your pay's). */
export interface Paycheck {
  pay_on: string;
  days_until: number; // negative once pay day has passed
  cents: number; // the pay for the hours
  extra_cents: number; // one-time amount paid with it (a refund, a bonus); 0 if none
  extra_note: string; // what that is
  total_cents: number; // everything that comes in
  currency: string;
  estimated: boolean; // worked out from hours x your hourly pay, not typed in
  hours: number | null;
  per_hour_cents: number | null; // take-home per hour of work
  deducted_pct: number | null; // share of hours x hourly pay that came out (taxes and so on)
}

/** A savings goal. Amounts are USD cents unless they say "set" (as entered, in ``currency``). */
export interface Goal {
  id: number;
  rank: number; // 1 = gets money first
  color: string; // its Google Calendar color name, e.g. "peacock" (see GOAL_COLORS in GoalsCard)
  waiting_for: string | null; // the goal above it on the same account that has to be reached first
  name: string;
  currency: string;
  target_set_cents: number;
  saved_set_cents: number;
  target_date: string | null;
  account_id: number | null; // progress = this account's balance
  account_name: string | null;
  target_cents: number | null;
  saved_cents: number | null;
  left_cents: number | null;
  share: number | null;
  per_month_cents: number | null; // to reach it by its date
  months_left: number | null;
  per_paycheck_cents: number | null; // from each paycheck, when you've said how often you're paid
  paychecks_left: number | null; // paychecks before its date
}
export interface GoalInput {
  name: string;
  target: string;
  currency: string;
  target_date?: string;
  account_id?: number | null;
  saved?: string;
  color?: string; // blank: a new goal gets one picked, an edit keeps its own
}
/** The expense a goal turned into, and what restoreGoal needs to undo it. */
export interface GotGoal {
  transaction: Transaction;
  undo: { transaction_id: number; goal: Record<string, unknown> };
}
export interface SavingsCheck {
  created_at: string;
  model: string;
  review: { headline: string; can_save: string[]; goals: string[]; ideas: string[] };
  facts: string;
}

/** One Ollama: does it answer, and which model would it use? */
export interface OllamaCheck {
  url: string;
  reachable: boolean;
  models: string[];
  model: string | null;
  sizes?: Record<string, string>; // model -> "9.0B"; the list is biggest first
  error?: string;
}

/** The top-level fields describe the Ollama in use: the PC, or the backup when the PC can't run a model. */
export interface AiStatus extends OllamaCheck {
  configured: boolean;
  on_backup: boolean;
  main: OllamaCheck | null; // the PC (null = not set up)
  backup: OllamaCheck | null;
}

/** One lookup the AI made to answer (the result is left out while it's still answering). */
export interface ChatStep {
  tool: string;
  arguments: Record<string, unknown>;
  result?: Record<string, unknown>;
}

export interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
  model: string; // answers: which model wrote it
  steps: ChatStep[]; // answers: the lookups behind it
  unverified: string[]; // answers: numbers in it the app didn't work out
  created_at: string;
}

/** "ask" is a chat you started; the others continue something the AI wrote. */
export type ChatKind = "ask" | "review" | "focus" | "savings" | "holdings";

export interface ChatSummary {
  id: number;
  title: string;
  kind: ChatKind;
  about_key: string | null;
  created_at: string;
  updated_at: string;
  messages: number;
}

export interface Chat extends Omit<ChatSummary, "messages"> {
  analysis: string; // what the AI wrote that this chat continues ("" for one you started)
  context: string; // the facts it was written from
  model: string;
  messages: ChatMessage[];
}

/** Something the AI wrote, to start (or reopen: same key) a chat about it. */
export interface ChatAbout {
  kind: Exclude<ChatKind, "ask">;
  key: string; // one chat per analysis
  title: string;
  analysis: string; // what it wrote, as plain text (Markdown is fine)
  facts: string;
  model: string;
}

/** What the server streams back while the AI answers. */
export type ChatEvent =
  | { delta: string }
  | { restart: true }
  | { step: ChatStep }
  | { done: true; messages: [ChatMessage, ChatMessage]; chat: Pick<Chat, "id" | "title" | "kind" | "updated_at"> }
  | { error: string };

export interface ImportMapping {
  date: string | null;
  description: string | null;
  amount: string | null; // one signed column...
  debit: string | null; // ...or separate money-out / money-in columns
  credit: string | null;
  category: string | null;
  kind: string | null;
}

export interface ImportOptions {
  date_format: string; // "auto" or e.g. "MM/DD/YYYY"
  positive_is: "income" | "expense";
  default_category: string;
}

export interface ImportPreview {
  headers: string[];
  mapping: ImportMapping;
  total_rows: number;
  date_format_choices: string[];
  date_formats: string[]; // the formats that fit this file
  problem: string | null; // set when the mapping can't work yet
  date_format?: string;
  ready?: number;
  duplicates?: number;
  error_count?: number;
  errors?: string[];
  sample?: { line: number; date: string; description: string; category: string; amount_cents: number; kind: Kind }[];
}

export interface ImportResult {
  imported: number;
  duplicates: number;
  error_count: number;
  errors: string[];
}

export interface ReviewText {
  headline: string;
  observations: string[];
  suggestions: string[];
}

export interface SavedReview {
  month: string;
  created_at: string; // ISO timestamp, UTC
  model: string;
  review: ReviewText;
  facts: string; // exactly what the model was shown
  outdated?: boolean; // data or covered expenses changed after it was written
}

/** The AI's look at only the chosen categories (kept for the browser session, not saved). */
export interface FocusResult {
  month: string;
  categories: string[];
  created_at: string; // ISO timestamp, UTC
  model: string;
  review: ReviewText;
  facts: string;
}

export interface Summary {
  month: string;
  current_month: string;
  spent_cents: number;
  income_cents: number;
  net_cents: number;
  transaction_count: number;
}

export interface CategoryReport {
  month: string | null;
  total_cents: number;
  items: { category: string; total_cents: number; share: number }[];
}

/** One category's spending, grouped by what was bought ("Boba ×3"). */
export interface PurchaseReport {
  month: string | null;
  category: string;
  total_cents: number;
  count: number; // purchases in all
  items: { description: string; count: number; total_cents: number; share: number }[];
}

export interface MonthRow {
  month: string;
  total_cents: number;
  z_score: number | null;
  label: string;
  in_progress: boolean;
}

export interface MonthlyReport {
  mean_cents: number | null;
  stdev_cents: number | null;
  months: MonthRow[];
}

export interface Pace {
  month: string;
  previous_month: string;
  days_in_month: number;
  through_day: number; // last day included (today, for the current month)
  in_progress: boolean;
  controlled: boolean; // covered categories left out
  covered_categories: string[];
  categories: string[] | null; // only these categories (null = all)
  this_month: { day: number; cumulative_cents: number }[];
  last_month: { day: number; cumulative_cents: number }[];
  spent_cents: number;
  last_month_same_point_cents: number;
  last_month_total_cents: number;
  difference_cents: number;
}

export interface Holding {
  id: number;
  asset_type: AssetType;
  name: string;
  symbol: string | null;
  quantity: number;
  manual_value_cents: number | null;
  bought_on: string | null; // investments: first bought
  cost_basis_cents: number | null; // investments: total paid for the quantity held
  balance_as_of: string | null; // cash: the day the balance was checked
  currency: string; // cash: the balance's currency
  is_card: boolean; // a credit card: a cash account whose balance is what you owe (negative)
  cashback_pct: number | null; // a card's cash back on every purchase, e.g. 1.5
  due_day: number | null; // a card's payment due day of the month (31 = the month's last day)
}

/** A card's next payment: when it's due, what's owed now (in the card's currency), and whether a
    payment has been recorded since the last due date. */
export interface CardDue {
  card_id: number;
  name: string;
  currency: string;
  due_day: number;
  balance_as_of: string | null; // when what's owed was last entered
  next_due: string; // YYYY-MM-DD
  days_left: number;
  owed_cents: number;
  paid_cents: number;
  paid: boolean;
}

/** Something you add often: one tap fills the add form with it. */
export interface FrequentEntry {
  description: string;
  category: string;
  account_id: number | null;
  paid_cents: number; // the usual amount, in ``currency``
  currency: string;
  uses: number;
}

/** A run of charges that looks like a subscription but isn't a recurring rule yet. */
export interface Subscription {
  description: string;
  category: string;
  frequency: Frequency;
  paid_cents: number; // the latest charge, in ``currency``
  currency: string;
  amount_cents: number; // the same in US cents
  count: number;
  last_on: string;
  next_on: string;
  latest_id: number; // a rule made from this charge continues from it
}

/** A card's cash back, in the card's currency. "Earned" is estimated from the
    purchases linked to it (null until its rate is set); "cashed out" is real. */
export interface Cashback {
  pct: number | null;
  month_spent_cents: number;
  month_earned_cents: number | null;
  year_spent_cents: number;
  year_earned_cents: number | null;
  since_spent_cents: number; // since the last cash-out (everything, if none)
  since_earned_cents: number | null; // roughly what's waiting to be cashed out
  last_cashout: string | null;
  cashed_out_year_cents: number;
  cashed_out_cents: number;
  cashouts: { id: number; date: string; amount_cents: number; into: string | null; statement_credit: boolean }[];
}

export interface NetWorthLine extends Holding {
  value_cents: number | null;
  unit_price: number | null;
  note: string;
  balance_cents: number | null; // cash: the balance now, in the account's currency (value_cents is USD)
  balance_change_cents: number; // cash: moved by linked transactions and transfers since balance_as_of
}

/** One line under a holding's dropdown. Amounts are in the holding's currency, signed. */
export interface ActivityItem {
  type: "expense" | "income" | "transfer" | "bought";
  id: number;
  date: string | null;
  description: string;
  category: string | null; // a transfer's note
  amount_cents: number | null;
  quantity?: number;
  counted: boolean; // false: already part of the balance you entered
}
export interface HoldingActivity {
  holding: Holding;
  items: ActivityItem[];
  balance: { date: string; amount_cents: number | null } | null; // when the balance was last entered
  cashback: Cashback | null; // credit cards only
}

/** A monthly spending cap on one category. Amounts are USD cents unless noted. */
export interface Cap {
  category: string;
  cap_cents: number;
  spent_cents: number;
  left_cents: number; // negative when over
  share: number; // spent / cap
  status: "ok" | "near" | "over";
  set_cents: number; // the cap as you set it...
  set_currency: string; // ...in this currency
}
export interface Caps {
  month: string;
  month_share: number; // how much of the month has gone, 0-1
  caps: Cap[];
}

/** Money moved between two of your own accounts (not spending or income). */
export interface TransferItem {
  id: number;
  occurred_on: string;
  from_account_id: number;
  from_name: string;
  from_currency: string;
  from_cents: number;
  to_account_id: number;
  to_name: string;
  to_currency: string;
  to_cents: number;
  note: string;
}

export interface NetWorth {
  total_cents: number;
  liquid_cents: number; // every cash account together (not credit cards)
  cards_cents: number; // every credit card together: negative = what you owe
  complete: boolean;
  change_cents: number | null;
  change_since: string | null;
  by_type: { asset_type: AssetType; value_cents: number }[];
  lines: NetWorthLine[];
}

export interface Snapshot {
  date: string;
  total_cents: number;
}

export interface Quote {
  symbol: string;
  price: number;
  currency: string;
  fetched_at: string;
  stale: boolean;
}

export interface NewTransaction {
  description: string;
  amount: string;
  category: string;
  occurred_on: string;
  kind: Kind;
  account_id?: number | null;
}

export interface NewHolding {
  asset_type: AssetType;
  name?: string;
  symbol?: string;
  quantity?: number;
  value?: string;
  bought_on?: string;
  avg_price?: string; // price paid per share / unit
  currency?: string; // cash accounts
  is_card?: boolean; // a credit card (asset_type "cash"): value is what you owe
  cashback_pct?: string; // a card's cash back on every purchase, e.g. "1.5"
  due_day?: number; // a card's payment due day of the month
}

export type Period = "1W" | "1M" | "3M" | "YTD" | "1Y" | "ALL";
export interface Change {
  change_cents: number;
  pct: number | null;
}
export interface PortfolioHolding extends Holding {
  value_cents: number | null;
  unit_price?: number | null;
  avg_price?: number | null;
  total?: Change | null; // since buying (needs what you paid)
  period?: Change | null;
  today?: Change | null;
  note: string;
}
/** One investment with all its purchases together. Amounts are USD cents. */
export interface Position {
  key: string; // "stock:AAPL"
  name: string;
  asset_type: AssetType;
  symbol: string | null;
  lot_ids: number[]; // the purchases (holdings), biggest first
  quantity: number;
  value_cents: number;
  cost_cents: number | null; // null if any purchase's price isn't recorded
  avg_price: number | null;
  first_bought: string | null;
  total: Change | null;
  period: Change | null;
  today: Change | null;
}
export interface Portfolio {
  period: Period;
  start: string;
  value_cents: number;
  cost_cents: number | null;
  total: Change | null;
  period_change: Change | null;
  today: Change | null;
  holdings: PortfolioHolding[]; // each purchase
  positions: Position[]; // each investment, purchases together
  series: { date: string; value_cents: number }[];
}

/** The AI's look at your investments and the market (kept for the browser session). */
export interface HoldingsReview {
  created_at: string;
  model: string;
  review: { headline: string; holdings: string[]; market: string[]; keep_in_mind: string[] };
  facts: string;
}

/** A deleted transaction, as the server returned it, for undo. */
export interface DeletedTransaction extends Transaction {
  original_cents: number | null;
  cashback_card_id: number | null;
}

/** A deleted transfer, as the server returned it, for undo. */
export interface DeletedTransfer extends TransferItem {
  created_at: string; // when it was first entered: decides whether a balance already includes it
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export const LOCKED_EVENT = "finance-tracker:locked";

/* Works while the Mac sleeps: the service worker (public/sw.js) keeps a copy
   of what you last saw. When the Mac doesn't answer, it hands that copy back
   with an X-Offline-Copy header, and the app shows a banner instead of errors.
   OFFLINE_EVENT carries when the copy was saved, or null once the Mac answers. */
export const OFFLINE_EVENT = "finance-tracker:offline";
export const API_CACHE = "finance-api-v1";
let offlineSince: string | null = null;

function noteConnection(response: Response) {
  if (response.headers.get("X-Mac-Away")) return; // the service worker's stand-in answer: no news either way
  const copy = response.headers.get("X-Offline-Copy") ? response.headers.get("X-Saved-At") ?? "" : null;
  if (copy === offlineSince) return;
  offlineSince = copy;
  window.dispatchEvent(new CustomEvent(OFFLINE_EVENT, { detail: copy }));
}

/** When the copy on screen was saved, or null while the Mac answers. */
export const offlineCopy = () => offlineSince;

/** "Try again": have the service worker ask the Mac first again, instead of going straight to the copy. */
export function retryConnection() {
  navigator.serviceWorker?.controller?.postMessage("retry");
}

/** Forget the saved copy (on lock or sign-out), so nobody sees it without the passcode. */
export function forgetSavedCopy() {
  if ("caches" in window) caches.delete(API_CACHE).catch(() => {});
}

export interface AuthStatus {
  passcode_set: boolean;
  signed_in: boolean;
}

const MAC_AWAY = "Your Mac is asleep or offline, so changes can't be saved right now. Try again once it's back.";
const NO_MAC = "Can't reach your Mac. It may be asleep, or the app isn't running on it.";

/** Note whether the Mac answered, handle being signed out, and throw if the request failed. */
async function check(path: string, response: Response): Promise<void> {
  noteConnection(response);
  if (response.status === 401 && !path.startsWith("/api/auth/")) {
    // Signed out (session expired, or locked from another tab): show the lock screen.
    forgetSavedCopy();
    window.dispatchEvent(new Event(LOCKED_EVENT));
  }
  if (!response.ok) {
    // 502 and 504 without our own explanation: `tailscale serve` (or another proxy) answered, but the app
    // behind it didn't. It's restarting, usually.
    let message = response.status === 502 || response.status === 504 ? NO_MAC : `${response.status} ${response.statusText}`;
    try {
      message = describeDetail((await response.json()).detail) ?? message;
    } catch {
      // body wasn't JSON; keep the status text
    }
    throw new ApiError(message, response.status);
  }
}

const WRITE_WAIT_MS = 4000;
const PING_WAIT_MS = 3000;

/** A change, given up on once the server is gone, so it doesn't hang for minutes. How long the change itself
    takes doesn't matter (an AI review can take a while): after a few seconds, this only checks that the server
    still answers. /sw.js because the service worker leaves it alone, so a kept copy can't answer instead. */
async function send(path: string, init: RequestInit): Promise<Response> {
  const gone = new AbortController();
  const timer = window.setTimeout(async () => {
    try {
      const ping = await fetch("/sw.js", { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(PING_WAIT_MS) });
      if (!ping.ok) gone.abort();
    } catch {
      gone.abort();
    }
  }, WRITE_WAIT_MS);
  try {
    return await fetch(path, { ...init, signal: gone.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const writing = (init?.method ?? "GET") !== "GET";
  if (writing && offlineSince !== null) {
    // Showing the saved copy: the Mac isn't answering, so a change would hang, then fail.
    throw new Error(MAC_AWAY);
  }
  let response: Response;
  try {
    const full = { ...init, headers: { "Content-Type": "application/json", ...init?.headers } };
    response = await (writing ? send(path, full) : fetch(path, full));
  } catch {
    throw new Error(NO_MAC);
  }
  await check(path, response);
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

/**
 * Ask in a chat. The answer comes back a line of JSON at a time while the AI
 * writes it; each line is handed to ``onEvent`` as it arrives.
 */
export async function streamChat(
  chatId: number, content: string, onEvent: (event: ChatEvent) => void, signal?: AbortSignal,
): Promise<void> {
  if (offlineSince !== null) throw new Error(MAC_AWAY);
  const path = `/api/chats/${chatId}/messages`;
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content }), signal,
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new Error(NO_MAC);
  }
  await check(path, response);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const flush = (last: boolean) => {
    const lines = buffer.split("\n");
    buffer = last ? "" : lines.pop()!;
    for (const line of lines) if (line.trim()) onEvent(JSON.parse(line) as ChatEvent);
  };
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      throw new Error("Lost the connection to your Mac while the AI was answering. Nothing was saved.");
    }
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    flush(false);
  }
  buffer += decoder.decode();
  flush(true);
}

// FastAPI sends either a string, or (for malformed requests) a list of field errors.
function describeDetail(detail: unknown): string | undefined {
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((d: { loc?: unknown[]; msg?: string }) => `${d.loc?.[d.loc.length - 1] ?? "field"}: ${d.msg}`)
      .join("; ");
  }
  return undefined;
}

function query(params: Record<string, string | undefined | null>): string {
  const entries = Object.entries(params).filter(([, v]) => v) as [string, string][];
  return entries.length ? `?${new URLSearchParams(entries)}` : "";
}

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export const api = {
  authStatus: () => request<AuthStatus>("/api/auth/status"),
  setupPasscode: (passcode: string) => request<AuthStatus>("/api/auth/setup", json("POST", { passcode })),
  login: (passcode: string) => request<AuthStatus>("/api/auth/login", json("POST", { passcode })),
  logout: () => request<{ signed_in: boolean }>("/api/auth/logout", { method: "POST" }),
  changePasscode: (current: string, next: string) =>
    request<{ changed: boolean; signed_out_devices: number }>("/api/auth/change", json("POST", { current, new: next })),

  profile: () => request<{ name: string | null }>("/api/profile"),
  createProfile: (name: string) => request<{ name: string }>("/api/profile", json("POST", { name })),
  renameProfile: (name: string) => request<{ name: string }>("/api/profile", json("PUT", { name })),

  settings: () => request<Settings>("/api/settings"),
  saveSettings: (
    body: Partial<Pick<Settings,
      "theme" | "ai_url" | "ai_model" | "ai_backup_url" | "ai_backup_model" |
      "covered_categories" | "covered_note" | "covered_income_categories" |
      "display_currency" | "travel_account_id">> & {
      income_hourly?: string; income_currency?: string; income_hours_per_week?: number; income_tax_pct?: number;
      income_fica_exempt?: boolean; income_pay_schedule?: PaySchedule | "";
    },
  ) =>
    request<Settings>("/api/settings", json("PUT", body)),

  importPreview: (csv: string, mapping?: ImportMapping, options?: ImportOptions) =>
    request<ImportPreview>("/api/import/preview", json("POST", { csv, mapping, options })),
  importCsv: (csv: string, mapping: ImportMapping, options: ImportOptions) =>
    request<ImportResult>("/api/import", json("POST", { csv, mapping, options })),

  aiStatus: () => request<AiStatus>("/api/ai/status"),
  savedReview: (month: string) => request<{ saved: SavedReview | null }>(`/api/ai/reviews/${month}`),
  createReview: (month: string) => request<SavedReview>(`/api/ai/reviews/${month}`, { method: "POST" }),
  focusReview: (month: string, categories: string[]) =>
    request<FocusResult>("/api/ai/focus", json("POST", { month, categories })),
  aiChanged: () => request<{ changed_at: string | null }>("/api/ai/changed"),
  chats: () => request<ChatSummary[]>("/api/chats"),
  chat: (id: number) => request<Chat>(`/api/chats/${id}`),
  chatAbout: (key: string) => request<{ chat: Chat | null }>(`/api/chats/about${query({ key })}`),
  startChat: (about?: ChatAbout) => request<Chat>("/api/chats", json("POST", about ? { about } : {})),
  deleteChat: (id: number) => request<void>(`/api/chats/${id}`, { method: "DELETE" }),

  recurring: () => request<RecurringRule[]>("/api/recurring"),
  addRecurring: (body: Omit<NewTransaction, "occurred_on"> & { frequency: Frequency; start_on: string }) =>
    request<RecurringRule & { created: number }>("/api/recurring", json("POST", body)),
  updateRecurring: (id: number, body: { active?: boolean; amount?: string }) =>
    request<RecurringRule>(`/api/recurring/${id}`, json("PATCH", body)),
  deleteRecurring: (id: number) => request<void>(`/api/recurring/${id}`, { method: "DELETE" }),

  summary: (month?: string | null) => request<Summary>(`/api/summary${query({ month })}`),
  months: () => request<string[]>("/api/months"),
  categories: (kind: Kind) => request<string[]>(`/api/categories${query({ kind })}`),

  transactions: (month?: string | null) =>
    request<{ items: Transaction[]; total: number }>(`/api/transactions${query({ month, limit: "5000" })}`),
  addTransaction: (body: NewTransaction) => request<Transaction>("/api/transactions", json("POST", body)),
  getTransaction: (id: number) => request<Transaction & { matching: number }>(`/api/transactions/${id}`),
  updateTransaction: (id: number, body: Partial<NewTransaction> & { apply_category_to_matching?: boolean }) =>
    request<Transaction & { also_updated: number }>(`/api/transactions/${id}`, json("PATCH", body)),
  /** Returns everything about it, so restoreTransaction can put it back (undo). */
  deleteTransaction: (id: number) =>
    request<{ deleted: DeletedTransaction }>(`/api/transactions/${id}`, { method: "DELETE" }),
  restoreTransaction: (deleted: DeletedTransaction) =>
    request<Transaction>("/api/transactions/restore", json("POST", deleted)),
  frequent: (kind: Kind) => request<FrequentEntry[]>(`/api/transactions/frequent${query({ kind })}`),
  subscriptions: () => request<Subscription[]>("/api/subscriptions"),
  dismissSubscription: (description: string) =>
    request<void>("/api/subscriptions/dismiss", json("POST", { description })),
  makeRecurring: (id: number, frequency: Frequency, fillMissing: boolean) =>
    request<RecurringRule & { linked: number; created: number }>(
      `/api/transactions/${id}/recurring`, json("POST", { frequency, fill_missing: fillMissing })),

  backups: () => request<Backups>("/api/backups"),
  backupNow: () => request<Backups & { name: string | null }>("/api/backups", { method: "POST" }),

  categoryReport: (month?: string | null) => request<CategoryReport>(`/api/reports/categories${query({ month })}`),
  purchases: (category: string, month?: string | null) =>
    request<PurchaseReport>(`/api/reports/purchases${query({ category, month })}`),
  monthlyReport: () => request<MonthlyReport>("/api/reports/monthly"),
  pace: (month: string, categories?: string[]) => {
    const params = new URLSearchParams({ month });
    categories?.forEach((c) => params.append("category", c));
    return request<Pace>(`/api/reports/pace?${params}`);
  },

  holdings: () => request<Holding[]>("/api/holdings"),
  holdingActivity: (id: number) => request<HoldingActivity>(`/api/holdings/${id}/activity`),
  addHolding: (body: NewHolding) => request<Holding>("/api/holdings", json("POST", body)),
  updateHolding: (
    id: number,
    body: {
      quantity?: number; value?: string; name?: string; symbol?: string; bought_on?: string; avg_price?: string;
      cashback_pct?: string; due_day?: number; // 0 clears the due day
    },
  ) =>
    request<Holding>(`/api/holdings/${id}`, json("PATCH", body)),
  cardsDue: () => request<CardDue[]>("/api/cards/due"),
  /** Cash back you cashed out from a card, into an account (or the card itself: a statement credit). */
  cashOut: (cardId: number, body: { amount: string; occurred_on: string; account_id: number | null }) =>
    request<{ transaction: Transaction; cashback: Cashback }>(`/api/holdings/${cardId}/cashouts`, json("POST", body)),
  removeHolding: (id: number) => request<void>(`/api/holdings/${id}`, { method: "DELETE" }),
  quote: (symbol: string) => request<Quote>(`/api/quotes/${encodeURIComponent(symbol)}`),

  netWorth: () => request<NetWorth>("/api/net-worth"),
  portfolio: (period: Period) => request<Portfolio>(`/api/portfolio${query({ period })}`),
  holdingsReview: () => request<HoldingsReview>("/api/ai/holdings", { method: "POST" }),
  fx: (currency: string) => request<{ currency: string; rate: number }>(`/api/fx${query({ currency })}`),
  caps: (month: string) => request<Caps>(`/api/caps${query({ month })}`),
  suggestCategory: (description: string, kind: Kind) =>
    request<{ category: string | null; count?: number; match?: "same" | "similar" }>(
      `/api/categories/suggest${query({ description, kind })}`),
  goals: () => request<Goal[]>("/api/goals"),
  addGoal: (body: GoalInput) => request<Goal>("/api/goals", json("POST", body)),
  updateGoal: (id: number, body: GoalInput) => request<Goal>(`/api/goals/${id}`, json("PUT", body)),
  /** Every goal's id, top-ranked first. */
  rankGoals: (ids: number[]) => request<Goal[]>("/api/goals/order", json("PUT", { ids })),
  deleteGoal: (id: number) => request<void>(`/api/goals/${id}`, { method: "DELETE" }),
  /** You got it: adds what it cost as an expense and removes the goal, both or neither. */
  gotGoal: (id: number, body: { amount: string; category: string; occurred_on: string; account_id: number | null }) =>
    request<GotGoal>(`/api/goals/${id}/got`, json("POST", body)),
  restoreGoal: (undo: GotGoal["undo"]) => request<Goal>("/api/goals/restore", json("POST", undo)),
  savingsCheck: () => request<SavingsCheck>("/api/ai/savings", { method: "POST" }),
  oneOffDeposits: () => request<Transaction[]>("/api/savings/one-offs"),
  paycheck: () => request<Paycheck | null>("/api/paycheck"),
  savePaycheck: (body: { pay_on: string; hours: number | null; amount: string; extra: string; extra_note: string }) =>
    request<Paycheck>("/api/paycheck", json("PUT", body)),
  clearPaycheck: () => request<void>("/api/paycheck", { method: "DELETE" }),
  saveCaps: (caps: { category: string; amount: string | null }[], currency: string) =>
    request<Caps>("/api/caps", json("PUT", { caps, currency })),
  transfers: () => request<TransferItem[]>("/api/transfers"),
  addTransfer: (body: {
    from_account_id: number; to_account_id: number; amount: string; received?: string; occurred_on: string; note?: string;
  }) => request<TransferItem>("/api/transfers", json("POST", body)),
  /** Returns everything about it, so restoreTransfer can put it back (null if one of its accounts is gone). */
  deleteTransfer: (id: number) =>
    request<{ deleted: DeletedTransfer | null }>(`/api/transfers/${id}`, { method: "DELETE" }),
  restoreTransfer: (deleted: DeletedTransfer) =>
    request<TransferItem>("/api/transfers/restore", json("POST", deleted)),
  getTransfer: (id: number) => request<TransferItem>(`/api/transfers/${id}`),
  updateTransfer: (id: number, body: { amount?: string; received?: string; occurred_on?: string; note?: string }) =>
    request<TransferItem>(`/api/transfers/${id}`, json("PATCH", body)),
  /** Pay a card off in full today: a transfer for exactly what it owes now, worked out by the server. */
  payOff: (cardId: number, fromAccountId: number) =>
    request<TransferItem>(`/api/holdings/${cardId}/payoff`, json("POST", { from_account_id: fromAccountId })),
  netWorthHistory: () => request<Snapshot[]>("/api/net-worth/history"),
};

export const CSV_EXPORT_URL = "/api/transactions.csv";
export const BACKUP_DOWNLOAD_URL = "/api/backups/download";

export interface Backups {
  location: string;
  backups: { name: string; size: number; created: string }[];
}
