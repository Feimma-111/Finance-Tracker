import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { api, type ChatKind, type ChatSummary } from "../api";
import { ask, deleteChat, openChat, stopAnswer, useChats } from "../chats";
import { AiStatusLine, isOnline } from "../components/AiParts";
import { ChatThread, whenText } from "../components/ChatThread";
import { showToast } from "../components/Toasts";
import { useAsync } from "../hooks";

const SUGGESTIONS = [
  "How much did I spend on food since August?",
  "What were my 5 biggest purchases this month?",
  "Did I spend more on groceries this month or last month?",
  "How much do my subscriptions cost per month?",
  "What's my average monthly spending?",
  "Are my savings goals on track?",
  "How are my investments doing?",
];

// What a chat continues, shown on its row in a Calendar color.
const KIND_LABELS: Record<Exclude<ChatKind, "ask">, string> = {
  review: "Review",
  focus: "Categories",
  savings: "Savings",
  holdings: "Investments",
};

/** The chat in the address (#/ask/12), if any. */
function chatInHash(): number | null {
  const match = window.location.hash.match(/^#\/ask\/(\d+)/);
  return match ? Number(match[1]) : null;
}

/**
 * Chats with the AI, saved on the Mac. Start one here, or from "Ask about
 * this" under a review: that chat starts with what the AI wrote, so it (and
 * you) can pick up where it left off.
 */
export function Ask({ version }: { version: number }) {
  const store = useChats();
  const status = useAsync(api.aiStatus, []);
  const list = useAsync(api.chats, [store.listVersion, version]);
  const [openId, setOpenId] = useState<number | null>(chatInHash);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const online = isOnline(status.data);

  // Links from the reviews open #/ask/12.
  useEffect(() => {
    const follow = () => setOpenId(chatInHash());
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);

  // Load the open chat fresh from the Mac: another device may have added to it.
  useEffect(() => {
    if (openId === null) return;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    openChat(openId)
      .catch((e: Error) => !cancelled && setLoadError(e.message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [openId]);

  function show(id: number | null) {
    setOpenId(id);
    setStartError(null);
    window.history.replaceState(null, "", id === null ? "#/ask" : `#/ask/${id}`);
    if (id === null) input.current?.focus();
  }

  async function send(text: string) {
    const question = text.trim();
    if (!question || (openId !== null && store.live[openId])) return;
    setDraft("");
    setStartError(null);
    const asked = await ask(openId ?? "new", question, (id) => openId === null && show(id));
    if (!asked.ok) {
      setDraft((current) => current || question); // nothing was saved, so it's ready to send again
      if (asked.id === null) setStartError(asked.error ?? null);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    send(draft);
  }

  function onKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send(draft);
    }
  }

  async function remove(c: ChatSummary) {
    if (!window.confirm(`Delete the chat “${c.title}”? This can't be undone.`)) return;
    try {
      await deleteChat(c.id);
      if (c.id === openId) show(null);
    } catch (e) {
      showToast({ text: (e as Error).message });
    }
  }

  const chats = list.data ?? [];
  const chat = openId !== null ? store.chats[openId] : undefined;
  const live = openId !== null ? store.live[openId] : undefined;
  const error = openId !== null ? store.errors[openId] : undefined;
  const fresh = openId === null || (!!chat && !chat.messages.length && !chat.analysis && !live);

  return (
    <div className="ask-page">
      <h1 className="page-title">Ask AI</h1>
      <div className="ask-page-head">
        <p className="subtle">
          Chat with the AI on your own computer. It looks up the exact numbers in your data and remembers the
          conversation, so you can ask follow-ups. Chats are saved, including the ones about your reviews.
        </p>
        <AiStatusLine status={status} offlineNote="Saved chats still show." />
      </div>

      <div className="chat-layout">
        <aside className="card chat-list" aria-label="Your chats">
          <div className="chat-list-head">
            <button className="btn btn-small btn-primary" type="button" onClick={() => show(null)}>New chat</button>
            {chats.length > 0 && (
              <select className="chat-picker" aria-label="Open a chat" value={openId ?? ""}
                onChange={(e) => show(e.target.value ? Number(e.target.value) : null)}>
                <option value="">New chat</option>
                {chats.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
              </select>
            )}
          </div>
          {list.error && !list.data ? (
            <p className="message error">{list.error}</p>
          ) : chats.length === 0 ? (
            <p className="hint chat-list-empty">{list.data ? "Your chats will be listed here." : "Loading…"}</p>
          ) : (
            <ul>
              {chats.map((c) => (
                <li key={c.id} className={c.id === openId ? "on" : undefined}>
                  <button className="chat-open" type="button" onClick={() => show(c.id)} title={c.title}>
                    <span className="t">{c.title}</span>
                    <span className="d">
                      {c.kind !== "ask" && <span className={`chat-kind kind-${c.kind}`}>{KIND_LABELS[c.kind]}</span>}
                      {store.live[c.id] ? "Answering…" : whenText(c.updated_at)}
                    </span>
                  </button>
                  <button className="chat-del" type="button" aria-label={`Delete “${c.title}”`} title="Delete"
                    onClick={() => remove(c)}>✕</button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <section className="card chat-main">
          {loading && !chat ? (
            <p className="hint chat-intro">Loading the chat…</p>
          ) : loadError && !chat ? (
            <div className="chat-intro">
              <p className="message error">{loadError}</p>
              <button className="btn btn-small" type="button" onClick={() => show(null)}>Start a new chat</button>
            </div>
          ) : fresh ? (
            <div className="chat-intro">
              <h2>What do you want to know?</h2>
              <p className="subtle">
                Ask about your spending, income, subscriptions, savings goals or investments. Under each AI review there's
                also “Ask about this”, which starts a chat that already knows what the review said.
              </p>
              <div className="chips">
                {SUGGESTIONS.map((s) => (
                  <button key={s} type="button" className="chip" disabled={!online} onClick={() => send(s)}>{s}</button>
                ))}
              </div>
              {(startError || error) && <p className="message error">{startError || error}</p>}
            </div>
          ) : (
            <ChatThread chat={chat} live={live} error={error} withOpening className="chat-thread" />
          )}

          <form className="chat-compose" onSubmit={submit}>
            <textarea
              ref={input}
              rows={2}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKey}
              placeholder={online ? "Ask anything. Enter sends, Shift+Enter adds a line." : "The AI is offline right now"}
              aria-label="Your message"
              maxLength={4000}
            />
            {live ? (
              <button className="btn" type="button" onClick={() => stopAnswer(openId!)}>Stop</button>
            ) : (
              <button className="btn btn-primary" type="submit" disabled={!online || !draft.trim()}>Send</button>
            )}
          </form>
          <p className="subtle chat-note">AI can make mistakes, and this isn't professional financial advice.</p>
        </section>
      </div>
    </div>
  );
}
