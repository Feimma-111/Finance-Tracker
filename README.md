# Finance Tracker

A self-hosted personal finance app. Track spending and income, follow your bank
balances, credit cards, and net worth, and see how your stocks, crypto, and gold
are doing at live market prices. An optional AI analyst runs on a computer you
own through [Ollama](https://ollama.com), so your financial data never goes to
a cloud service.

Use it as a **web app** in the browser or in its own **Mac window**, on your
**phone** (installed to the home screen), or as a **terminal app**. They all
read and write the same SQLite file on your own machine.

**Built with:** Python · FastAPI · SQLite · React · TypeScript · Recharts ·
Ollama. Backed by 300+ tests.

**Contents:**
[Features](#features) ·
[Quick start](#quick-start) ·
[A tour of the app](#a-tour-of-the-app) ·
[The AI analyst](#the-ai-analyst) ·
[How it works](#how-it-works) ·
[Security and privacy](#security-and-privacy) ·
[Running it elsewhere](#running-it-elsewhere) ·
[Development](#development)

---

## Features

| | |
|---|---|
| **Spending** | Transactions with categories, recurring bills, CSV import, transfers, search by name or amount, and filters by account, category, and type. Repeating charges that aren't set up yet are spotted as likely subscriptions. Charts show where the money went and how this month is pacing against last month. |
| **Quick entry** | One tap adds again what you buy often. Amount boxes do math (`18.40+15%` for a tip, `64/3` to split a bill). Deleting has **Undo** instead of "are you sure?". |
| **Accounts** | Bank accounts whose balances follow the transactions you link to them, in US dollars or other currencies. |
| **Credit cards** | What you owe, payments from your bank, the cash back you earn and cash out, and a reminder when a payment is due. |
| **Investments** | Stocks, crypto, and gold priced live, with gains since you bought and over any period (1W to All), Robinhood style. |
| **Planning** | Monthly caps per category, ranked savings goals, your pay and how often you're paid, and your next paycheck. |
| **AI analyst** | Monthly reviews, saved chats answered from exact lookups, a close look at any categories, a savings check, and a summary of your investments. Every number is computed by the app, never by the model. |
| **Phone app** | Installs on your home screen. While the computer running it is asleep, it still opens and shows what you last saw. |
| **Safety** | Passcode lock, automatic backups, schema upgrades that back up first, and data stored outside the project folder. |

---

## Quick start

**You need:** Python 3.15 from [python.org](https://www.python.org) (a stable
release, not a pre-release; 3.13 works too) and [Node.js](https://nodejs.org)
to build the frontend.

The web app brings the certificates it needs for live prices (`certifi`, in
`requirements.txt`). The terminal app on its own uses Python's: if its live
prices don't work on macOS, run **Install Certificates.command** in
`/Applications/Python 3.15/` once.

```bash
python3.15 -m venv .venv
```

```bash
.venv/bin/python -m pip install -r requirements.txt
```

```bash
cd frontend && npm install && npm run build && cd ..
```

Then start it:

```bash
.venv/bin/python main.py --web
```

Open **http://127.0.0.1:8000**. The first time, you choose a 6-digit passcode
and enter your name. Stop the server with Ctrl-C. It only listens on your own
computer (`127.0.0.1`), so nothing else on your network can reach it.

Every package in `requirements.txt` is pinned, including dependencies of
dependencies, to versions that were at least two weeks old when chosen. That
guards against freshly published malicious releases.

**Other ways to start it**

- **Mac app:** `deploy/make-mac-app.sh` builds **Finance Tracker.app**, with a
  $ icon and a window of its own: no tabs or address bar. The window needs
  Apple's Command Line Tools (`xcode-select --install`; if you have `git`, you
  probably have them) and a few more packages, so install those first:
  ```bash
  .venv/bin/python -m pip install --only-binary=:all: --no-binary=proxy_tools -r requirements-mac.txt
  ```
  Closing the window or pressing ⌘Q stops the server, so if your phone is using
  it, minimize (⌘M) or hide (⌘H) the window instead. Links to other websites
  open in your browser. Without those packages the app opens the dashboard in
  your browser and stays in the Dock until you quit it. Its log is at
  `~/Library/Logs/Finance Tracker.log`.
- **Finder:** double-click **Finance Tracker.command**. It shows the server in
  a Terminal window; close the window to stop it.
- **Terminal app:** `python3 main.py`. It needs only the standard library, so
  there's nothing to install.

**Command-line options**

```bash
python3 main.py --web --port 8000 --open     # web app on a port, and open the browser
.venv/bin/python main.py --window            # in its own window (Mac, requirements-mac.txt)
python3 main.py --db path/to/other.db        # use a different database file
python3 main.py --list-backups               # list automatic backups
python3 main.py --restore-backup <file>      # restore one (your current data is saved first)
python3 main.py --reset-passcode             # forgot the passcode
python3 main.py --snapshot                   # record today's net worth and exit (for a daily timer)
```

---

## A tour of the app

The web app has five pages: **Home**, **Transactions**, **Holdings**,
**Ask AI**, and **Settings**. On a phone, a bottom tab bar replaces the top navigation, and
**+ Add** opens a sheet.

### Home

- **This month:** spending so far and how it compares with the same point last
  month, plus a running-total chart against last month.
- **Spending by category:** a donut, with a switch to ranked bars. Untick
  categories to leave them out, or click a slice to see just that category
  broken down by purchase ("Coffee ×6, Lunch ×2").
- **Category caps:** a bar per capped category, with a marker for how much of
  the month has gone. A label reads **On track**, **Close to the cap** (from
  85%), or **Over by $X**. Click a cap to see what it went on.
- **Savings goals**, ranked, each with what it needs per month or paycheck.
  When you buy one, **I got it** asks what it really cost (the goal's amount is
  filled in, and `1200+10%` adds tax), adds that as an expense, and removes the
  goal. **Undo** reverses both.
- **Upcoming** bills, paychecks, and card payments.
- **Net worth** with its trend, and the AI review of the month.
- **Card payment reminder:** when a card's payment is due within 5 days and no
  payment has been recorded since its last due date, a reminder pops up when
  you open the app, with a **Pay** button. **Remind me later** waits until
  the next time you open it.

### Transactions

- **Adding:** an expense, income, or transfer. The category fills itself in
  from what you've used before for the same description. Pick which account it
  was **paid from** (or **paid into**) so that account's balance stays up to
  date.
  - **Add again:** the things you've added most in the last 4 months sit at the
    top as chips ("Boba $6.50"). One tap fills in the name, category, usual
    amount, and account. Anything a recurring rule already adds is left out.
  - **Math in the amount:** type `18.40+15%`, `64/3`, or `12.50+3.25` and the
    result shows as you type. A row of `+ − × ÷ %` keys appears while the box
    has focus, since a phone's number keyboard has none. A percent works like
    a calculator's: `a+15%` adds 15% of a.
- **Repeat:** choose weekly, every 2 weeks, monthly, or yearly, and future
  occurrences are added automatically. An existing transaction can also be
  turned into a recurring one.
- **Editing:** click any transaction to edit or delete it. When you change a
  category, the app offers to move every other transaction with the same
  description too.
- **Undo:** a delete happens at once, and a bar along the bottom offers
  **Undo** for a few seconds. The transaction or transfer comes back exactly as
  it was, links included.
- **Search:** the search box matches every word you type.

  | Type | Finds |
  |---|---|
  | `coffee` | name or category contains "coffee" |
  | `12` | $12.00 to $12.99 |
  | `12.50` | exactly $12.50 |
  | `>100`, `<=20` | more than $100, $20 or less |
  | `50-100` | between $50 and $100 |
  | `coffee >5` | coffee over $5 |

- **Filters:** narrow the list to one account (say, your card, or "not from
  an account"), one category, or just spending or just income. The totals
  above the list follow the filters.
- **Looks like a subscription:** charges with the same name, a steady gap
  (about a week, two weeks, a month, or a year), and a steady price that
  aren't recurring rules yet. **Make it recurring** starts a rule from the
  latest charge, so future ones are added for you. **Not one** stops
  suggesting it.

- **Import a CSV** (Settings → Import transactions) from your bank or a
  spreadsheet. It works in two steps:
  1. **Preview:** the app guesses the columns and the date format, then shows
     how rows will be read, which are duplicates, and which have problems.
  2. **Import:** new rows are saved all at once, or not at all if anything
     fails.

  The importer handles signed amounts, credit-card exports, separate
  debit/credit columns, many date formats, and duplicates from overlapping
  statements.

### Holdings

Everything you own, grouped by type with a subtotal each. Click a row to see
what moved it.

- **Bank accounts:**
  - Enter the balance your bank shows today. From then on, the transactions
    you link to the account move it.
  - Your **liquid** total is every bank account together.
  - If the app and your bank drift apart, enter the bank's number again and it
    starts over from there.
- **Credit cards:**
  - Enter what you owe today, the card's cash back rate, and optionally the
    day of the month its payment is due (for the reminder).
  - A purchase you add with the card counts as spending that day and raises
    what you owe.
  - **Pay off** pays everything the card owes, today, from your usual bank, in
    one tap (with Undo). **Pay card** records any other amount or date. Either
    way it's a transfer from your bank, not more spending.
  - Tap a payment in the card's activity (or under Transfers) to change its
    amount, date, or note, or to delete it.
  - A payment dated **before** the day you last set what the card owes doesn't
    lower what it owes: the card takes it as already in that number, while
    your bank still loses it. Pay card warns you when the date would do this.
  - The card's panel estimates the cash back you've earned since you last
    cashed out, this month, and this year.
  - **Cash out** records what you actually got, into a bank account or as a
    statement credit.
- **Investments:**
  - Add when you bought and the price you paid.
  - You get the value over time, today's change, and your gain since buying,
    for each investment and all together.
  - Buying more of the same thing is another purchase under one row, each with
    its own gain.
- **Other:** anything you value by hand, like a car.

Net worth is everything you own minus what you owe on cards.

### Ask AI

- **Chat with the AI about your money.** Answers appear as they're written, and
  it remembers the conversation, so "and the month before?" works.
- **Chats are saved** and listed on the left (a dropdown on phones). Reopen one
  on any device, or delete it.
- **Reviews carry on as chats.** Asking a question in the **Ask about this** box
  under any AI review starts a chat that already knows what the review said. It's
  labeled **Review**, **Categories**, **Savings**, or **Investments** in the list.
- **Stop** cancels an answer. Nothing is saved unless the answer finishes.

### Settings

- **Your pay:**
  - Hourly pay, hours a week, and what's taken out. Social Security & Medicare
    are a separate part, which can be marked exempt.
  - How often you're paid (weekly, every two weeks, twice a month, monthly), so
    the AI and your goals think in paychecks.
- **Covered by someone else:**
  - Categories another person pays for, such as rent a family member covers.
    They still count in totals, but the AI judges you on the spending you
    control.
  - The income that pays for them can be marked too, so it isn't mistaken for
    money you earned.
- **Money & travel:**
  - A display currency.
  - **Travel mode**, which makes new transactions start in an account in
    another currency.
- **AI analyst:** where Ollama is and which model to use, plus an optional
  backup Ollama for when that computer is off.
- **Backups:** back up now, or download a full copy of the database.
- **Passcode:** change it, or lock now.

---

## The AI analyst

The model runs in Ollama on a computer you own. It's reached over your private
network, never a cloud API. Small models describe numbers well but get
arithmetic wrong (in testing, one reported $467 saved when the answer was
$167), so the app is built so the model never does math.

| Panel | What it does |
|---|---|
| **Monthly review** | A headline, what stood out, and ideas for the month. |
| **Ask AI** | Chats: "How much did I spend on food since August?", answered from exact lookups. |
| **AI on these categories** | Just the categories you ticked: what drove the spending, and the trend. |
| **Savings check** | What you can realistically save, per month or per paycheck, and whether each goal is on track. |
| **AI on your investments** | Your gains, and the market's moves and headlines. It never recommends buying or selling. |

Every panel has a "The facts behind this" or "How I got this" view, and an
**Ask about this** box. Chats are saved in your database, next to everything
else, and can be deleted one at a time.

**Setup (Windows example):**

1. Install Ollama on a computer with a GPU and pull a model:
   ```bash
   ollama pull qwen3:14b
   ```
   An 8–14B model fits a 12 GB GPU.
2. Make Ollama listen only on that computer's private (e.g. Tailscale) address,
   because Ollama has no password:
   ```powershell
   setx OLLAMA_HOST "100.x.y.z:11434"
   ```
   Then restart Ollama. It now listens on that address *instead of*
   `127.0.0.1:11434`, so anything else on that computer that uses Ollama (an
   editor plugin, a chat app) needs the new address too. Tailscale has to be
   connected before Ollama starts, or the address isn't there to listen on.
3. If the firewall blocks the port, allow only your private network:
   ```powershell
   New-NetFirewallRule -DisplayName "Ollama (Tailscale only)" -Direction Inbound -Protocol TCP -LocalPort 11434 -RemoteAddress 100.64.0.0/10 -Action Allow
   ```
4. In the app, open **Settings → AI analyst**, enter `http://100.x.y.z:11434`,
   and pick the model. The list shows each model's size. Until you pick one,
   the biggest installed model is used, not the newest download. A small model
   (under 7B) tends to repeat your numbers back instead of reviewing them, and
   the app turns those replies down with a note saying so.

### A backup for when the PC is off

A desktop with a GPU (the app calls it "your PC") is the best place for the
model, but it isn't always on. The app can fall back to a second Ollama, such
as a smaller model on the laptop that runs the app.

The backup is already pointed at Ollama on the computer running the app
(`http://localhost:11434`), so all it takes is installing
[Ollama](https://ollama.com) there and pulling a small model:

```bash
ollama pull qwen3:4b
```

- A 3–4B model runs on most laptops with 8 GB of memory or more; an 8B one
  (`qwen3:8b`) needs about 16 GB.
- To answer questions, the model needs tool support, since questions are
  answered with lookup tools. qwen3 and llama3.1 have it; llama3 doesn't, so
  it can write reviews but not answer questions.
- **Settings → AI analyst → Backup for when the PC is off** lets you pick the
  backup's model, point it at a different computer, or clear it to have no
  backup.

Before each AI request, the app asks the PC first and waits at most 3 seconds.
If the PC doesn't answer, or has no models installed, the request goes to the
backup instead (`ai_connect` in `api.py`).
- The panels say which one is answering, e.g. "● PC offline · using the
  backup, qwen3:4b".
- Each review says which model wrote it.
- When the PC is back on, it's used again on the next request. There's nothing
  to switch back.

`localhost` needs no extra setup. Ollama listens only on its own computer by
default, and here that's the computer running the app. If the app runs
somewhere else, such as a Raspberry Pi, enter the laptop's Tailscale address
as the backup instead, and set `OLLAMA_HOST` on the laptop as in step 2 above.

A smaller model writes simpler answers and may be slower on a laptop. The
numbers it's given still come from the app's own math, and the checks in
[Keeping the AI honest](#keeping-the-ai-honest) still apply.

If neither computer answers, the panels say so and still show the last saved
review.

---

## How it works

### Architecture

```mermaid
flowchart LR
  web["React app<br/>(browser or phone)"] -- "JSON over HTTP" --> api["api.py<br/>FastAPI"]
  term["Terminal"] --> cli["cli.py<br/>menus"]
  api --> core
  cli --> core
  subgraph core["Shared Python logic"]
    store["store.py<br/>schema, migrations, queries"]
    calc["reports.py · portfolio.py · cards.py<br/>pure calculations"]
    prices["prices.py<br/>live prices + cache"]
    ai["analyst.py · assistant.py<br/>fact sheets, lookup tools"]
  end
  store --> db[("finance.db<br/>SQLite")]
  prices --> yahoo["Yahoo Finance"]
  ai --> ollama["Ollama on your PC"]
  ai -. "when the PC is off" .-> spare["Backup Ollama<br/>e.g. on your laptop"]
```

`api.py` and `cli.py` are two front doors to the same logic, and neither does
math or writes SQL itself:

- `store.py` owns every query.
- `reports.py`, `portfolio.py`, and `cards.py` are plain functions over plain
  data (no database, no network), which keeps them easy to test.
- The frontend only talks to the JSON API.

### A web request, start to finish

1. **Passcode check:** a middleware checks the session cookie on every `/api/`
   request except `/api/auth/...`. A locked browser gets `401`, and the React
   app shows the lock screen.
2. **Open the database:** `get_store()` makes the daily backup if it's due,
   then opens one SQLite connection for this request.
3. **Catch up recurring rules:** any occurrences that have come due are turned
   into real transactions. Doing it on every request means it works the same
   on a laptop that was asleep for a month or a server that's always on, with
   no background job. It looks before it writes, so a request with nothing due
   never takes the write lock.
4. **Handle the request:** the endpoint parses input with the same helpers the
   terminal app uses (`parse_money`, `parse_date`, the dataclasses' own
   checks), calls the store and the pure functions, and returns JSON.
5. **Close the connection**, always.

### Data model

- **Money is integer cents.** Floats can't store most decimal amounts exactly
  (`0.1 + 0.2 != 0.3`). Amounts arrive as text (`"4.50"`), are parsed with
  `Decimal`, and are stored as `450`. Sums happen in SQL with `SUM()`.
- **Transaction amounts are always positive**, and `kind` says which way the
  money moved. "How much did I spend on food?" is then a plain `SUM`.
- **Other currencies:** each transaction keeps what was actually paid
  (`original_cents` + `currency`) and its US dollar value on that day
  (`amount_cents`). Reports add up the dollar values, so past months never
  change when exchange rates move.
- **Migrations are append-only.** `MIGRATIONS` in `store.py` is a tuple of SQL
  scripts, and `PRAGMA user_version` records how many have run. On startup, the
  missing ones run in order, each in its own transaction. Before upgrading
  existing data, the app makes a backup.

  ```python
  for version in range(current + 1, len(MIGRATIONS) + 1):
      conn.executescript(f"BEGIN;\n{MIGRATIONS[version - 1]}\n"
                         f"PRAGMA user_version = {version};\nCOMMIT;")
  ```

  | Version | Added |
  |---|---|
  | 1 | profile, categories, transactions, holdings, price cache, net-worth snapshots |
  | 2 | recurring rules |
  | 3 | saved AI reviews |
  | 4 | sessions for the passcode lock |
  | 5 | investment cost basis, accounts that follow transactions, daily price history |
  | 6 | currencies, transfers between accounts |
  | 7 | monthly caps per category |
  | 8 | savings goals |
  | 9 | goal ranking |
  | 10 | a color per goal |
  | 11 | credit cards and cash back |
  | 12 | a card's payment due day |
  | 13 | saved chats with the AI |

### Balances that follow transactions

A bank account stores the balance you typed and when you typed it
(`balance_as_of`, plus `balance_mark`, the highest transaction id used by that
moment). Its balance now is that number plus whatever moved it since:

- income linked to it adds, and expenses linked to it subtract
- transfers subtract from one account and add to the other
- an entry dated **before** the day you typed the balance is assumed to be in
  the bank's number already, so it's ignored
- an entry dated **that same day** counts only if it was added afterwards
- an entry dated **in the future** waits for its day

It's one `UNION ALL` query over transactions and both sides of transfers
(`Store.account_changes`).

**Credit cards reuse all of this.** A card is an account whose balance is
what you owe, stored as a negative number:

- A purchase is an expense, so it pushes the balance down (more owed).
- A payment from the bank is a transfer into the card, so it brings the
  balance back up.
- Net worth simply adds it in, which subtracts what you owe.

Cash back is estimated in `cards.py` from the purchases linked to the card,
minus refunds. A cash-out is income that points back at the card
(`cashback_card_id`), paid into a bank account or onto the card as a statement
credit.

A card's due date (`cards.next_due`) is its due day this month, or next month
once that day has passed; the 31st means the month's last day. It counts as
paid when a transfer into the card has been recorded after the previous due
date.

### Spotting subscriptions

`subscriptions.find` groups expenses that no rule added by description
(ignoring case and spacing). For each group, it walks back from the latest
charge while the gaps between charges fit one cadence:

| Cadence | Gap | Charges needed |
|---|---|---|
| Weekly | 6–8 days | 4 |
| Every 2 weeks | 13–16 days | 3 |
| Monthly | 27–33 days | 3 |
| Yearly | 355–375 days | 2 |

Then the run's price has to be steady (the highest at most 25% above the
lowest), and the next charge can't be overdue by more than a week. Only the
latest run counts, so a gym you paused and picked up again is found from the
months since you came back.

### Keeping the AI honest

The app never lets the model see the database or do arithmetic:

1. **Fact sheets.** For reviews and analyses, `analyst.py` computes every
   total, average, difference, percentage, and comparison ("higher than any of
   the previous 6 months") in Python. It writes them out as plain sentences,
   and the model is told to describe, never calculate.
2. **Fixed reply shapes.** Reviews and analyses pass a JSON schema as `format`
   to Ollama's `/api/chat`, so the reply always parses and displays the same
   way.
3. **Lookup tools for questions.** `assistant.py` gives the model read-only
   tools: `spending_total`, `income_total`, `spending_by_category`,
   `compare_spending`, `monthly_spending`, `find_transactions`,
   `recurring_charges`, and `net_worth_history`, plus `investments` and
   `savings_and_goals`, which return a fact sheet. Python runs each call and
   returns exact figures.
4. **A number check.** Every dollar amount and percentage in the answer is
   compared with what the lookups and fact sheets returned, and with numbers you
   typed yourself. Rounding is fine; anything else gets a warning in the UI.
5. **A copy check.** A reply that's mostly lines or table rows lifted from the
   fact sheet isn't a review, so it's turned down (`check_not_copied`), and a
   lone copied row is dropped from an otherwise good one.

```mermaid
sequenceDiagram
  participant You
  participant App as App (Python)
  participant Model as Model (Ollama)
  You->>App: "How much did I spend on food since August?"
  App->>Model: the question + the lookup tools
  Model->>App: spending_total(start, end, category="Food")
  App->>App: run the SQL, exact cents
  App->>Model: "$1,084.27 over 112 days"
  Model->>App: the answer in words
  App->>App: check every $ and % against the lookups
  App->>You: answer + "How I got this"
```

News headlines, the one piece of outside text the model sees, are labeled as
third-party, and the model is told not to follow instructions inside them.

### Chats with the AI

Ollama remembers nothing between requests, so `converse()` in `assistant.py`
sends the model everything it needs with each question:

1. The rules, today's date, and how you're paid.
2. For a chat about a review: what the AI wrote, and the same fact sheet it
   wrote it from. Both are stored with the chat, so it still makes sense weeks
   later.
3. The most recent messages that fit (about 6,000 characters).
4. Your new question, and the lookup tools.

`POST /api/chats/{id}/messages` streams the answer back as lines of JSON: each
lookup as it happens, then the text as it's written. The question and answer are
saved together at the end, so a stopped or failed answer leaves nothing behind.

Every request asks Ollama for the same 8,192-token context (`CONTEXT_TOKENS`).
Its default can be smaller, and it silently drops the start of a longer request.
When a chat and its lookups get too long for that, the oldest messages are left
out first (`MAX_PROMPT_CHARS`); they stay in the saved chat.

### Recurring transactions

Each rule stores its start date and how many occurrences it has generated. The
next date is always computed from the start (`occurrence(start, frequency,
n)`), never from the previous one. So a rule on the 31st goes Jan 31 → Feb 28 →
Mar 31 instead of drifting to the 28th forever.

Catching up runs inside `BEGIN IMMEDIATE`, which takes the write lock before
reading. That way two requests arriving at once can't both create the same
occurrence. A read-only check comes first, and exchange rates are fetched
before the lock is taken, so a slow connection never blocks other requests.

### Savings goals

Goals are ranked. When several goals use the same account, `goal_plans` fills
them like a waterfall: the top goal takes the balance up to its target, and
only the rest flows to the next one. So no dollar counts twice.

With a pay schedule set, `goal_per_paycheck` counts the actual paydays before
each goal's date. Paid every two weeks, that's exact once your next payday is
known. Each goal then shows what it needs from every paycheck.

Getting a goal (`Store.buy_goal`) adds the expense and removes the goal in one
database transaction. The reply holds the goal as it was, rank and color
included, which is what Undo sends back.

### Prices and currencies

`prices.py` fetches quotes and daily closes from Yahoo Finance:

- Quotes are cached for 15 minutes, and price history for 12 hours.
- When offline, the app uses the last known price and labels it stale. It waits
  at most 8 seconds for Yahoo; if Yahoo can't be reached at all, it leaves it
  alone for a minute instead of making every page wait again.
- A net-worth snapshot is only recorded when every holding could be priced.
  Opening the app records one; `--snapshot` does the same from a daily timer,
  so the chart has no gaps on days nobody looks.
- Exchange rates (`TWD=X` etc.) come from the same source and are saved per
  day. A recurring charge in another currency waits for that day's rate rather
  than guessing.

### Frontend

- `src/api.ts` is a typed client for every endpoint, so a change in the API's
  shape shows up as a TypeScript error.
- `App.tsx` routes by URL hash (`#/holdings`) and keeps a `version` counter.
  Saving anything bumps it, and every `useAsync(load, [version])` reloads its
  data.
- `pages/` holds the five pages. `components/` holds charts (Recharts), forms,
  sheets, and AI panels.
- `chats.ts` holds open chats outside any component, so an answer keeps coming
  in while you switch pages, and a review's box and the Ask AI page show the
  same conversation.
- `styles.css` defines every color as a CSS variable for light and dark mode.
  The look follows Google Calendar. Chart colors were checked for colorblind
  safety, and every colored mark also has a text label or a table view.
- **Updates reach open tabs:**
  - The server sends the page with `Cache-Control: no-cache` and the hashed
    files under `assets/` as cacheable for a year.
  - `UpdateNotice` notices when the server has a newer build and offers a
    **Reload** button. It never reloads on its own, so a half-filled form isn't
    lost.
- **While the computer sleeps:** `public/sw.js` is a service worker that keeps
  a copy of the page and of what the API last returned.
  - When the server answers, everything comes from it as usual (so updates
    still show up at once) and the copy is refreshed.
  - When it doesn't (3 seconds for the page; for data, 4 seconds and then a
    quick check of whether the server is there at all, since live prices can
    be slow), or `tailscale serve` answers that the app behind it is down (502,
    as during a restart), the copy is returned with an `X-Offline-Copy` header.
  - `api.ts` sees the header and shows "Your Mac is asleep or offline", and
    refuses changes right away instead of letting them hang.
  - Saved chats can be read, but asking needs the server. Reviews, downloads,
    and sign-in are never kept.
- **Undo** works because deleting returns the whole transaction, and
  `POST /api/transactions/restore` puts it back under its **old id**. The id
  matters: an account's balance counts transactions added after its balance
  was entered by id, so a new id could count it twice. A deleted
  transaction's id is never given to another one, so it's still free. Transfers
  work the same way (`POST /api/transfers/restore`), except that what's kept is
  when they were entered.

### Project layout

```
main.py                       entry point: terminal app, --web, or --window
finance_tracker/
  models.py                   dataclasses, money and date parsing
  store.py                    SQLite schema, migrations, every query
  reports.py                  monthly stats, caps, goals, pay math (pure)
  portfolio.py                investment gains, chart series, balances (pure)
  cards.py                    credit card cash back and due dates (pure)
  subscriptions.py            spotting subscriptions among your charges (pure)
  prices.py                   Yahoo prices and exchange rates, with a cache
  api.py                      REST API (FastAPI) and the static site
  window.py                   the Mac window: the server and WebKit in one program
  auth.py                     passcode hashing, sessions, lockout
  backup.py                   daily backups, safety copies, restore
  analyst.py                  fact sheets and the Ollama client
  assistant.py                chats: lookup tools, the tool loop, the number check
  upkeep.py                   recurring catch-up and the net-worth snapshot
  paycheck.py                 pay schedule and the next paycheck
  importer.py                 CSV import: column guessing, parsing, duplicates
  cli.py                      terminal menus and command-line options
  paths.py · relocate.py      where data lives per OS; moving old data there
  legacy.py                   importer for the original save file
frontend/src/
  api.ts                      typed API client
  App.tsx                     routing, refresh counter, lock screen
  chats.ts                    open chats, and answers as they're written
  pages/                      Dashboard, Transactions, Holdings, Ask, Settings
  components/                 charts, forms, sheets, AI panels
  amountMath.ts               math in amount boxes ("18.40+15%")
  styles.css                  design tokens (light + dark) and layout
frontend/public/sw.js         service worker: the copy shown while the computer sleeps
tests/                        unit tests, API tests, scripted terminal sessions
deploy/                       Mac app, systemd service and daily timer, backup script
docs/raspberry-pi.md          plan for an always-on Raspberry Pi
legacy/main_v1.py             the original single-file version
```

<details>
<summary><strong>API reference</strong></summary>

Every endpoint except `/api/auth/...` requires a signed-in session. FastAPI
also serves interactive docs at **http://127.0.0.1:8000/docs** (sign in first).

| Method | Path | |
|---|---|---|
| GET | `/api/auth/status` | is a passcode set? is this browser signed in? |
| POST | `/api/auth/setup` · `/login` · `/logout` · `/change` | choose, sign in, lock, change the passcode |
| GET / POST / PUT | `/api/profile` | your name / create / rename |
| GET | `/api/summary?month=` | spent, income, net for a month |
| GET | `/api/months` | months with data |
| GET | `/api/categories?kind=` | category names, most used first |
| GET | `/api/categories/suggest?description=` | the category used before for a description |
| GET / POST | `/api/transactions` | list / add |
| GET / PATCH / DELETE | `/api/transactions/{id}` | one / edit (optionally recategorize matching ones) / delete (returns it, for undo) |
| POST | `/api/transactions/restore` | undo a delete: put it back under its old id |
| GET | `/api/transactions/frequent?kind=` | what you add most often lately (Add again) |
| GET | `/api/subscriptions` | charges that look like subscriptions, not yet recurring |
| POST | `/api/subscriptions/dismiss` | "not a subscription": stop suggesting it |
| POST | `/api/transactions/{id}/recurring` | make it the start of a recurring rule |
| GET | `/api/transactions.csv` | CSV download |
| POST | `/api/import/preview` · `/api/import` | preview a CSV / import its new rows |
| GET | `/api/reports/categories?month=` | spending per category |
| GET | `/api/reports/monthly` | last 12 months, with how unusual each was |
| GET | `/api/reports/pace?month=&category=` | running total vs. the month before |
| GET | `/api/reports/purchases?category=&month=` | one category's spending, grouped by purchase |
| GET / POST | `/api/holdings` | list / add (a bank account, card, investment, or other) |
| PATCH / DELETE | `/api/holdings/{id}` | edit / remove |
| GET | `/api/holdings/{id}/activity` | what moved an account; an investment's purchase; a card's cash back |
| POST | `/api/holdings/{id}/cashouts` | record cash back cashed out from a card |
| POST | `/api/holdings/{id}/payoff` | pay a card off in full today, from a bank account |
| GET | `/api/cards/due` | each card's next due date, what's owed, and whether it's been paid |
| GET | `/api/quotes/{symbol}` | live price (used to check tickers) |
| GET | `/api/net-worth` | value everything; liquid and card totals; records today's snapshot |
| GET | `/api/net-worth/history` | daily snapshots |
| GET | `/api/portfolio?period=` | investment gains and the chart |
| GET / POST | `/api/transfers` | moves between your accounts / record one |
| GET / PATCH / DELETE | `/api/transfers/{id}` | one / fix its amount, date, or note / remove it (returns it, for undo) |
| POST | `/api/transfers/restore` | undo removing a transfer |
| GET | `/api/fx?currency=` | today's exchange rate |
| GET / POST | `/api/recurring` | recurring rules / add one |
| PATCH / DELETE | `/api/recurring/{id}` | pause, resume, change / stop |
| GET / PUT | `/api/caps?month=` | caps with how much is spent / set or remove |
| GET / POST | `/api/goals` | goals with progress and what each needs / add |
| PUT | `/api/goals/order` | rank them (every id, top first) |
| PUT / DELETE | `/api/goals/{id}` | change / remove |
| POST | `/api/goals/{id}/got` | you got it: add what it cost as an expense and remove the goal, both or neither |
| POST | `/api/goals/restore` | undo that |
| GET / PUT / DELETE | `/api/paycheck` | your next paycheck / set / clear |
| GET | `/api/savings/one-offs` | big one-time deposits left out of monthly income |
| GET / PUT | `/api/settings` | theme, AI, covered categories, pay, currency, travel mode |
| GET / POST | `/api/backups` | list / back up now |
| GET | `/api/backups/download` | a full copy of the database |
| GET | `/api/ai/status` | which Ollama the AI will use (the PC, or the backup), and its models |
| GET / POST | `/api/ai/reviews/{month}` | last saved review / write a new one |
| GET / POST | `/api/chats` | saved chats with the AI / start one, blank or about a review |
| GET | `/api/chats/about?key=` | the chat about one review, if there is one |
| GET / DELETE | `/api/chats/{id}` | one chat with its messages / delete it |
| POST | `/api/chats/{id}/messages` | ask; the answer streams back |
| POST | `/api/ai/focus` | review only the chosen categories |
| POST | `/api/ai/savings` | the savings check |
| POST | `/api/ai/holdings` | describe your investments and the market |
| GET | `/api/ai/changed` | when the data behind reviews last changed |

</details>

---

## Security and privacy

| | |
|---|---|
| **Who can reach it** | Only `127.0.0.1`, plus your own devices through `tailscale serve` if you set that up. Never use `tailscale funnel`, which makes it public. |
| **Sign-in** | A 6-digit passcode stored as a salted PBKDF2 hash (600,000 rounds). After 5 wrong tries it locks for 30 seconds, doubling up to an hour. Guesses are checked one at a time, so sending many at once gets no extra tries. Each device stays signed in for 30 days. |
| **Sessions** | HttpOnly, SameSite=Strict cookies, marked Secure when the app is opened over HTTPS. The database stores only a hash of each token. |
| **Web attacks** | Every query is parameterized. React escapes all text, including AI answers and imported CSVs. Same-site cookies block requests from other sites, and changes requested by another app's page are refused, even one on another port of the same address. No other page can show the app in a frame. CSV exports quote text a spreadsheet would run as a formula. |
| **Data on disk** | One SQLite file, readable only by your user account, outside the project folder; so are its backups. It isn't encrypted, and the passcode doesn't protect the file: whoever has a copy can read it, and could try all million passcodes. Against a stolen computer or drive, what protects it is disk encryption (FileVault, BitLocker, LUKS). `*.db`, `data/`, and `exports/` are gitignored as an extra guard. |
| **What leaves your computer** | Requests to Yahoo Finance for prices, exchange rates, and headlines. They name the tickers you hold or look up, currency pairs such as `TWD=X`, and the market indexes the AI review mentions, but never amounts or who you are. The AI runs on your own hardware. |
| **The copy on your phone** | What the app last showed is kept in the browser on each device, for when the computer sleeps. Locking the app, or being signed out, erases it. Until then, anyone holding the unlocked phone can open it without the passcode, so keep a screen lock on the phone. |

**Where the data lives:**

| OS | Path |
|---|---|
| macOS | `~/Library/Application Support/Finance Tracker/finance.db` |
| Linux | `~/.local/share/finance-tracker/finance.db` |
| Windows | `%APPDATA%\Finance Tracker\finance.db` |

Keeping it there means deleting or re-cloning the project can't touch it, and
it stays out of synced folders like iCloud Drive, where syncing a database in
use can corrupt it. Set `FINANCE_TRACKER_DB` or pass `--db` to use another
file.

**Backups:**

- **When:** once a day, before every CSV import, before every restore, and
  before every schema upgrade.
- **How:** SQLite's online backup API, so each copy is consistent even while
  the app is writing. Each copy is verified with `PRAGMA integrity_check`.
- **Copying by hand:** use a backup or **Download a copy**, not `finance.db`
  while the app is running. The newest changes can still be in the
  `finance.db-wal` file next to it.
- **Kept:** the newest 30 daily copies and 10 safety copies, in a `backups`
  folder next to the database.

The terminal app isn't passcode-locked, since it reads the file directly.

---

## Running it elsewhere

**On your phone.** Keep the server on your computer and reach it over
[Tailscale](https://tailscale.com), a private network between your own
devices:

1. In the Tailscale admin console, under **DNS**, turn on **HTTPS
   Certificates**.
2. On the computer running the app:
   ```bash
   tailscale serve --bg 8000
   ```
   That gives it a private HTTPS address, `https://<computer>.<tailnet>.ts.net`,
   that only your devices can open. Undo it with `tailscale serve reset`.
3. On the phone, with Tailscale on, open that address and install it:
   - **Android:** Chrome's ⋮ menu → *Install app*, or Samsung Internet's ☰ menu →
     *Add page to* → *Home screen*
   - **iPhone:** Safari's Share → *Add to Home Screen*
   - **Another Mac:** Safari's File → *Add to Dock*

   It opens full-screen with its own icon and a bottom tab bar.

The computer has to be awake with the server running to add or change
anything. While it's asleep, the phone app still opens and shows what you last
saw, with a note saying so.
[docs/raspberry-pi.md](docs/raspberry-pi.md) is a step-by-step plan for
moving it to an always-on Raspberry Pi. `deploy/` has its systemd service, a
timer for the daily snapshot, and a script that pulls backups to another
machine.

---

## Development

Run the API and Vite's dev server side by side, so frontend edits show up
instantly:

```bash
.venv/bin/python main.py --web
```

```bash
cd frontend && npm run dev
```

Open **http://localhost:5173**. Vite reloads on every save and forwards `/api`
to the Python server. `npm run build` makes the production copy that the Python
server serves from `frontend/dist`.

**Tests** need one more package than the app does (`httpx`, for FastAPI's test
client):

```bash
.venv/bin/python -m pip install -r requirements-dev.txt
```

```bash
.venv/bin/python -m unittest discover -s tests -t .
```

```bash
cd frontend && npm run typecheck
```

The tests cover:

- the pure calculations
- the store and its migrations, including upgrading old databases
- every API endpoint, through FastAPI's test client
- scripted terminal sessions
- the AI's chats and number check, with a fake model

The API tests skip themselves if those packages aren't installed.

**Conventions:**

- New schema changes go at the end of `MIGRATIONS`. Never edit one that real
  data depends on.
- Anything the AI says about numbers must come from a fact sheet or a lookup
  tool.

---

## Roadmap

Built: the core ledger; SQLite storage; live prices; the web dashboard; the AI
analyst and saved chats; the passcode lock and phone access; backups;
multiple currencies and transfers; caps; ranked savings goals; pay and
paychecks; credit cards with cash back and due-date reminders; quick add,
amount math, undo, and filters; subscription spotting; an AI backup on the
laptop; the phone app working while the computer sleeps; and the Mac app, in
its own window.

Next:

- [ ] An always-on Raspberry Pi ([plan](docs/raspberry-pi.md))
- [ ] Wake-on-LAN, to turn the AI computer on from the app
- [ ] Ideas: a cash-flow forecast, split expenses, tags, import rules,
      notifications, and a calendar view of spending
