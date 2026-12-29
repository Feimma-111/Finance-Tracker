import { useEffect, useRef } from "react";
import type { Chat, ChatMessage, ChatStep } from "../api";
import type { Live } from "../chats";
import { Markdown } from "./Markdown";
import { showToast } from "./Toasts";

// Friendlier names for the lookups shown under each answer.
const TOOL_LABELS: Record<string, string> = {
  list_categories: "Listed your categories",
  spending_total: "Added up spending",
  income_total: "Added up income",
  spending_by_category: "Broke spending down by category",
  compare_spending: "Compared two periods",
  monthly_spending: "Totaled spending by month",
  find_transactions: "Looked up transactions",
  recurring_charges: "Checked recurring charges",
  net_worth_history: "Checked net worth history",
  investments: "Checked your investments",
  savings_and_goals: "Checked your savings and goals",
};

/** A lookup's result: a fact sheet reads as text, anything else as JSON. */
const stepText = (step: ChatStep) =>
  typeof step.result?.facts === "string" ? step.result.facts : JSON.stringify(step.result, null, 2);

const stepLabel = (step: ChatStep) => TOOL_LABELS[step.tool] ?? step.tool;

/** "9:41 PM" today, else "Dec 3". */
export function whenText(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  return at.toDateString() === new Date().toDateString()
    ? at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
    : at.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

const shortModel = (model: string) => model.replace(/:latest$/, "");

/**
 * A conversation: your questions on the right, answers on the left. Each
 * answer flags any number the app didn't work out, and shows the lookups it
 * made. ``withOpening`` also shows what the AI wrote that the chat is about
 * (left out under a review, which is right above it).
 */
export function ChatThread({
  chat,
  live,
  error,
  withOpening = false,
  className = "",
}: {
  chat?: Chat;
  live?: Live;
  error?: string;
  withOpening?: boolean;
  className?: string;
}) {
  const thread = useRef<HTMLDivElement>(null);
  const messages = chat?.messages ?? [];

  // Keep the newest words in view while the answer comes in (scrolls the chat only, not the page).
  useEffect(() => {
    const box = thread.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [messages.length, live?.answer, live?.steps.length, error, chat?.id]);

  return (
    <div className={`ask-thread ${className}`} aria-live="polite" ref={thread}>
      {withOpening && chat?.analysis && <Opening chat={chat} />}
      {messages.map((m) => (m.role === "user" ? <Question key={m.id} text={m.content} /> : <Answer key={m.id} message={m} />))}
      {live && (
        <>
          <Question text={live.question} arriving />
          <div className="ask-a enter">
            {live.answer ? (
              <Markdown text={live.answer} arriving />
            ) : (
              <p className="ask-working">
                <span className="typing" aria-hidden="true"><i /><i /><i /></span>
                {live.steps.length ? `${stepLabel(live.steps[live.steps.length - 1])}…` : "Thinking…"}
              </p>
            )}
          </div>
        </>
      )}
      {error && <div className="ask-a error" role="alert">{error}</div>}
    </div>
  );
}

function Question({ text, arriving = false }: { text: string; arriving?: boolean }) {
  return <div className={`ask-q ${arriving ? "enter" : ""}`}>{text}</div>;
}

/** What the AI wrote that the chat continues, and the facts it saw. */
function Opening({ chat }: { chat: Chat }) {
  return (
    <div className="ask-a ask-opening">
      <p className="ai-heading">{chat.title}</p>
      <Markdown text={chat.analysis} />
      <div className="ask-foot">
        <span>{chat.model ? `${shortModel(chat.model)} · ` : ""}{whenText(chat.created_at)}</span>
      </div>
      {chat.context && (
        <details className="table-view">
          <summary>The facts behind this</summary>
          <pre className="ai-facts">{chat.context}</pre>
        </details>
      )}
    </div>
  );
}

function Answer({ message: m }: { message: ChatMessage }) {
  async function copy() {
    try {
      await navigator.clipboard.writeText(m.content);
      showToast({ text: "Copied" });
    } catch {
      showToast({ text: "Couldn't copy" });
    }
  }

  return (
    <div className="ask-a">
      <Markdown text={m.content} />
      {m.unverified.length > 0 && (
        <p className="ask-warning">
          ⚠ {m.unverified.join(", ")} {m.unverified.length === 1 ? "wasn't" : "weren't"} worked out by the app.
          Double-check {m.unverified.length === 1 ? "it" : "them"}.
        </p>
      )}
      {m.steps.length > 0 && (
        <details className="table-view">
          <summary>How I got this ({m.steps.length} lookup{m.steps.length === 1 ? "" : "s"})</summary>
          <ol className="ask-steps">
            {m.steps.map((step, j) => (
              <li key={j}>
                <strong>{stepLabel(step)}</strong>
                {Object.keys(step.arguments).length > 0 && (
                  <span className="subtle">
                    {" "}({Object.entries(step.arguments).map(([k, v]) => `${k}: ${String(v)}`).join(", ")})
                  </span>
                )}
                <pre className="ai-facts">{stepText(step)}</pre>
              </li>
            ))}
          </ol>
        </details>
      )}
      <div className="ask-foot">
        <span>{shortModel(m.model)} · {whenText(m.created_at)}</span>
        <button type="button" className="btn-link" onClick={copy}>Copy</button>
      </div>
    </div>
  );
}
