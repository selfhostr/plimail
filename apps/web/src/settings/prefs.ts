// Reading and writing the user's preferences. The server keeps `theme`, `language`, `threadedView` and
// `blockRemoteImages` (contract: `auth.getPreferences` / `auth.patchPreferences`). The other Général
// settings have no key in the contract's read schema yet: they live in this browser until they do.
import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { api } from '../app/api.ts';

export type Theme = 'dark' | 'light' | 'system';
export type Language = 'fr' | 'en' | 'de';
export type ImagesMode = 'ask' | 'always' | 'never';
export type MarkRead = 'open' | 'delay' | 'manual';
export type UndoDelay = 0 | 5 | 10 | 30;
export type ReplyDefault = 'reply' | 'replyAll';

const PREFS_KEY = ['auth.getPreferences'] as const;

type ServerPrefs = {
  theme?: string;
  language?: string;
  threadedView?: boolean;
  blockRemoteImages?: boolean;
};

export function usePreferencesQuery() {
  return useQuery({
    queryKey: PREFS_KEY,
    queryFn: ({ signal }) => api.call(route('auth.getPreferences'), {}, { signal }),
  });
}

/** Writes one server-side preference: the cache changes at once and goes back if the server refuses. */
export function usePatchPreferences() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: ServerPrefs) => api.call(route('auth.patchPreferences'), { body: patch }),
    onMutate: async (patch) => {
      await queryClient.cancelQueries({ queryKey: PREFS_KEY });
      const previous = queryClient.getQueryData(PREFS_KEY);
      queryClient.setQueryData(PREFS_KEY, (old: object | undefined) => ({ ...old, ...patch }));
      return { previous };
    },
    onError: (_err, _patch, ctx) => queryClient.setQueryData(PREFS_KEY, ctx?.previous),
    onSettled: () => queryClient.invalidateQueries({ queryKey: PREFS_KEY }),
  });
}

// --- Settings the contract has no key for: kept in this browser. ---

export type LocalPrefs = {
  markRead: MarkRead;
  imagesNever: boolean;
  undoDelay: UndoDelay;
  replyDefault: ReplyDefault;
  shortcuts: boolean;
};

const LOCAL_KEY = 'plimail.settings.local';
const localDefaults: LocalPrefs = {
  markRead: 'open',
  imagesNever: false,
  undoDelay: 10,
  replyDefault: 'reply',
  shortcuts: true,
};

function read(): LocalPrefs {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    return { ...localDefaults, ...(raw ? (JSON.parse(raw) as Partial<LocalPrefs>) : {}) };
  } catch {
    return localDefaults;
  }
}

let snapshot: LocalPrefs = read();
const listeners = new Set<() => void>();

function publish(next: LocalPrefs) {
  snapshot = next;
  for (const l of listeners) l();
}

export function setLocalPref<K extends keyof LocalPrefs>(key: K, value: LocalPrefs[K]) {
  const next = { ...snapshot, [key]: value };
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(next));
  } catch {
    // Private mode or a full quota: the value holds for this page load.
  }
  publish(next);
}

/** Forgets what was stored (tests). */
export function resetLocalPrefs() {
  try {
    localStorage.removeItem(LOCAL_KEY);
  } catch {
    // nothing to forget
  }
  publish(localDefaults);
}

export function useLocalPrefs(): LocalPrefs {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => snapshot,
  );
}

const themes: readonly string[] = ['dark', 'light', 'system'];
const languages: readonly string[] = ['fr', 'en', 'de'];

export type General = {
  theme: Theme;
  language: Language;
  threads: boolean;
  images: ImagesMode;
};

/** The server-side settings with their defaults, and how to write each. */
export function useGeneral() {
  const query = usePreferencesQuery();
  const patch = usePatchPreferences();
  const local = useLocalPrefs();
  const p = query.data;
  const general: General = {
    theme: themes.includes(p?.theme ?? '') ? (p?.theme as Theme) : 'dark',
    language: languages.includes(p?.language ?? '') ? (p?.language as Language) : 'fr',
    threads: p?.threadedView ?? true,
    images: p?.blockRemoteImages === false ? 'always' : local.imagesNever ? 'never' : 'ask',
  };
  return {
    query,
    patch,
    local,
    general,
    setImages(mode: ImagesMode) {
      setLocalPref('imagesNever', mode === 'never');
      patch.mutate({ blockRemoteImages: mode !== 'always' });
    },
  };
}

/** Marks the page with the chosen theme. Only the dark tokens exist for now, so nothing else changes. */
export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
}
