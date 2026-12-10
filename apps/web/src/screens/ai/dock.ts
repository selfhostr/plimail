// The Assistant of Courrier: a conversation in a column at the right of every screen, about the message open
// in the reading pane when there is one. This file is what the first screen needs (whether the column is open,
// which message it talks about, the key that opens it); the column itself is a chunk of its own
// (AssistantDock.tsx, loaded when it opens).
import { useEffect } from 'react';
import { create } from 'zustand';
import { expectedUser } from '../../app/activeUser.ts';
import type { ChatMessage } from './chat.ts';

/** The message open in the reading pane, as the column names it. */
export type DockMail = { id: string; subject: string | null };

type DockState = {
  open: boolean;
  /** The message open in the reading pane; null on any other screen or with no message open. */
  mail: DockMail | null;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  setMail: (mail: DockMail | null) => void;
};

export const useAssistantDock = create<DockState>()((set) => ({
  open: false,
  mail: null,
  setOpen: (open) => set({ open }),
  toggle: () => set((s) => ({ open: !s.open })),
  setMail: (mail) =>
    set((s) => (s.mail?.id === mail?.id && s.mail?.subject === mail?.subject ? s : { mail })),
}));

/** Conversations kept, the oldest forgotten first. */
export const DOCK_MAX_CONVERSATIONS = 20;

// One conversation per message (and one with no message), for this tab only: nothing is stored on the server
// or in the browser's storage, a reload forgets them. Keyed by the user too, so that a switch of user on this
// page never shows one user's conversation to another.
const conversations = new Map<string, ChatMessage[]>();

const keyOf = (mailId: string | null) => `${expectedUser() ?? ''}\u0000${mailId ?? ''}`;

export function loadConversation(mailId: string | null): ChatMessage[] {
  return conversations.get(keyOf(mailId)) ?? [];
}

export function saveConversation(mailId: string | null, messages: ChatMessage[]): void {
  const key = keyOf(mailId);
  conversations.delete(key);
  if (messages.length === 0) return;
  conversations.set(key, messages);
  while (conversations.size > DOCK_MAX_CONVERSATIONS) {
    const oldest = conversations.keys().next().value;
    if (oldest === undefined) break;
    conversations.delete(oldest);
  }
}

/** For the tests. */
export function resetDock(): void {
  conversations.clear();
  useAssistantDock.setState({ open: false, mail: null });
}

/** Ctrl J (⌘J on a Mac) opens or closes the column, from any screen, even while typing. */
export function useDockKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'j' || e.altKey || e.shiftKey || e.defaultPrevented) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      useAssistantDock.getState().toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** The reading pane says which message is open, for as long as it shows it. */
export function usePublishDockMail(mail: DockMail | null) {
  const id = mail?.id ?? null;
  const subject = mail?.subject ?? null;
  useEffect(() => {
    useAssistantDock.getState().setMail(id ? { id, subject } : null);
  }, [id, subject]);
  useEffect(() => () => useAssistantDock.getState().setMail(null), []);
}
