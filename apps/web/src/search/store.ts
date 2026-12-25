// Saved searches ("dossiers intelligents") live in the user's preferences (`savedSearches`, written whole by
// `auth.patchPreferences`), so they follow the account to every device. Recent searches stay in this browser.

import { useQueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { adoptOld, SEARCHES } from '../app/storedKeys.ts';
import { uuid } from '../app/uuid.ts';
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
  const current = () => qc.getQueryData<{ savedSearches?: SavedSearch[] }>(PREFS_KEY)?.savedSearches ?? [];
  const write = (next: SavedSearch[]) => patch.mutate({ savedSearches: next });
  return {
    save(name: string, q: string): boolean {
      const entry = { id: uuid(), name: name.trim(), q: q.trim() };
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

/** One list per user: the next one of this browser is not shown what the one before looked for. */
const keyOf = (user: string) => SEARCHES + user;
const MAX_RECENT = 8;
const NONE: string[] = [];

function read(user: string): string[] {
  // The search box is drawn before `forgetOthers` has run.
  adoptOld(user);
  try {
    const raw = JSON.parse(localStorage.getItem(keyOf(user)) ?? '[]') as unknown;
    return Array.isArray(raw) ? raw.filter((r): r is string => typeof r === 'string') : [];
  } catch {
    return [];
  }
}

/** The list as this page has it, for the last user asked about. */
let recent: { user: string; list: string[] } | null = null;
const listeners = new Set<() => void>();

function recentOf(user: string | undefined): string[] {
  if (!user) return NONE;
  if (recent?.user !== user) recent = { user, list: read(user) };
  return recent.list;
}

function write(user: string, next: string[]) {
  recent = { user, list: next };
  try {
    localStorage.setItem(keyOf(user), JSON.stringify(next));
  } catch {
    // Private mode or a full quota: the change holds for this page load.
  }
  for (const l of listeners) l();
}

export function useRecentSearches(user: string | undefined): string[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => recentOf(user),
  );
}

/** Most recent first, no duplicate, at most eight. */
export function rememberSearch(user: string | undefined, q: string) {
  const text = q.trim();
  if (!text || !user) return;
  write(user, [text, ...recentOf(user).filter((r) => r !== text)].slice(0, MAX_RECENT));
}

export function forgetRecent(user: string | undefined) {
  if (user) write(user, []);
}

/** For tests: what a page load does to this module. */
export function resetSearchStore() {
  recent = null;
  for (const l of listeners) l();
}
