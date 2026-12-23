// The Assistant: the one conversation panel of the app, with one history wherever it is opened. It talks about the
// mail or the calendar event open (`read`, a column at the right of the page) or, while a window of Écrire is
// open, about its draft (`compose`, docked against that window and closing with it). It opens from the button at the
// foot of the left column, from Écrire's AI menu, or with Ctrl/⌘ J. This file is what the first screen needs
// (whether the column is open, in which mode, what it talks about, the key that opens it); the column itself is a
// chunk of its own (AssistantDock.tsx, loaded when it opens).
import type { AiEventItem, AiFoundMessage } from '@plimail/contract';
import { useEffect } from 'react';
import { create } from 'zustand';
import type { ChatContext } from './chat.ts';

/** The message open in the reading pane, as the column names it. */
export type DockMail = AiFoundMessage & {
  /** Its Message-ID header, which a task made from it points back to. */
  messageId?: string | null;
  /** Its thread, whose earlier messages the server reads with it. */
  thread?: string | null;
};

/** The event open in the agenda. `id` is the occurrence's, `<eventId>:<recurrenceId>`. */
export type DockEvent = AiEventItem & { id: string; guests: { name: string | null; email: string }[] };

export type DockMode = 'read' | 'compose';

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
  /** Joins these files to the message, as the paperclip of Écrire does. */
  attach: (files: File[]) => void;
};

type DockState = {
  open: boolean;
  mode: DockMode;
  /** The message open in the reading pane; null on any other screen or with no message open. */
  mail: DockMail | null;
  /** The event whose details are open in the agenda. */
  event: DockEvent | null;
  /** The mail or event (`id`) the user took out of the context: out until another one opens. */
  removed: string | null;
  /** Écrire, while it is open. */
  compose: DockCompose | null;
  /** Opens the column in this mode (Écrire's AI menu). */
  openIn: (mode: DockMode) => void;
  setOpen: (open: boolean) => void;
  setMail: (mail: DockMail | null) => void;
  setEvent: (event: DockEvent | null) => void;
  setCompose: (compose: DockCompose | null) => void;
};

/** Another item opened puts an end to the removal; the same one again, or none, does not. */
const still = (removed: string | null, item: { id: string } | null) =>
  item && item.id !== removed ? null : removed;

export const useAssistantDock = create<DockState>()((set) => ({
  open: false,
  mode: 'read',
  mail: null,
  event: null,
  removed: null,
  compose: null,
  openIn: (mode) => set((s) => ({ open: true, mode: mode === 'compose' && !s.compose ? 'read' : mode })),
  setOpen: (open) => set({ open }),
  setMail: (mail) =>
    set((s) =>
      s.mail?.id === mail?.id && s.mail?.subject === mail?.subject
        ? s
        : { mail, removed: still(s.removed, mail) },
    ),
  setEvent: (event) => set((s) => ({ event, removed: still(s.removed, event) })),
  // Écrire closed: a column about its draft closes with it.
  setCompose: (compose) =>
    set((s) => {
      const gone = !compose && s.mode === 'compose';
      return { compose, mode: gone ? 'read' : s.mode, open: gone ? false : s.open };
    }),
}));

// What opened the column (the button or the menu that opened it), for the caret to go back to on close.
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

/**
 * Opens the column, or closes it when it is open: the one way in (the sidebar's button, Ctrl J / ⌘J). With a window
 * of Écrire open it talks about the draft, docked against that window; otherwise it is the right-hand column, about
 * the message selected. The conversation is the same in both.
 */
export function toggleAssistant(from: HTMLElement | null = null): void {
  const { open, compose, openIn } = useAssistantDock.getState();
  if (open) {
    closeDock();
    return;
  }
  noteOpener(from);
  openIn(compose ? 'compose' : 'read');
}

/** Ctrl J (⌘J on a Mac) opens or closes the column from any screen, even while typing. */
export function useDockKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'j' || e.altKey || e.shiftKey || e.defaultPrevented) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      toggleAssistant(document.activeElement instanceof HTMLElement ? document.activeElement : null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** The reading pane says which message is open, for as long as it shows it. */
export function usePublishDockMail(mail: DockMail | null) {
  const id = mail?.id ?? null;
  const subject = mail?.subject ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new object at each render; its id and subject say when it is another mail
  useEffect(() => {
    useAssistantDock.getState().setMail(mail);
  }, [id, subject]);
  useEffect(() => () => useAssistantDock.getState().setMail(null), []);
}
