// Whether the formatting bar of Écrire shows: the « Aa » of the foot shows or hides it, in every window at once,
// and the choice is kept in this browser. Shown until it is hidden.
import { useSyncExternalStore } from 'react';

const KEY = 'plimail.compose.formatBar';
const listeners = new Set<() => void>();
/** For a browser without storage: the choice holds while the page lives. */
let fallback = true;

function read(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'hidden';
  } catch {
    return fallback;
  }
}

export function setFormatBar(shown: boolean): void {
  fallback = shown;
  try {
    localStorage.setItem(KEY, shown ? 'shown' : 'hidden');
  } catch {
    // kept in `fallback` until the next reload
  }
  for (const l of listeners) l();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useFormatBar(): boolean {
  return useSyncExternalStore(subscribe, read, () => true);
}
