// Reading and writing the user's preferences: every Général setting is a key of the contract's `Preferences`
// (`auth.getPreferences` / `auth.patchPreferences`), kept by the server. Nothing lives in this browser.
import { route } from '@plimail/client';
import type { Preferences } from '@plimail/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { z } from 'zod';
import { api } from '../app/api.ts';
import {
  currentLanguage,
  rememberLanguage,
  setLanguage,
  setTimeFormat,
  type TimeFormat,
} from '../i18n/core.ts';
import { type Language, toLanguage } from '../i18n/languages.ts';
import { setUndoNotices } from '../screens/mail/undo.ts';
import { setCustomKeys } from '../shortcuts/custom.ts';
import { setShortcutsEnabled, setTasksEnabled } from '../shortcuts/enabled.ts';
import { type Theme, toTheme } from '../theme.ts';
import { type Density, densityOf, layoutValue, type TextSize, textSizeOf } from './appearance.ts';

export type { Language, Theme };
/**
 * The remote images setting as Réglages shows it: `unknown` blocks the senders the user does not know
 * (`remoteImages: ask`, `remoteImagesKnown: true`, the default), `block` blocks every sender (`ask`,
 * `remoteImagesKnown: false`), `always` loads them, `never` refuses them even when asked.
 */
export type ImagesMode = 'unknown' | 'block' | 'always' | 'never';
/** The contract's `markReadBehavior`: on opening, after `markReadDelay` seconds, or never by itself. */
export type MarkRead = 'immediate' | 'delay' | 'manual';
export type ReceiptMode = 'ask' | 'always' | 'never';
export type UndoDelay = 0 | 5 | 10 | 30;
export type ReplyDefault = 'reply' | 'replyAll';
export type AfterRemove = 'next' | 'previous' | 'list';

export type Prefs = z.infer<typeof Preferences>;

export const PREFS_KEY = ['auth.getPreferences'] as const;

/** The seconds « Après 2 secondes » writes into `markReadDelay`. */
export const MARK_READ_DELAY_SECONDS = 2;

export function usePreferencesQuery() {
  const query = useQuery({
    queryKey: PREFS_KEY,
    queryFn: ({ signal }) => api.call(route('auth.getPreferences'), {}, { signal }),
    // Every write of a preference refetches it: the same key is read from three places, with one stale time.
    staleTime: 5 * 60_000,
  });
  // Key presses read the setting synchronously (shortcuts/enabled.ts), so the query feeds it.
  const shortcuts = query.data?.shortcutsEnabled;
  useEffect(() => {
    if (shortcuts !== undefined) setShortcutsEnabled(shortcuts);
  }, [shortcuts]);
  const custom = query.data?.shortcuts;
  useEffect(() => setCustomKeys(custom), [custom]);
  const tasks = query.data?.tasksEnabled === true;
  useEffect(() => setTasksEnabled(tasks), [tasks]);
  // The language chosen on another device or browser follows the account; none chosen keeps the browser's.
  const language = toLanguage(query.data?.language);
  useEffect(() => {
    if (language && language !== currentLanguage()) {
      rememberLanguage(language);
      void setLanguage(language);
    }
  }, [language]);
  // The clock is read synchronously by every formatter, so the query feeds it like the language.
  const clock = query.data?.timeFormat;
  useEffect(() => setTimeFormat(clock ?? 'auto'), [clock]);
  const undoNotices = query.data?.undoNotices;
  useEffect(() => {
    if (undoNotices !== undefined) setUndoNotices(undoNotices);
  }, [undoNotices]);
  return query;
}

/** Whether the Tâches screen is on; off by default. */
export function useTasksEnabled(): boolean {
  return usePreferencesQuery().data?.tasksEnabled === true;
}

/** The `theme` value the server keeps for each theme: it stores `system`, `selfhostr` and `selfhostr-light` only. */
const storedTheme: Record<Theme, string> = { dark: 'selfhostr', light: 'selfhostr-light', system: 'system' };

/** Writes preferences: the cache changes at once and goes back if the server refuses. */
export function usePatchPreferences() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: Prefs) => api.call(route('auth.patchPreferences'), { body: patch }),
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

