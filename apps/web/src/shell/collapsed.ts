import { useCallback, useSyncExternalStore } from 'react';

const KEY = 'plimail.folders.collapsed';

const listeners = new Set<() => void>();
// The last stored text and the set it gave: every render reads the same set until something changes it.
let lastRaw: string | null = null;
let lastSet: ReadonlySet<string> = new Set();
// Set once the browser refused to store a fold: from then on this visit's set is the one that counts.
let memoryOnly = false;

function read(): ReadonlySet<string> {
  if (memoryOnly) return lastSet;
  let text = lastRaw;
  try {
    text = localStorage.getItem(KEY);
  } catch {
    // No storage: what this visit folded is all there is.
  }
  if (text === lastRaw) return lastSet;
  lastRaw = text;
  try {
    const parsed: unknown = JSON.parse(text ?? '[]');
    lastSet = new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    lastSet = new Set();
  }
  return lastSet;
}

function write(next: ReadonlySet<string>) {
  lastRaw = JSON.stringify([...next]);
  lastSet = next;
  try {
    localStorage.setItem(KEY, lastRaw);
  } catch {
    // Private mode or a full quota: the fold still works for this visit.
    memoryOnly = true;
  }
  for (const l of listeners) l();
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

/**
 * Folders the user folded, as `accountId:path`, remembered in this browser. Every account's tree shares the
 * one stored set, so a fold in one account never undoes a fold made in another.
 */
export function useCollapsedFolders() {
  const collapsed = useSyncExternalStore(subscribe, read, read);
  const toggle = useCallback((key: string) => {
    const next = new Set(read());
    if (!next.delete(key)) next.add(key);
    write(next);
  }, []);
  /** Opens `keys` (the parents of the folder in the address), and leaves the other folds as they are. */
  const expand = useCallback((keys: readonly string[]) => {
    const now = read();
    if (!keys.some((k) => now.has(k))) return;
    write(new Set([...now].filter((k) => !keys.includes(k))));
  }, []);
  return { collapsed, toggle, expand };
}
