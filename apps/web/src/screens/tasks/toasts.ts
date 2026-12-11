// The notice that lets a task action be taken back: « Tâche terminée. Annuler ». It is shown by the app's one
// notice (`toast/`); this keeps what only tasks need. A single notice at a time: a new one settles the one it
// replaces (a deferred delete then happens at once, it can no longer be undone).
import { t } from '../../strings.ts';
import { closeToast, resetToasts, showToast } from '../../toast/store.ts';

export const UNDO_MS = 8000;

const SLOT = 'tasks';
let current: { id: number; undo: () => void } | null = null;

export type TaskToast = {
  message: string;
  /** The label of the button that takes the action back. */
  undoLabel: string;
  undo: () => void;
  /** Runs once when the notice goes away without being undone (time, the cross, or a newer notice). */
  commit?: () => void;
  /** How long it stays, in ms. */
  duration?: number;
};

/** Shows a notice. Returns its id. */
export function pushToast(toast: TaskToast): number {
  const id = showToast({
    slot: SLOT,
    text: toast.message,
    ms: toast.duration ?? UNDO_MS,
    actions: [{ label: toast.undoLabel, run: toast.undo }],
    close: { label: t.messages.dismiss },
    onEnd: (why) => {
      if (current?.id === id) current = null;
      if (why !== 'acted') toast.commit?.();
    },
  });
  current = { id, undo: toast.undo };
  return id;
}

/** Undoes what the notice on screen offers, if any (Ctrl+Z). Returns whether there was one. */
export function undoCurrentToast(): boolean {
  if (!current) return false;
  const { id, undo } = current;
  current = null;
  closeToast(id, 'acted');
  undo();
  return true;
}

/** Tests: forget the notice without running anything. */
export function clearToasts() {
  current = null;
  resetToasts();
}
