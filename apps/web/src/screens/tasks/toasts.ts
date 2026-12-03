// The one-line notice at the bottom of the screen that lets an action be taken back: « Tâche terminée.
// Annuler ». A single notice at a time: a new one settles the one it replaces (a deferred delete then
// happens at once, it can no longer be undone).
import { useSyncExternalStore } from 'react';

export type Toast = {
  id: number;
  message: string;
  /** The label of the button that takes the action back. */
  undoLabel: string;
  undo: () => void;
  /** Runs once when the notice goes away without being undone (time, or a newer notice). */
  commit?: () => void;
  /** How long it stays, in ms. */
  duration: number;
};

let current: Toast | null = null;
let counter = 0;
// The clock is here and not in the notice's component: leaving the screen must not leave a delete pending.
let timer: ReturnType<typeof setTimeout> | undefined;
const arm = () => {
  clearTimeout(timer);
  if (current) {
    const { id, duration } = current;
    timer = setTimeout(() => settleToast(id, false), duration);
  }
};
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

export const UNDO_MS = 8000;

/** Shows a notice. Returns its id. */
export function pushToast(toast: Omit<Toast, 'id' | 'duration'> & { duration?: number }): number {
  const previous = current;
  counter += 1;
  current = { duration: UNDO_MS, ...toast, id: counter };
  previous?.commit?.();
  arm();
  emit();
  return counter;
}

/** The notice goes away: undone, or left to stand. */
export function settleToast(id: number, undone: boolean) {
  const toast = current;
  if (!toast || toast.id !== id) return;
  clearTimeout(timer);
  current = null;
  emit();
  if (undone) toast.undo();
  else toast.commit?.();
}

/** Undoes what the notice on screen offers, if any (Ctrl+Z). Returns whether there was one. */
export function undoCurrentToast(): boolean {
  if (!current) return false;
  settleToast(current.id, true);
  return true;
}

/** The pointer or the focus is on the notice: it waits, and starts its time again when they leave. */
export const holdToast = () => clearTimeout(timer);
export const releaseToast = arm;

/** Tests: forget the notice without running anything. */
export function clearToasts() {
  clearTimeout(timer);
  current = null;
  emit();
}

export function useToast(): Toast | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}
