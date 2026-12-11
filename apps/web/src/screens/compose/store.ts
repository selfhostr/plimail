// Client state of compose (docs/FRONTEND-PLAN.md §2: open compose sessions and the undo bar live in Zustand;
// nothing server-derived goes here).
//
// `openCompose({ mode, messageId })` is the one entry point: the Écrire button, the `c` key, and the
// reading pane's Répondre / Répondre à tous / Transférer call it. Several messages can be written at once: each
// open session is a window of its own (ComposeWindow.tsx) with its own draft. One of them at most is unfolded;
// the others wait as bars at the bottom right.
import { create } from 'zustand';
import type { ComposeDraft } from './draft.ts';
import type { ComposeMode } from './reply.ts';
import { boxOf } from './sender.ts';

/** `draft` reopens a message of the Drafts folder. */
export type OpenMode = ComposeMode | 'draft';

export type OpenRequest = {
  mode?: OpenMode;
  messageId?: string;
  /** Fields a new message starts with (a `mailto:` link). */
  prefill?: Partial<Pick<ComposeDraft, 'to' | 'cc' | 'bcc' | 'subject' | 'html' | 'text'>>;
  /** The account of the mailbox it is written from; by default the one on screen (`here`). */
  box?: string;
};

export type ComposeSession = {
  /** Unique to each open window, and new on every open, so that a form starts over. */
  key: number;
  mode: OpenMode;
  messageId: string | undefined;
  prefill: OpenRequest['prefill'];
  /** The content to start from: a message whose send was undone or failed comes back as it was. */
  restore: ComposeDraft | undefined;
  /** Why it came back, shown in the form. */
  notice: string | undefined;
  /** The account of the mailbox the window was opened from (sender.ts). */
  box: string | undefined;
  /** Folded to its bar. */
  minimized: boolean;
};

export type Toast = {
  key: number;
  text: string;
  /** Undo of a held send. */
  undo?: { pendingId: string; until: number; draft: ComposeDraft };
};

type ComposeState = {
  /** The open windows, oldest first. */
  sessions: ComposeSession[];
  /** The account of the mailbox on screen, kept by the shell (ComposeLayer.tsx); none in the unified views. */
  here: string | undefined;
  setHere: (pathname: string) => void;
  toast: Toast | null;
  openCompose: (request?: OpenRequest) => void;
  reopen: (draft: ComposeDraft, notice?: string) => void;
  closeCompose: (key: number) => void;
  setMinimized: (key: number, minimized: boolean) => void;
  showToast: (toast: Omit<Toast, 'key'>) => void;
  dismissToast: (key?: number) => void;
};

let seq = 0;

/** `key` unfolded and every other window folded: one draft is in front at a time. */
function unfold(sessions: ComposeSession[], key: number): ComposeSession[] {
  return sessions.map((x) => {
    const minimized = x.key !== key;
    return x.minimized === minimized ? x : { ...x, minimized };
  });
}

export const useCompose = create<ComposeState>()((set, get) => {
  const add = (session: Omit<ComposeSession, 'key' | 'minimized'>) => {
    const key = ++seq;
    set({ sessions: unfold([...get().sessions, { ...session, key, minimized: false }], key) });
  };
  return {
    sessions: [],
    here: undefined,
    setHere: (pathname) => {
      const here = boxOf(pathname);
      if (here !== get().here) set({ here });
    },
    toast: null,
    openCompose: ({ mode = 'new', messageId, prefill, box } = {}) => {
      // A draft already open, or the same answer to the same mail, comes to the front rather than opening twice.
      const same =
        mode !== 'new' && !prefill
          ? get().sessions.find((x) => x.mode === mode && x.messageId === messageId && !x.restore)
          : undefined;
      if (same) {
        set({ sessions: unfold(get().sessions, same.key) });
        return;
      }
      add({ mode, messageId, prefill, restore: undefined, notice: undefined, box: box ?? get().here });
    },
    reopen: (draft, notice) =>
      add({ mode: 'new', messageId: undefined, prefill: undefined, restore: draft, notice, box: undefined }),
    closeCompose: (key) => set({ sessions: get().sessions.filter((x) => x.key !== key) }),
    setMinimized: (key, minimized) => {
      const sessions = get().sessions;
      set({
        sessions: minimized
          ? sessions.map((x) => (x.key === key ? { ...x, minimized: true } : x))
          : unfold(sessions, key),
      });
    },
    showToast: (toast) => set({ toast: { ...toast, key: ++seq } }),
    dismissToast: (key) => {
      if (key === undefined || get().toast?.key === key) set({ toast: null });
    },
  };
});

/** For callers outside React (keyboard handlers, the reading pane's menu). */
export const openCompose = (request?: OpenRequest) => useCompose.getState().openCompose(request);

/** The window in front (the unfolded one, else the last opened); null when none is open. */
export function currentSession(): ComposeSession | null {
  const { sessions } = useCompose.getState();
  return sessions.find((x) => !x.minimized) ?? sessions.at(-1) ?? null;
}
