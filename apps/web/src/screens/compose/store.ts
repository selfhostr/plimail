// Client state of compose (docs/FRONTEND-PLAN.md §2: open compose sessions and the undo bar live in Zustand;
// nothing server-derived goes here).
//
// `openCompose({ mode, messageId })` is the one entry point: the Écrire button, the `c` key, and the
// reading pane's Répondre / Répondre à tous / Transférer call it. The shell shows the floating window
// (ComposeWindow.tsx) while `session` is set.
import { create } from 'zustand';
import type { ComposeDraft } from './draft.ts';
import type { ComposeMode } from './reply.ts';

/** `draft` reopens a message of the Drafts folder. */
export type OpenMode = ComposeMode | 'draft';

export type OpenRequest = {
  mode?: OpenMode;
  messageId?: string;
  /** Fields a new message starts with (a `mailto:` link). */
  prefill?: Partial<Pick<ComposeDraft, 'to' | 'cc' | 'bcc' | 'subject' | 'html' | 'text'>>;
};

export type ComposeSession = {
  /** Changes on every open, so the form starts over. */
  key: number;
  mode: OpenMode;
  messageId: string | undefined;
  prefill: OpenRequest['prefill'];
  /** The content to start from: a message whose send was undone or failed comes back as it was. */
  restore: ComposeDraft | undefined;
  /** Why it came back, shown in the form. */
  notice: string | undefined;
};

export type Toast = {
  key: number;
  text: string;
  /** Undo of a held send. */
  undo?: { pendingId: string; until: number; draft: ComposeDraft };
};

type ComposeState = {
  session: ComposeSession | null;
  /** The floating window is folded to its bar. */
  minimized: boolean;
  toast: Toast | null;
  openCompose: (request?: OpenRequest) => void;
  reopen: (draft: ComposeDraft, notice?: string) => void;
  closeCompose: () => void;
  setMinimized: (minimized: boolean) => void;
  showToast: (toast: Omit<Toast, 'key'>) => void;
  dismissToast: (key?: number) => void;
};

let seq = 0;

export const useCompose = create<ComposeState>()((set, get) => ({
  session: null,
  minimized: false,
  toast: null,
  openCompose: ({ mode = 'new', messageId, prefill } = {}) => {
    const current = get().session;
    // A second "new message" while one is open keeps the one being written; a link with fields does not.
    if (current && mode === 'new' && current.mode === 'new' && !prefill) {
      set({ minimized: false });
      return;
    }
    // The draft being written is already open.
    if (current && mode === 'draft' && current.mode === 'draft' && current.messageId === messageId) {
      set({ minimized: false });
      return;
    }
    set({
      session: { key: ++seq, mode, messageId, prefill, restore: undefined, notice: undefined },
      minimized: false,
    });
  },
  reopen: (draft, notice) =>
    set({
      session: {
        key: ++seq,
        mode: 'new',
        messageId: undefined,
        prefill: undefined,
        restore: draft,
        notice,
      },
      minimized: false,
    }),
  closeCompose: () => set({ session: null, minimized: false }),
  setMinimized: (minimized) => set({ minimized }),
  showToast: (toast) => set({ toast: { ...toast, key: ++seq } }),
  dismissToast: (key) => {
    if (key === undefined || get().toast?.key === key) set({ toast: null });
  },
}));

/** For callers outside React (keyboard handlers, the reading pane's menu). */
export const openCompose = (request?: OpenRequest) => useCompose.getState().openCompose(request);
