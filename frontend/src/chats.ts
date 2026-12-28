/* Saved chats with the AI, shared by the Ask AI page and the "Ask about this"
   boxes under each review.

   Chats are saved on the Mac (the server keeps every question and answer), so
   they're there the next time you open the app, on any device. This module
   holds the ones you've opened, and the answers being written right now. It
   lives outside any component, so an answer keeps coming in while you switch
   pages, and both places show the same conversation. */

import { useSyncExternalStore } from "react";
import { api, streamChat, type Chat, type ChatAbout, type ChatStep } from "./api";

/** A question the AI is answering right now. */
export interface Live {
  question: string;
  answer: string; // so far
  steps: ChatStep[]; // lookups so far
}

interface State {
  chats: Record<number, Chat>; // opened chats
  live: Record<number, Live>;
  errors: Record<number, string>; // why the last question failed (cleared on the next)
  byKey: Record<string, number | null>; // analysis -> its chat (null: none yet)
  listVersion: number; // bumped when the list of chats changes
}

let state: State = { chats: {}, live: {}, errors: {}, byKey: {}, listVersion: 0 };
const listeners = new Set<() => void>();
const stoppers = new Map<number, AbortController>();

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

function without<T>(record: Record<number, T>, id: number): Record<number, T> {
  const { [id]: _, ...rest } = record;
  return rest;
}

export function useChats(): State {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );
}

/** Load a chat (fresh from the Mac) so it can be shown. */
export async function openChat(id: number): Promise<Chat> {
  const chat = await api.chat(id);
  if (!state.live[id]) set({ chats: { ...state.chats, [id]: chat } });
  return chat;
}

/** The chat about something the AI wrote, if one was started. */
export async function findChat(key: string): Promise<number | null> {
  const { chat } = await api.chatAbout(key);
  const started = state.byKey[key];
  if (typeof started === "number") return started; // a question started it meanwhile
  if (chat && !state.live[chat.id]) {
    set({ chats: { ...state.chats, [chat.id]: chat }, byKey: { ...state.byKey, [key]: chat.id } });
  } else {
    set({ byKey: { ...state.byKey, [key]: chat?.id ?? null } });
  }
  return chat?.id ?? null;
}

export interface Asked {
  id: number | null; // the chat (null if it couldn't be started)
  ok: boolean; // the answer arrived and was saved
  error?: string; // why not (also kept in ``errors`` under the chat)
}

/**
 * Ask a question: in a chat (its id), in a new chat ("new"), or about
 * something the AI wrote (its chat is started the first time; ``onChat``
 * hears its id right away, before the answer). If the answer doesn't arrive,
 * nothing is saved.
 */
export async function ask(
  target: number | "new" | ChatAbout, question: string, onChat?: (id: number) => void,
): Promise<Asked> {
  question = question.trim();
  let id: number | null = typeof target === "number" ? target : null;
  if (!question || (id !== null && state.live[id])) return { id, ok: false };
  if (id === null) {
    try {
      const chat = await api.startChat(target === "new" ? undefined : (target as ChatAbout));
      id = chat.id;
      const byKey = typeof target === "object" ? { ...state.byKey, [target.key]: id } : state.byKey;
      set({ chats: { ...state.chats, [id]: state.chats[id] ?? chat }, byKey });
      onChat?.(id);
    } catch (e) {
      return { id: null, ok: false, error: (e as Error).message };
    }
  }

  const chatId = id;
  const controller = new AbortController();
  stoppers.set(chatId, controller);
  let live: Live = { question, answer: "", steps: [] };
  set({ live: { ...state.live, [chatId]: live }, errors: without(state.errors, chatId) });
  const update = (next: Live) => {
    live = next;
    set({ live: { ...state.live, [chatId]: live } });
  };

  let finished = false;
  try {
    await streamChat(chatId, question, (event) => {
      if ("delta" in event) update({ ...live, answer: live.answer + event.delta });
      else if ("restart" in event) update({ ...live, answer: "" });
      else if ("step" in event) update({ ...live, answer: "", steps: [...live.steps, event.step] });
      else if ("error" in event) throw new Error(event.error);
      else if ("done" in event) {
        finished = true;
        const chat = state.chats[chatId];
        set({
          chats: chat
            ? { ...state.chats, [chatId]: { ...chat, ...event.chat, messages: [...chat.messages, ...event.messages] } }
            : state.chats,
          live: without(state.live, chatId),
          listVersion: state.listVersion + 1,
        });
        if (!chat) openChat(chatId).catch(() => {});
      }
    }, controller.signal);
    if (!finished) throw new Error("The answer was cut off before it finished. Nothing was saved.");
    return { id: chatId, ok: true };
  } catch (e) {
    const error = (e as Error).name === "AbortError" ? "Stopped. Nothing was saved." : (e as Error).message;
    set({ live: without(state.live, chatId), errors: { ...state.errors, [chatId]: error } });
    return { id: chatId, ok: false, error };
  } finally {
    stoppers.delete(chatId);
  }
}

/** Stop the answer being written (nothing is saved). */
export function stopAnswer(id: number): void {
  stoppers.get(id)?.abort();
}

export async function deleteChat(id: number): Promise<void> {
  stopAnswer(id);
  await api.deleteChat(id);
  const byKey = Object.fromEntries(Object.entries(state.byKey).map(([key, chat]) => [key, chat === id ? null : chat]));
  set({
    chats: without(state.chats, id), live: without(state.live, id), errors: without(state.errors, id), byKey,
    listVersion: state.listVersion + 1,
  });
}
