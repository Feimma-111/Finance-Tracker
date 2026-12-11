import { useState } from "react";
import { api, type CardDue } from "../api";
import { dateLabel, dateShort, moneyIn } from "../format";
import { useAsync } from "../hooks";
import { AssetIcon } from "../icons";
import { PayCardSheet } from "./PayCardSheet";
import { Sheet } from "./Sheet";

/* Card payments: a reminder when you open the app as a due date gets close,
   and a row in Upcoming. Both go away once a payment into the card has been
   recorded since the last due date (Pay card), or the card is paid off. */

const REMIND_DAYS = 5; // the reminder pops up this many days ahead
const UPCOMING_DAYS = 30;
const SNOOZE_KEY = "finance-tracker:card-due-snoozed"; // this visit only: "Later" means next time you open the app

const unpaid = (c: CardDue) => !c.paid && c.owed_cents > 0;
const snoozeKey = (c: CardDue) => `${c.card_id}:${c.next_due}`;
const payable = (c: CardDue) => ({
  id: c.card_id, name: c.name, currency: c.currency, owed_cents: c.owed_cents, balance_as_of: c.balance_as_of,
});

export function dueWhen(days: number): string {
  return days <= 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
}

function readSnoozed(): string[] {
  try {
    return JSON.parse(sessionStorage.getItem(SNOOZE_KEY) ?? "[]");
  } catch {
    return []; // storage blocked: it just asks again
  }
}

/** Pops up when a card's payment is due within a few days and no payment has been recorded. */
export function CardDueReminder({ version, onChanged }: { version: number; onChanged: () => void }) {
  const due = useAsync(api.cardsDue, [version]);
  const [snoozed, setSnoozed] = useState<string[]>(readSnoozed);
  const [paying, setPaying] = useState<CardDue | null>(null);
  const soon = (due.data ?? []).filter((c) => unpaid(c) && c.days_left <= REMIND_DAYS && !snoozed.includes(snoozeKey(c)));

  function snooze(cards: CardDue[]) {
    const next = [...snoozed, ...cards.map(snoozeKey)];
    setSnoozed(next);
    try {
      sessionStorage.setItem(SNOOZE_KEY, JSON.stringify(next));
    } catch {
      // storage blocked: snoozed until the page reloads
    }
  }

  if (paying) {
    return (
      <PayDueSheet
        card={paying}
        version={version}
        onClose={() => setPaying(null)}
        onSaved={() => {
          snooze([paying]);
          setPaying(null);
          onChanged();
        }}
      />
    );
  }
  if (!soon.length) return null;

  return (
    <Sheet title={soon.length === 1 ? "Card payment due soon" : "Card payments due soon"} onClose={() => snooze(soon)}>
      <ul className="due-list">
        {soon.map((c) => (
          <li key={c.card_id}>
            <AssetIcon type="card" size={40} />
            <div className="tx-main">
              <span className="tx-name">{c.name}</span>
              <span className={`tx-sub ${c.days_left <= 1 ? "due-urgent" : ""}`}>
                Due {dueWhen(c.days_left)}, {dateLabel(c.next_due)}
              </span>
            </div>
            <div className="due-amount">
              <span className="num">{moneyIn(c.owed_cents, c.currency)}</span>
              <span className="subtle">owed</span>
            </div>
            <button className="btn btn-small btn-primary" type="button" onClick={() => setPaying(c)}>Pay</button>
          </li>
        ))}
      </ul>
      <p className="hint" style={{ margin: "4px 0 12px" }}>
        Already paid it in your bank's app? Record it with Pay, so what you owe stays right here too.
      </p>
      <button className="btn" type="button" onClick={() => snooze(soon)}>Remind me later</button>
    </Sheet>
  );
}

/** Card payments for the Upcoming card: unpaid, owed, and due within 30 days. */
export function cardsDueSoon(list: CardDue[] | undefined): CardDue[] {
  return (list ?? []).filter((c) => unpaid(c) && c.days_left <= UPCOMING_DAYS);
}

/** One card payment in Upcoming, with a Pay button. */
export function CardDueRow({ card: c, onPay }: { card: CardDue; onPay: () => void }) {
  return (
    <li>
      <AssetIcon type="card" size={34} />
      <div className="tx-main">
        <span className="tx-name">{c.name} payment</span>
        <span className={`tx-sub ${c.days_left <= 1 ? "due-urgent" : ""}`} title={`Due ${dateLabel(c.next_due)}`}>
          Due {dueWhen(c.days_left)} · {dateShort(c.next_due)}
        </span>
      </div>
      <span className="tx-amount num">{moneyIn(c.owed_cents, c.currency)}</span>
      <button className="btn btn-small" type="button" onClick={onPay}>Pay</button>
    </li>
  );
}

/** The Pay card sheet for a payment from the reminder or Upcoming. */
export function PayDueSheet({ card, version, onClose, onSaved }: {
  card: CardDue; version: number; onClose: () => void; onSaved: () => void;
}) {
  return <PayCardSheet card={payable(card)} version={version} onClose={onClose} onSaved={onSaved} />;
}
