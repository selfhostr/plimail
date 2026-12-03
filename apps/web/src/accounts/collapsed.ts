// Which accounts the user opened or folded in the left column. Only explicit choices are kept: an account
// never touched follows the default (the first, and the one whose folder is shown). Per browser.
import { useSyncExternalStore } from 'react';

const KEY = 'plimail.nav.accounts';
type State = Record<string, boolean>;

let cache: State | null = null;
const listeners = new Set<() => void>();

function read(): State {
  if (cache) return cache;
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    cache = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as State) : {};
  } catch {
    cache = {};
  }
  return cache;
}

export function setAccountOpen(id: string, open: boolean) {
  cache = { ...read(), [id]: open };
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    // Private mode or a full disk: the choice lasts until the page closes.
  }
  for (const l of listeners) l();
}

/** Test seam: forget what was read. */
export function resetAccountOpen() {
  cache = null;
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing stored, nothing to forget.
  }
  for (const l of listeners) l();
}

export function useAccountOpen(): State {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    read,
    () => ({}),
  );
}
