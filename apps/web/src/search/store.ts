// Saved searches ("dossiers intelligents") and recent searches. The contract's preferences have no key for
// them and the server drops unknown keys (specs/api/auth.md#authpatchpreferences), so they live in this
// browser until a `savedSearches` key exists (asked on issue #49). Same pattern as `LocalPrefs`.
import { useSyncExternalStore } from 'react';

export type SavedSearch = {
  id: string;
  name: string;
  /** The query text, operators included. */
  q: string;
};

type State = { saved: SavedSearch[]; recent: string[] };

const KEY = 'plimail.search';
const MAX_RECENT = 8;
const empty: State = { saved: [], recent: [] };

function read(): State {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<State> | null;
    const saved = (raw?.saved ?? []).filter(
      (s): s is SavedSearch =>
        typeof s?.id === 'string' && typeof s.name === 'string' && typeof s.q === 'string',
    );
    const recent = (raw?.recent ?? []).filter((r): r is string => typeof r === 'string');
    return { saved, recent };
  } catch {
    return empty;
  }
}

let snapshot: State = read();
const listeners = new Set<() => void>();

function write(next: State) {
  snapshot = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Private mode or a full quota: the change holds for this page load.
  }
  for (const l of listeners) l();
}

function useState_(): State {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => snapshot,
  );
}

export const useSavedSearches = () => useState_().saved;
export const useRecentSearches = () => useState_().recent;

export function saveSearch(name: string, q: string): SavedSearch {
  const entry = { id: crypto.randomUUID(), name: name.trim(), q: q.trim() };
  write({ ...snapshot, saved: [...snapshot.saved, entry] });
  return entry;
}

export function renameSearch(id: string, name: string) {
  const next = name.trim();
  if (!next) return;
  write({ ...snapshot, saved: snapshot.saved.map((s) => (s.id === id ? { ...s, name: next } : s)) });
}

export function deleteSearch(id: string) {
  write({ ...snapshot, saved: snapshot.saved.filter((s) => s.id !== id) });
}

/** Most recent first, no duplicate, at most eight. */
export function rememberSearch(q: string) {
  const text = q.trim();
  if (!text) return;
  write({ ...snapshot, recent: [text, ...snapshot.recent.filter((r) => r !== text)].slice(0, MAX_RECENT) });
}

export function forgetRecent() {
  write({ ...snapshot, recent: [] });
}

/** Forgets everything (tests). */
export function resetSearchStore() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing to forget
  }
  write(empty);
}
