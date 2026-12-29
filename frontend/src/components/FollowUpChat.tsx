import { useEffect, useState, type FormEvent } from "react";
import type { ChatAbout, ReviewText } from "../api";
import { ask, findChat, stopAnswer, useChats } from "../chats";
import { ChatThread } from "./ChatThread";
import { Sheet } from "./Sheet";

/* "Ask about this", under something the AI wrote: the monthly review, the look
   at ticked categories, the savings check, the investments check.

   The first question starts a saved chat that keeps what the AI wrote and the
   facts it saw, so the model knows what it said, and you can come back to it
   later on the Ask AI page (even after the review itself is gone). One chat
   per analysis: a new review starts a new chat.

   The conversation opens in a drawer over the right side of the page, so the
   numbers it's about stay in view. Closing it doesn't stop an answer. */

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
  const [open, setOpen] = useState(false); // the drawer
  const [draft, setDraft] = useState("");
  const [starting, setStarting] = useState<string | null>(null); // the first question, until its chat exists
  const [startError, setStartError] = useState<string | null>(null);
  const known = about.key in store.byKey;
  const chatId = store.byKey[about.key] ?? null;

  // Was a chat about this started before (maybe on another device)?
  useEffect(() => {
    if (!known) findChat(about.key).catch(() => {}); // offline: it's found next time
  }, [about.key, known]);

  const chat = chatId !== null ? store.chats[chatId] : undefined;
  const live = (chatId !== null ? store.live[chatId] : undefined)
    ?? (starting !== null ? { question: starting, answer: "", steps: [] } : undefined);
  const error = (chatId !== null ? store.errors[chatId] : undefined) ?? startError ?? undefined;
  const questions = chat?.messages.filter((m) => m.role === "user").length ?? 0;

  async function send(text: string) {
    const question = text.trim();
    if (!question || live) return;
    setOpen(true);
    setDraft("");
    setStartError(null);
    if (chatId === null) setStarting(question);
    const asked = await ask(chatId ?? about, question, () => setStarting(null));
    setStarting(null);
    if (!asked.ok) {
      setDraft((current) => current || question);
      if (asked.id === null) setStartError(asked.error ?? null);
    }
  }

  const chips = (
    <div className="chips">
      {suggestions.map((q) => (
        <button key={q} type="button" className="chip" disabled={!online} onClick={() => send(q)}>{q}</button>
      ))}
    </div>
  );
  const form = (inDrawer: boolean) => (
    <form className="inline-form ask-form" onSubmit={(event: FormEvent) => {
      event.preventDefault();
      send(draft);
    }}>
      <input
        type="text"
        ref={inDrawer ? focusWithKeyboard : undefined}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder={online ? "Ask a follow-up…" : "The AI is offline right now"}
        disabled={!online}
        maxLength={4000}
        aria-label="Follow-up question about this analysis"
      />
      {live ? (
        <button className="btn" type="button" disabled={chatId === null} onClick={() => stopAnswer(chatId!)}>Stop</button>
      ) : (
        <button className="btn btn-primary" type="submit" disabled={!online || !draft.trim()}>Ask</button>
      )}
    </form>
  );

  return (
    <div className="follow-up">
      <div className="follow-up-head">
        <h3 className="ai-heading">Ask about this</h3>
        {(questions > 0 || live || error) && (
          <button type="button" className="btn-link" onClick={() => setOpen(true)}>
            {live ? "Answering…" : questions ? `Open the chat (${questions} question${questions === 1 ? "" : "s"})` : "Open the chat"}
          </button>
        )}
      </div>
      {!questions && !live && chips}
      {form(false)}
      {open && (
        <Sheet drawer title={about.title} onClose={() => setOpen(false)}
          action={chatId !== null ? <a className="btn-link" href={`#/ask/${chatId}`}>Open in Ask AI</a> : undefined}>
          <ChatThread chat={chat} live={live} error={error} />
          {form(true)}
        </Sheet>
      )}
    </div>
  );
}

/** Ready to type a follow-up when the drawer opens, except on a phone, where that would cover the answer with a keyboard. */
function focusWithKeyboard(input: HTMLInputElement | null) {
  if (input && window.matchMedia("(hover: hover)").matches) queueMicrotask(() => input.focus());
}
