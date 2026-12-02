// Saved searches ("dossiers intelligents") live in the user's preferences (`savedSearches`, written whole by
// `auth.patchPreferences`), so they follow the account to every device. Recent searches stay in this browser.
import { useQueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { PREFS_KEY, usePatchPreferences, usePreferencesQuery } from '../settings/prefs.ts';

export type SavedSearch = {
  id: string;
  name: string;
  /** The query text, operators included. */
  q: string;
};

/** At most this many, the server's limit. */
export const MAX_SAVED = 100;

export function useSavedSearches(): SavedSearch[] {
  return usePreferencesQuery().data?.savedSearches ?? [];
}

/** The three writes. Each reads the list as the cache has it now, so two quick ones do not undo each other. */
export function useSavedSearchActions() {
  const qc = useQueryClient();
  const patch = usePatchPreferences();
  const current = () =>
    qc.getQueryData<{ savedSearches?: SavedSearch[] }>(PREFS_KEY)?.savedSearches ?? [];
  const write = (next: SavedSearch[]) => patch.mutate({ savedSearches: next });
  return {
    save(name: string, q: string): boolean {
      const entry = { id: crypto.randomUUID(), name: name.trim(), q: q.trim() };
      if (!entry.name || !entry.q || current().length >= MAX_SAVED) return false;
      write([...current(), entry]);
      return true;
    },
    rename(id: string, name: string) {
      const next = name.trim();
      if (next) write(current().map((s) => (s.id === id ? { ...s, name: next } : s)));
    },
    remove(id: string) {
      write(current().filter((s) => s.id !== id));
    },
    error: patch.isError,
  };
}

// --- Recent searches, in this browser ---

const KEY = 'plimail.search.recent';
const MAX_RECENT = 8;

function read(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(raw) ? raw.filter((r): r is string => typeof r === 'string') : [];
  } catch {
    return [];
  }
}

let recent: string[] = read();
const listeners = new Set<() => void>();

function write(next: string[]) {
  recent = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Private mode or a full quota: the change holds for this page load.
  }
  for (const l of listeners) l();
}

export function useRecentSearches(): string[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => recent,
  );
}

/** Most recent first, no duplicate, at most eight. */
export function rememberSearch(q: string) {
  const text = q.trim();
  if (!text) return;
  write([text, ...recent.filter((r) => r !== text)].slice(0, MAX_RECENT));
}

export function forgetRecent() {
  write([]);
}

/** Forgets everything (tests). */
export function resetSearchStore() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing to forget
  }
  write([]);
}
