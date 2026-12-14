// The Assistant: the one conversation panel of the app, a column at the right of every screen. It talks about
// the message open in the reading pane (`read`), about the draft of Écrire (`compose`, while Écrire is open, docked
// against its window and closing with it), or
// looks for mail in the user's mailbox (`search`, the AI button of the search field). It opens from the AI menu
// (its first entry), from that button, or with Ctrl/⌘ J. This file is what the first screen needs (whether the
// column is open, in which mode, what it talks about, the key that opens it); the column itself is a chunk of its
// own (AssistantDock.tsx, loaded when it opens).
import { useEffect } from 'react';
import { create } from 'zustand';
import type { ChatContext, ChatMessage } from './chat.ts';

/** The message open in the reading pane, as the column names it. */
export type DockMail = { id: string; subject: string | null };

export type DockMode = 'read' | 'compose' | 'search';

/** What Écrire lends the column while it is open: its draft to read, and where an answer goes. */
export type DockCompose = {
  /** The form of Écrire: its conversation lives as long as it. */
  key: string;
  subject: () => string;
  /** The draft as it is now and the message being answered, read with each request. */
  chatContext: () => ChatContext;
  /** The window of Écrire the column docks against; null when Écrire is the page itself (the window of its own). */
  anchor: () => HTMLElement | null;
  replace: (text: string) => void;
  insert: (text: string) => void;
};

type DockState = {
  open: boolean;
  mode: DockMode;
  /** The message open in the reading pane; null on any other screen or with no message open. */
  mail: DockMail | null;
  /** Écrire, while it is open. */
  compose: DockCompose | null;
  /** Opens the column in this mode (the AI menu, the search field's button). */
  openIn: (mode: DockMode) => void;
  setOpen: (open: boolean) => void;
  setMail: (mail: DockMail | null) => void;
  setCompose: (compose: DockCompose | null) => void;
};

export const useAssistantDock = create<DockState>()((set) => ({
  open: false,
  mode: 'read',
  mail: null,
  compose: null,
  openIn: (mode) => set((s) => ({ open: true, mode: mode === 'compose' && !s.compose ? 'read' : mode })),
  setOpen: (open) => set({ open }),
  setMail: (mail) =>
    set((s) => (s.mail?.id === mail?.id && s.mail?.subject === mail?.subject ? s : { mail })),
  // Écrire closed: a column about its draft closes with it.
  setCompose: (compose) =>
    set((s) => {
      const gone = !compose && s.mode === 'compose';
      return { compose, mode: gone ? 'read' : s.mode, open: gone ? false : s.open };
    }),
}));

// What opened the column (the AI menu's button, the search field's), for the caret to go back to on close.
let opener: HTMLElement | null = null;

export function noteOpener(el: HTMLElement | null): void {
  opener = el;
}

/** Closes the column and gives the caret back to what opened it, else to the page. */
export function closeDock(): void {
  useAssistantDock.getState().setOpen(false);
  const back = opener?.isConnected ? opener : document.getElementById('main');
  back?.focus();
}

/** Conversations kept, the oldest forgotten first. */
export const DOCK_MAX_CONVERSATIONS = 20;

// One conversation per message (and one with no message), for this tab only: nothing is stored on the server
// or in the browser's storage, a reload forgets them.
const conversations = new Map<string, ChatMessage[]>();
/** The id of the saved (server side) conversation each one is, so that coming back goes on with it. */
const savedIds = new Map<string, string>();

const keyOf = (mailId: string | null) => mailId ?? '';

export function loadConversation(mailId: string | null): ChatMessage[] {
  return conversations.get(keyOf(mailId)) ?? [];
}

export function saveConversation(mailId: string | null, messages: ChatMessage[]): void {
  const key = keyOf(mailId);
  conversations.delete(key);
  if (messages.length === 0) {
    savedIds.delete(key);
    return;
  }
  conversations.set(key, messages);
  while (conversations.size > DOCK_MAX_CONVERSATIONS) {
    const oldest = conversations.keys().next().value;
    if (oldest === undefined) break;
    conversations.delete(oldest);
    savedIds.delete(oldest);
  }
}

export function loadConversationId(mailId: string | null): string | null {
  return savedIds.get(keyOf(mailId)) ?? null;
}

export function saveConversationId(mailId: string | null, id: string | null): void {
  if (id) savedIds.set(keyOf(mailId), id);
  else savedIds.delete(keyOf(mailId));
}

/** For the tests. */
export function resetDock(): void {
  conversations.clear();
  savedIds.clear();
  opener = null;
  useAssistantDock.setState({ open: false, mode: 'read', mail: null, compose: null });
}

/** Ctrl J (⌘J on a Mac) opens or closes the column, in its last mode, from any screen, even while typing. */
export function useDockKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'j' || e.altKey || e.shiftKey || e.defaultPrevented) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const { open, compose, openIn, setOpen } = useAssistantDock.getState();
      if (open) return closeDock();
      const from = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      noteOpener(from);
      // From inside Écrire, the column talks about the draft; elsewhere it opens as it was last.
      if (compose && from?.closest('[data-compose-pane]')) openIn('compose');
      else setOpen(true);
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
