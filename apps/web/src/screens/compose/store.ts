// Client state of compose (the web plan).
//
// `openCompose({ mode, messageId })` is the one entry point: the Écrire button, the `c` key, and the
// reading pane's Répondre / Répondre à tous / Transférer call it. Several messages can be written at once: each
// open session is a window of its own (ComposeWindow.tsx) with its own draft, side by side at the bottom right.
// When the row has no room left for one more, the window brought forward longest ago folds to its bar
// (`foldToFit` of windowSize.ts, applied by ComposeWindow.tsx), and a press on the bar opens it again.

import { create } from 'zustand';
import { uuid } from '../../app/uuid.ts';
import type { ComposeDraft } from './draft.ts';
import type { ComposeMode, ThreadForward } from './reply.ts';
import { boxOf } from './sender.ts';

/** `draft` reopens a message of the Drafts folder. */
export type OpenMode = ComposeMode | ThreadForward | 'draft';

export type OpenRequest = {
  mode?: OpenMode;
  messageId?: string;
  /** The mails of the conversation to forward, oldest first (`forwardThread`); `messageId` is the newest. */
  thread?: string[];
  /** Fields a new message starts with (a `mailto:` link). */
  prefill?: Partial<
    Pick<ComposeDraft, 'from' | 'to' | 'cc' | 'bcc' | 'subject' | 'html' | 'text' | 'attachments'>
  >;
  /** The account of the mailbox it is written from; by default the one on screen (`here`). */
  box?: string;
};

export type ComposeSession = {
  /** Unique to each open window, and new on every open, so that a form starts over. */
  key: number;
  /** The name of its copy in this browser (localDraft.ts): kept across reloads, unlike `key`. */
  localId: string;
  mode: OpenMode;
  messageId: string | undefined;
  thread: string[] | undefined;
  prefill: OpenRequest['prefill'];
  /** The content to start from: a message whose send was undone or failed comes back as it was. */
  restore: ComposeDraft | undefined;
  /** Why it came back, shown in the form. */
  notice: string | undefined;
  /** The account of the mailbox the window was opened from (sender.ts). */
  box: string | undefined;
  /** Folded to its bar. */
  minimized: boolean;
  /** When it was last opened or brought forward: the lowest folds first when the row is full. */
  front: number;
};

export type Toast = {
  key: number;
  text: string;
  /** Undo of a held send. */
  undo?: { pendingId: string; until: number; draft: ComposeDraft };
  /** Stays until closed: something the user has to do, which must not fade away unread. */
  stays?: boolean;
};

type ComposeState = {
  /** The open windows, oldest first. */
  sessions: ComposeSession[];
  /** The account of the mailbox on screen, kept by the shell (ComposeLayer.tsx); none in the unified views. */
  here: string | undefined;
  setHere: (pathname: string) => void;
  toast: Toast | null;
  /** Undos the server has not answered yet: their message is neither on screen nor gone (ComposePopup.tsx). */
  undoing: number;
  openCompose: (request?: OpenRequest) => void;
  /** `localId`: the copy in this browser it comes from, which it goes on writing. */
  reopen: (draft: ComposeDraft, notice?: string, localId?: string) => void;
  closeCompose: (key: number) => void;
  setMinimized: (key: number, minimized: boolean) => void;
  /** Folds these windows to their bars, for want of room in the row (ComposeWindow.tsx). */
  fold: (keys: readonly number[]) => void;
  showToast: (toast: Omit<Toast, 'key'>) => void;
  dismissToast: (key?: number) => void;
};

let seq = 0;

/** `key` unfolded and brought forward; the others stay as they are, side by side while the row has room. */
function unfold(sessions: ComposeSession[], key: number): ComposeSession[] {
  const front = ++seq;
  return sessions.map((x) => (x.key === key ? { ...x, minimized: false, front } : x));
}

export const useCompose = create<ComposeState>()((set, get) => {
  const add = (
    session: Omit<ComposeSession, 'key' | 'localId' | 'minimized' | 'front'>,
    localId: string = uuid(),
  ) => {
    const key = ++seq;
    set({ sessions: [...get().sessions, { ...session, key, localId, minimized: false, front: key }] });
  };
  return {
    sessions: [],
    here: undefined,
    setHere: (pathname) => {
      const here = boxOf(pathname);
      if (here !== get().here) set({ here });
    },
    toast: null,
    undoing: 0,
    openCompose: ({ mode = 'new', messageId, thread, prefill, box } = {}) => {
      // A draft already open, or the same answer to the same mail, comes to the front rather than opening twice.
      const same =
        mode !== 'new' && !prefill
          ? get().sessions.find((x) => x.mode === mode && x.messageId === messageId && !x.restore)
          : undefined;
      if (same) {
        set({ sessions: unfold(get().sessions, same.key) });
        return;
      }
      add({
        mode,
        messageId,
        thread,
        prefill,
        restore: undefined,
        notice: undefined,
        box: box ?? get().here,
      });
    },
    reopen: (draft, notice, localId) =>
      add(
        {
          mode: 'new',
          messageId: undefined,
          thread: undefined,
          prefill: undefined,
          restore: draft,
          notice,
          box: undefined,
        },
        localId,
      ),
    closeCompose: (key) => set({ sessions: get().sessions.filter((x) => x.key !== key) }),
    setMinimized: (key, minimized) => {
      const sessions = get().sessions;
      set({
        sessions: minimized
          ? sessions.map((x) => (x.key === key ? { ...x, minimized: true } : x))
          : unfold(sessions, key),
      });
    },
    fold: (keys) => {
      if (keys.length === 0) return;
      set({ sessions: get().sessions.map((x) => (keys.includes(x.key) ? { ...x, minimized: true } : x)) });
    },
    showToast: (toast) => set({ toast: { ...toast, key: ++seq } }),
    dismissToast: (key) => {
      if (key === undefined || get().toast?.key === key) set({ toast: null });
    },
  };
});

/** For callers outside React (keyboard handlers, the reading pane's menu). */
export const openCompose = (request?: OpenRequest) => useCompose.getState().openCompose(request);

/** The window in front (the unfolded one brought forward last, else the last opened); null when none is open. */
export function currentSession(): ComposeSession | null {
  const { sessions } = useCompose.getState();
  const open = sessions.filter((x) => !x.minimized);
  return (
    open.reduce<ComposeSession | null>((a, x) => (a && a.front > x.front ? a : x), null) ??
    sessions.at(-1) ??
    null
  );
}
