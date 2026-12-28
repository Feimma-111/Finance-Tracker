import { useEffect, useState, type FormEvent } from "react";
import type { ChatAbout, ReviewText } from "../api";
import { ask, findChat, stopAnswer, useChats } from "../chats";
import { ChatThread } from "./ChatThread";

/* "Ask about this", under something the AI wrote: the monthly review, the look
   at ticked categories, the savings check, the investments check.

   The first question starts a saved chat that keeps what the AI wrote and the
   facts it saw, so the model knows what it said, and you can come back to it
   later on the Ask AI page (even after the review itself is gone). One chat
   per analysis: a new review starts a new chat. */

/** What the AI wrote, as Markdown, for the chat to continue from. */
export function reviewText(review: ReviewText): string {
  return analysisText(review.headline, [["What stood out", review.observations], ["Ideas", review.suggestions]]);
}

/** A headline and its sections ("What stood out", "Ideas"...), as Markdown. */
export function analysisText(headline: string, sections: [string, string[]][]): string {
  const parts = [`**${headline}**`];
  for (const [title, items] of sections) {
    if (items.length) parts.push(`${title}:\n${items.map((item) => `- ${item}`).join("\n")}`);
  }
  return parts.join("\n\n");
}

export function FollowUpChat({ about, online, suggestions }: {
  about: ChatAbout;
  online: boolean;
  suggestions: string[];
}) {
  const store = useChats();
  const [draft, setDraft] = useState("");
  const [startError, setStartError] = useState<string | null>(null);
  const known = about.key in store.byKey;
  const chatId = store.byKey[about.key] ?? null;

  // Was a chat about this started before (maybe on another device)?
  useEffect(() => {
    if (!known) findChat(about.key).catch(() => {}); // offline: it's found next time
  }, [about.key, known]);

  const chat = chatId !== null ? store.chats[chatId] : undefined;
  const live = chatId !== null ? store.live[chatId] : undefined;
  const error = (chatId !== null ? store.errors[chatId] : undefined) ?? startError ?? undefined;
  const started = !!(chat?.messages.length || live);

  async function send(text: string) {
    const question = text.trim();
    if (!question || live) return;
    setDraft("");
    setStartError(null);
    const asked = await ask(chatId ?? about, question);
    if (!asked.ok) {
      setDraft((current) => current || question);
      if (asked.id === null) setStartError(asked.error ?? null);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    send(draft);
  }

  return (
    <div className="follow-up">
      <div className="follow-up-head">
        <h3 className="ai-heading">Ask about this</h3>
        {chatId !== null && started && <a className="btn-link" href={`#/ask/${chatId}`}>Open in Ask AI</a>}
      </div>
      {started || error ? (
        <ChatThread chat={chat} live={live} error={error} />
      ) : (
        <div className="chips">
          {suggestions.map((q) => (
            <button key={q} type="button" className="chip" disabled={!online} onClick={() => send(q)}>{q}</button>
          ))}
        </div>
      )}
      <form className="inline-form ask-form" onSubmit={submit}>
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={online ? "Ask a follow-up…" : "The AI is offline right now"}
          disabled={!online}
          maxLength={4000}
          aria-label="Follow-up question about this analysis"
        />
        {live ? (
          <button className="btn" type="button" onClick={() => stopAnswer(chatId!)}>Stop</button>
        ) : (
          <button className="btn btn-primary" type="submit" disabled={!online || !draft.trim()}>Ask</button>
        )}
      </form>
    </div>
  );
}
