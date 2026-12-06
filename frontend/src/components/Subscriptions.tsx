import { useState } from "react";
import { api, type Subscription } from "../api";
import { dateLabel, dateShort, frequencyText, moneyIn } from "../format";
import { useAsync } from "../hooks";
import { CategoryIcon } from "../icons";

/**
 * Charges that look like subscriptions (the same name, a steady gap, a steady
 * price) but aren't recurring rules yet. "Make it recurring" starts a rule from
 * the latest charge, so the next ones are added for you; "Not one" stops
 * suggesting it.
 */
export function SubscriptionSuggestions({ version, onChanged }: { version: number; onChanged: () => void }) {
  const found = useAsync(api.subscriptions, [version]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  if (!found.data?.length) return message && !message.error ? <p className="message success">{message.text}</p> : null;

  async function makeRecurring(s: Subscription) {
    setBusy(s.description);
    setMessage(null);
    try {
      const rule = await api.makeRecurring(s.latest_id, s.frequency, false);
      setMessage({ text: `${s.description} now repeats ${frequencyText(s.frequency)}. Next on ${dateLabel(rule.next_due)}.`, error: false });
      onChanged();
    } catch (e) {
      setMessage({ text: (e as Error).message, error: true });
    } finally {
      setBusy(null);
    }
  }

  async function dismiss(s: Subscription) {
    setBusy(s.description);
    setMessage(null);
    try {
      await api.dismissSubscription(s.description);
      onChanged();
    } catch (e) {
      setMessage({ text: (e as Error).message, error: true });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="subscriptions">
      <div className="card-head">
        <h2 className="card-title">Looks like a subscription</h2>
        <span className="card-subtitle">Repeating charges that aren't set to repeat</span>
      </div>
      {message && <p className={`message ${message.error ? "error" : "success"}`}>{message.text}</p>}
      <ul className="subscription-list">
        {found.data.map((s) => (
          <li key={s.description}>
            <CategoryIcon category={s.category} hint={s.description} size={34} />
            <div className="tx-main">
              <span className="tx-name">{s.description}</span>
              <span className="tx-sub" title={`Last charged ${dateLabel(s.last_on)}`}>
                {moneyIn(s.paid_cents, s.currency)} {frequencyText(s.frequency)} · {s.count} charges · next about {dateShort(s.next_on)}
              </span>
            </div>
            <div className="subscription-actions">
              <button className="btn btn-small btn-primary" type="button" disabled={busy !== null} onClick={() => makeRecurring(s)}>
                Make it recurring
              </button>
              <button className="btn-link" type="button" disabled={busy !== null} onClick={() => dismiss(s)}>Not one</button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