const undoDelays: readonly number[] = [0, 5, 10, 30];

export type General = {
  theme: Theme;
  language: Language;
  /** « Garder les conversations ensemble » (`keepConversationsTogether`), on unless the preference is false. */
  together: boolean;
  accountColors: boolean;
  /** The account dots of the left column (`sidebarAccountColors`). */
  sidebarColors: boolean;
  /** The « Toutes les boîtes » entry of the left column (`showAllInboxes`). */
  allInboxes: boolean;
  senderAddress: boolean;
  images: ImagesMode;
  markRead: MarkRead;
  /** Seconds before an opened message is marked read, when `markRead` is `delay`. */
  markReadDelay: number;
  undoDelay: UndoDelay;
  replyDefault: ReplyDefault;
  shortcuts: boolean;
  undoNotices: boolean;
  afterRemove: AfterRemove;
  receipts: ReceiptMode;
  textSize: TextSize;
  density: Density;
  timeFormat: TimeFormat;
};

/** The effective value of `remoteImages` (or the old `blockRemoteImages` when only that is stored) and `remoteImagesKnown`. */
function imagesOf(p: Prefs | undefined): ImagesMode {
  const mode = p?.remoteImages ?? (p?.blockRemoteImages === false ? 'always' : 'ask');
  if (mode !== 'ask') return mode;
  return p?.remoteImagesKnown === false ? 'block' : 'unknown';
}

/** The preference keys of each choice of `ImagesMode`. */
export function imagesPatch(mode: ImagesMode): Prefs {
  if (mode === 'unknown') return { remoteImages: 'ask', remoteImagesKnown: true };
  if (mode === 'block') return { remoteImages: 'ask', remoteImagesKnown: false };
  return { remoteImages: mode };
}

/** `markReadDelay` is stored as a string of 1 to 10 seconds; the API's default is 1. */
export function markReadDelayOf(p: Prefs | undefined): number {
  const n = Number(p?.markReadDelay ?? 1);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

/** The user's settings with their defaults, and how to write each. */
export function useGeneral() {
  const query = usePreferencesQuery();
  const patch = usePatchPreferences();
  const p = query.data;
  const general: General = {
    theme: toTheme(p?.theme),
    language: toLanguage(p?.language) ?? currentLanguage(),
    together: p?.keepConversationsTogether ?? true,
    accountColors: p?.showAccountColors ?? true,
    sidebarColors: p?.sidebarAccountColors ?? true,
    allInboxes: p?.showAllInboxes ?? true,
    senderAddress: p?.showSenderAddress ?? true,
    images: imagesOf(p),
    markRead: p?.markReadBehavior ?? 'immediate',
    markReadDelay: markReadDelayOf(p),
    undoDelay: undoDelays.includes(p?.undoSendDelay ?? 10) ? (p?.undoSendDelay ?? 10) : 10,
    replyDefault: p?.replyDefault ?? 'reply',
    shortcuts: p?.shortcutsEnabled ?? true,
    undoNotices: p?.undoNotices ?? true,
    afterRemove: p?.afterRemove ?? 'list',
    receipts: p?.readReceiptReply ?? 'ask',
    textSize: textSizeOf(p?.fontSize),
    density: densityOf(p?.layout),
    timeFormat: p?.timeFormat ?? 'auto',
  };
  return {
    query,
    patch,
    general,
    /** Switches now, remembers it in this browser for the screens before sign-in, and keeps it on the account. */
    setLanguage: (language: Language) => {
      rememberLanguage(language);
      void setLanguage(language);
      patch.mutate({ language });
    },
    setTextSize: (size: TextSize) => patch.mutate({ fontSize: size }),
    setTimeFormat: (timeFormat: TimeFormat) => patch.mutate({ timeFormat }),
    setDensity: (d: Density) => patch.mutate({ layout: layoutValue[d] }),
    setTheme: (theme: Theme) => patch.mutate({ theme: storedTheme[theme] }),
    setMarkRead: (mode: MarkRead) =>
      patch.mutate(
        mode === 'delay'
          ? { markReadBehavior: mode, markReadDelay: String(MARK_READ_DELAY_SECONDS) }
          : { markReadBehavior: mode },
      ),
  };
}
