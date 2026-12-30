// PATCH /api/auth/preferences: which keys are kept, refused or normalized
// (specs/api/auth.md#authpatchpreferences). Pure: returns the object to merge into
// `users.preferences`, or the 400 message.

import {
  DEFAULT_EVENT_REMINDER_MINUTES,
  EVENT_REMINDER_MINUTES,
  NotificationPlaces,
  Preferences,
} from '@plimail/contract';
import type { z } from 'zod';
import { sanitizeSignatureHtml } from '../signatureHtml.ts';

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

export type PreferencesPatchResult = { error: string } | { set: Record<string, Json> };

/** Refused when present and not boolean, checked in this order, before readReceiptReply. */
const STRICT_BOOLEANS_BEFORE_RECEIPT = [
  'autoOpenReplyDrafts',
  'undoSend',
  'showSentToast',
  'pgpAutoEncrypt',
  'pgpAutoKeys',
  'readReceiptRequestAlways',
] as const;
const STRICT_BOOLEANS = [...STRICT_BOOLEANS_BEFORE_RECEIPT, 'darkEmailBodies'] as const;

/** Stored as text as given. */
const TEXT_KEYS = [
  'font',
  'layout',
  'notificationSound',
  'notificationVolume',
  'pageSize',
  'scrollMode',
  'syncInterval',
  'language',
  'defaultCalendarId',
  'upcomingCalendarId',
];

/** Booleans the old backend cast with `::boolean`. */
const BOOLEAN_KEYS = [
  'blockRemoteImages',
  'threadedView',
  'groupByConversation',
  'plaintextEmail',
  'hoverQuickActions',
  'showAppBadge',
  'showFaviconBadge',
  'categorizationEnabled',
  'showMobileAvatars',
  'gravatarAvatars',
  'tasksEnabled',
  'upcomingEnabled',
  'soundsEnabled',
  'showMessagePreviews',
  'showAccountColors',
  'sidebarAccountColors',
  'showAllInboxes',
  'showSenderAddress',
  'keepConversationsTogether',
  'promotionsOffered',
  ...STRICT_BOOLEANS,
];

/** Stored as JSON as given. */
const JSON_KEYS = [
  'imageWhitelist',
  'shortcuts',
  'hiddenFolders',
  'swipeActions',
  'expandedAccounts',
  'collapsedFolders',
  'favoriteFolders',
  'recentFolders',
  'folderOrder',
  'chatOrder',
];

export const THEMES = ['system', 'selfhostr', 'selfhostr-light'];
export const HOVER_ACTIONS = ['markRead', 'star', 'archive', 'snooze', 'delete', 'move'];
const RECEIPT_REPLY_MODES = ['ask', 'always', 'never'];
export const WEEK_STARTS = ['monday', 'sunday', 'saturday'] as const;

export const DEFAULT_WORKING_HOURS = { start: 8, end: 18 } as const;

/** `{ start, end }` in whole hours, 0 <= start < end <= 24; undefined when it is anything else. */
export function sanitizeWorkingHours(value: unknown): Json | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { start, end } = value as Record<string, unknown>;
  if (!Number.isInteger(start) || !Number.isInteger(end)) return undefined;
  const [s, e] = [start as number, end as number];
  return s >= 0 && e <= 24 && s < e ? { start: s, end: e } : undefined;
}

/** The stored `eventReminderMinutes` (0: off), or the default when it is absent or not one of the choices. */
export function eventReminderMinutesOf(value: unknown): number {
  return (EVENT_REMINDER_MINUTES as readonly unknown[]).includes(value)
    ? (value as number)
    : DEFAULT_EVENT_REMINDER_MINUTES;
}

/** An IANA time zone name the runtime knows (`Europe/Zurich`, `UTC`); false for offsets and junk. */
export function isTimeZoneName(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
export const REMOTE_IMAGE_MODES = ['ask', 'always', 'never'] as const;
export const UNDO_SEND_DELAYS = [0, 5, 10, 30] as const;
/** The delays of the automatic lock, in minutes, that Réglages offer on the web and in the apps (0: never). */
const AUTO_LOCK_MINUTES = [0, 1, 5, 15, 20, 30, 60];
/** The old frontend's fixed undo window when `undoSend` is on (its default). */
const LEGACY_UNDO_SECONDS = 10;

const FONT_FAMILY_RE = /^[A-Za-z0-9 ,'"-]{1,200}$/;
const FONT_SIZE_RE = /^([0-9]{1,2})px$/;
const UUID = '[0-9a-fA-F-]{36}';
const LIST_SORT_KEY = new RegExp(`^(all|${UUID}):.{1,500}$`, 's');

const oneOf = (value: unknown, allowed: readonly string[]) =>
  typeof value === 'string' && allowed.includes(value) ? value : undefined;

/** `''` (default), or a CSS font stack with double quotes turned into single ones; undefined = refused. */
export function normalizeFontFamily(value: unknown): string | undefined {
  if (value == null || value === '') return '';
  if (typeof value !== 'string') return undefined;
  const v = value.trim();
  if (v === '') return '';
  if (!FONT_FAMILY_RE.test(v) || !/[A-Za-z]/.test(v)) return undefined;
  return v.replace(/"/g, "'");
}

/** `''` or `8px`-`72px`; undefined = refused. */
export function normalizeFontSize(value: unknown): string | undefined {
  if (value == null || value === '') return '';
  if (typeof value !== 'string') return undefined;
  const m = FONT_SIZE_RE.exec(value.trim());
  if (!m) return undefined;
  const n = Number(m[1]);
  return n >= 8 && n <= 72 ? `${n}px` : undefined;
}

/** `''` (default) or `#rrggbb` in lower case; undefined = refused. */
export function normalizeFontColor(value: unknown): string | undefined {
  if (value == null || value === '') return '';
  if (typeof value !== 'string') return undefined;
  const v = value.trim();
  if (v === '') return '';
  return /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : undefined;
}

/** The map without default entries, or undefined when any entry is malformed. */
export function sanitizeListSort(value: unknown): Record<string, Json> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const entries = Object.entries(value);
  if (entries.length > 500) return undefined;
  const clean: Record<string, Json> = {};
  for (const [key, entry] of entries) {
    if (!LIST_SORT_KEY.test(key) || typeof entry !== 'object' || entry === null) return undefined;
    const { sort = 'date', dir = 'desc', starredFirst = false } = entry as Record<string, unknown>;
    if (!oneOf(sort, ['date', 'from', 'subject']) || !oneOf(dir, ['asc', 'desc'])) return undefined;
    if (typeof starredFirst !== 'boolean') return undefined;
    if (sort === 'date' && dir === 'desc' && !starredFirst) continue;
    clean[key] = { sort: sort as string, dir: dir as string, starredFirst };
  }
  return clean;
}

/** As Postgres `::text` would store a JSON value from node-postgres. */
function asText(v: unknown): string {
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

/** As Postgres `::boolean` reads it; undefined when it would not cast. */
function asBoolean(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v !== 'string') return undefined;
  const s = v.trim().toLowerCase();
  if (['t', 'true', 'y', 'yes', 'on', '1'].includes(s)) return true;
  if (['f', 'false', 'n', 'no', 'off', '0'].includes(s)) return false;
  return undefined;
}

function intIn(v: unknown, min: number, max: number): string | undefined {
  const n = Number.parseInt(String(v), 10);
  return n >= min && n <= max ? String(n) : undefined;
}

export const SAVED_SEARCHES_MAX = 100;
const SAVED_SEARCH_ID = new RegExp(`^${UUID}$`, 'i');

/** `[{ id, name, q }]` trimmed, or undefined when any entry is malformed (specs/api/auth.md). */
export function sanitizeSavedSearches(value: unknown): Json[] | undefined {
  if (!Array.isArray(value) || value.length > SAVED_SEARCHES_MAX) return undefined;
  const clean: Json[] = [];
  const ids = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return undefined;
    const { id, name, q } = entry as Record<string, unknown>;
    if (typeof id !== 'string' || !SAVED_SEARCH_ID.test(id) || ids.has(id.toLowerCase())) return undefined;
    if (typeof name !== 'string' || typeof q !== 'string') return undefined;
    const n = name.trim();
    const query = q.trim();
    if (n.length < 1 || n.length > 80 || query.length < 1 || query.length > 500) return undefined;
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
    if (/[\u0000-\u001f\u007f]/.test(n + query)) return undefined;
    ids.add(id.toLowerCase());
    clean.push({ id: id.toLowerCase(), name: n, q: query });
  }
  return clean;
}

export const REPLY_TEMPLATES_MAX = 50;
const REPLY_TEMPLATE_HTML_MAX = 20_000;

/**
 * `[{ id, name, html }]`: the reusable texts of the composer. The html goes through the signature sanitizer
 * (the same markup the composer inserts); undefined when any entry is malformed.
 */
export function sanitizeReplyTemplates(value: unknown): Json[] | undefined {
  if (!Array.isArray(value) || value.length > REPLY_TEMPLATES_MAX) return undefined;
  const clean: Json[] = [];
  const ids = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return undefined;
    const { id, name, html } = entry as Record<string, unknown>;
    if (typeof id !== 'string' || !SAVED_SEARCH_ID.test(id) || ids.has(id.toLowerCase())) return undefined;
    if (typeof name !== 'string' || typeof html !== 'string') return undefined;
    const n = name.trim();
    if (n.length < 1 || n.length > 80 || html.length > REPLY_TEMPLATE_HTML_MAX) return undefined;
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
    if (/[\u0000-\u001f\u007f]/.test(n)) return undefined;
    ids.add(id.toLowerCase());
    clean.push({ id: id.toLowerCase(), name: n, html: sanitizeSignatureHtml(html) });
  }
  return clean;
}

export const NOTIFY_VIPS_MAX = 500;
export const MUTED_THREADS_MAX = 1000;
/** A thread key is a Message-ID or a row id; longer is not one. */
const THREAD_ID_MAX = 998;
const SUBJECT_MAX = 200;
const VIP_ADDRESS = /^[^\s@<>()",;]+@[^\s@<>()",;]+$/;
const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
const CONTROL = /[\u0000-\u001f\u007f]/;

/** `notifyVips`: addresses trimmed, without angle brackets, in lower case, repeats dropped; undefined = refused. */
export function sanitizeNotifyVips(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > NOTIFY_VIPS_MAX) return undefined;
  const out = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string') return undefined;
    const a = entry.trim().replace(/^<|>$/g, '').toLowerCase();
    if (a.length > 320 || !VIP_ADDRESS.test(a)) return undefined;
    out.add(a);
  }
  return [...out];
}

/** `mutedThreads`: `{ id, subject }` only, subject cut to 200 characters, the last entry of an id wins; undefined = refused. */
export function sanitizeMutedThreads(value: unknown): Json[] | undefined {
  if (!Array.isArray(value) || value.length > MUTED_THREADS_MAX) return undefined;
  const out = new Map<string, Json>();
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return undefined;
    const { id, subject } = entry as Record<string, unknown>;
    if (typeof id !== 'string' || id === '' || id.length > THREAD_ID_MAX || CONTROL.test(id))
      return undefined;
    if (typeof subject !== 'string') return undefined;
    out.delete(id);
    out.set(id, { id, subject: Array.from(subject).slice(0, SUBJECT_MAX).join('') });
  }
  return [...out.values()];
}

/** `quietHours`: the five keys only; undefined = refused. */
export function sanitizeQuietHours(value: unknown): Json | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const { enabled, start, end, days, timezone } = value as Record<string, unknown>;
  if (typeof enabled !== 'boolean') return undefined;
  if (typeof start !== 'string' || !HH_MM.test(start) || typeof end !== 'string' || !HH_MM.test(end)) {
    return undefined;
  }
  if (!Array.isArray(days) || days.length > 7) return undefined;
  if (!days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) || new Set(days).size !== days.length) {
    return undefined;
  }
  if (!isTimeZoneName(timezone)) return undefined;
  return { enabled, start, end, days: days as number[], timezone };
}

export function normalizePreferencesPatch(body: Record<string, unknown>): PreferencesPatchResult {
  const has = (k: string) => body[k] !== undefined;
  // The first refusal wins, in the order of the old backend, so a body with several bad keys gets the
  // same message: the six booleans, readReceiptReply, the two compose fonts, darkEmailBodies, defaultSender,
  // senderFavicons, listSort. The new keys come last.
  for (const k of STRICT_BOOLEANS_BEFORE_RECEIPT) {
    if (has(k) && typeof body[k] !== 'boolean') return { error: `${k} must be a boolean` };
  }
  if (has('readReceiptReply') && !oneOf(body.readReceiptReply, RECEIPT_REPLY_MODES)) {
    return { error: 'readReceiptReply must be ask, always or never' };
  }
  const fontFamily = has('composeFontFamily') ? normalizeFontFamily(body.composeFontFamily) : null;
  if (fontFamily === undefined) return { error: 'composeFontFamily must be "" or a CSS font stack' };
  const fontSize = has('composeFontSize') ? normalizeFontSize(body.composeFontSize) : null;
  if (fontSize === undefined) return { error: 'composeFontSize must be "" or a size from "8px" to "72px"' };
  const fontColor = has('composeFontColor') ? normalizeFontColor(body.composeFontColor) : null;
  if (fontColor === undefined) return { error: 'composeFontColor must be "" or a colour such as "#1a73e8"' };
  if (has('darkEmailBodies') && typeof body.darkEmailBodies !== 'boolean') {
    return { error: 'darkEmailBodies must be a boolean' };
  }
  let defaultSender: string | null = null;
  if (body.defaultSender != null) {
    const v = typeof body.defaultSender === 'string' ? body.defaultSender.trim() : null;
    const ok =
      v !== null &&
      (v === '' || new RegExp(`^account:${UUID}$`).test(v) || new RegExp(`^alias:${UUID}:${UUID}$`).test(v));
    if (!ok) return { error: 'defaultSender must be "", "account:<id>" or "alias:<id>:<accountId>"' };
    defaultSender = v;
  }
  if (Object.hasOwn(body, 'senderFavicons') && typeof body.senderFavicons !== 'boolean') {
    return { error: 'senderFavicons must be a boolean' };
  }
  let listSort: Record<string, Json> | null = null;
  if (body.listSort != null) {
    const clean = sanitizeListSort(body.listSort);
    if (!clean)
      return { error: 'listSort must map "<accountId|all>:<folder>" to { sort, dir, starredFirst }' };
    listSort = clean;
  }
  if (body.remoteImages != null && !oneOf(body.remoteImages, REMOTE_IMAGE_MODES)) {
    return { error: 'remoteImages must be ask, always or never' };
  }
  if (body.undoSendDelay != null && !(UNDO_SEND_DELAYS as readonly unknown[]).includes(body.undoSendDelay)) {
    return { error: 'undoSendDelay must be 0, 5, 10 or 30' };
  }
  if (body.shortcutsEnabled != null && typeof body.shortcutsEnabled !== 'boolean') {
    return { error: 'shortcutsEnabled must be a boolean' };
  }
  if (body.remoteImagesKnown != null && typeof body.remoteImagesKnown !== 'boolean') {
    return { error: 'remoteImagesKnown must be a boolean' };
  }
  if (body.undoNotices != null && typeof body.undoNotices !== 'boolean') {
    return { error: 'undoNotices must be a boolean' };
  }
  if (body.readingTheme != null && !oneOf(body.readingTheme, ['light', 'dark'])) {
    return { error: 'readingTheme must be light or dark' };
  }
  if (body.calendarTimezone != null && !isTimeZoneName(body.calendarTimezone)) {
    return { error: 'calendarTimezone must be an IANA time zone name' };
  }
  if (body.weekStart != null && !oneOf(body.weekStart, WEEK_STARTS)) {
    return { error: 'weekStart must be monday, sunday or saturday' };
  }
  if (body.chatNotifications != null && !NotificationPlaces.safeParse(body.chatNotifications).success) {
    return { error: 'chatNotifications must be all, computer, phone or none' };
  }
  // null turns it off as 0 does: an absent key would read as the default again.
  let eventReminderMinutes: number | null = null;
  if (Object.hasOwn(body, 'eventReminderMinutes')) {
    const v = body.eventReminderMinutes === null ? 0 : body.eventReminderMinutes;
    if (!(EVENT_REMINDER_MINUTES as readonly unknown[]).includes(v)) {
      return { error: `eventReminderMinutes must be one of ${EVENT_REMINDER_MINUTES.join(', ')}` };
    }
    eventReminderMinutes = v as number;
  }
  let workingHours: Json | null = null;
  if (body.workingHours != null) {
    const clean = sanitizeWorkingHours(body.workingHours);
    if (clean === undefined) {
      return { error: 'workingHours must be { start, end } in whole hours, 0 <= start < end <= 24' };
    }
    workingHours = clean;
  }
  let savedSearches: Json[] | null = null;
  if (body.savedSearches != null) {
    const clean = sanitizeSavedSearches(body.savedSearches);
    if (!clean) return { error: 'savedSearches must be an array of { id, name, q }' };
    savedSearches = clean;
  }
  let replyTemplates: Json[] | null = null;
  if (body.replyTemplates != null) {
    const clean = sanitizeReplyTemplates(body.replyTemplates);
    if (!clean) return { error: 'replyTemplates must be an array of { id, name, html }' };
    replyTemplates = clean;
  }
  let notifyVips: string[] | null = null;
  if (body.notifyVips != null) {
    const clean = sanitizeNotifyVips(body.notifyVips);
    if (!clean) return { error: 'notifyVips must be a list of addresses' };
    notifyVips = clean;
  }
  let mutedThreads: Json[] | null = null;
  if (body.mutedThreads != null) {
    const clean = sanitizeMutedThreads(body.mutedThreads);
    if (!clean) return { error: 'mutedThreads must be a list of { id, subject }' };
    mutedThreads = clean;
  }
  let quietHours: Json | null = null;
  if (body.quietHours != null) {
    const clean = sanitizeQuietHours(body.quietHours);
    if (clean === undefined) return { error: 'quietHours must be { enabled, start, end, days, timezone }' };
    quietHours = clean;
  }

  const set: Record<string, Json> = {};
  const put = (k: string, v: Json | undefined | null) => {
    if (v !== undefined && v !== null) set[k] = v;
  };
  for (const k of TEXT_KEYS) if (body[k] != null) put(k, asText(body[k]));
  for (const k of BOOLEAN_KEYS) if (body[k] != null) put(k, asBoolean(body[k]));
  for (const k of JSON_KEYS) if (body[k] != null) put(k, body[k] as Json);
  if (Object.hasOwn(body, 'senderFavicons')) put('senderFavicons', body.senderFavicons as boolean);

  if (body.calendarTimezone != null) put('calendarTimezone', body.calendarTimezone as string);
  if (body.weekStart != null) put('weekStart', body.weekStart as string);
  const chatFirst = oneOf(body.chatFirst, ['people', 'channels']);
  if (chatFirst) put('chatFirst', chatFirst);
  if (body.chatNotifications != null) put('chatNotifications', body.chatNotifications as string);
  put('workingHours', workingHours);
  put('eventReminderMinutes', eventReminderMinutes);
  put('savedSearches', savedSearches);
  put('replyTemplates', replyTemplates);
  put('notifyVips', notifyVips);
  put('mutedThreads', mutedThreads);
  put('quietHours', quietHours);
  if (body.theme != null) put('theme', oneOf(body.theme, THEMES) ?? 'system');
  if (body.fontSize != null) put('fontSize', asText(body.fontSize));
  put('replyDefault', oneOf(body.replyDefault, ['reply', 'replyAll']));
  put('markReadBehavior', oneOf(body.markReadBehavior, ['immediate', 'delay', 'manual']));
  put('afterRemove', oneOf(body.afterRemove, ['next', 'previous', 'list']));
  put('conversationMode', oneOf(body.conversationMode, ['off', 'list', 'pane']));
  put('timeFormat', oneOf(body.timeFormat, ['auto', '12', '24']));
  put('readReceiptReply', oneOf(body.readReceiptReply, RECEIPT_REPLY_MODES));
  put('sidebarWidth', intIn(body.sidebarWidth, 160, 400));
  put('markReadDelay', intIn(body.markReadDelay, 1, 10));
  if (body.autoLockMinutes != null && AUTO_LOCK_MINUTES.includes(Number(body.autoLockMinutes))) {
    put('autoLockMinutes', String(Number(body.autoLockMinutes)));
  }
  if (body.folderSyncInterval != null && [0, 900, 1800, 3600].includes(Number(body.folderSyncInterval))) {
    put('folderSyncInterval', String(Number(body.folderSyncInterval)));
  }
  if (Array.isArray(body.hoverActionSet)) {
    const chosen = body.hoverActionSet as unknown[];
    put(
      'hoverActionSet',
      HOVER_ACTIONS.filter((k) => chosen.includes(k)),
    );
  }
  if (Array.isArray(body.aiActions)) {
    put(
      'aiActions',
      (body.aiActions as unknown[])
        .slice(0, 30)
        .map((a) => {
          const o = (a ?? {}) as Record<string, unknown>;
          return {
            id: String(o.id ?? '').slice(0, 64),
            label: String(o.label ?? '').slice(0, 60),
            prompt: String(o.prompt ?? '').slice(0, 2000),
          };
        })
        .filter((a) => a.id && a.label && a.prompt),
    );
  }
  put('defaultSender', defaultSender);
  put('listSort', listSort);
  put('composeFontFamily', fontFamily);
  put('composeFontSize', fontSize);
  put('composeFontColor', fontColor);
  // New keys. Each one also writes the key the old backend reads, so a rollback keeps the user's
  // choice as closely as the old frontend can express it; the new key wins when both are sent.
  if (body.remoteImages != null) {
    set.remoteImages = body.remoteImages as string;
    set.blockRemoteImages = body.remoteImages !== 'always';
  }
  if (body.undoSendDelay != null) {
    set.undoSendDelay = body.undoSendDelay as number;
    set.undoSend = (body.undoSendDelay as number) > 0;
  }
  if (body.shortcutsEnabled != null) set.shortcutsEnabled = body.shortcutsEnabled as boolean;
  if (body.remoteImagesKnown != null) set.remoteImagesKnown = body.remoteImagesKnown as boolean;
  if (body.undoNotices != null) set.undoNotices = body.undoNotices as boolean;
  if (body.readingTheme != null) set.readingTheme = body.readingTheme as string;
  return { set };
}

/**
 * `GET /api/auth/preferences`: the stored object plus the effective value of the keys the new
 * frontend reads, filled with the old frontend's defaults (specs/api/auth.md#authgetpreferences).
 * The old backend writes only `blockRemoteImages` and `undoSend`: when the new key disagrees with
 * the old one, the old one was written later (the new code always writes both), so it decides.
 */
export function effectivePreferences(stored: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...stored };
  const block = stored.blockRemoteImages !== false;
  const mode = oneOf(stored.remoteImages, REMOTE_IMAGE_MODES);
  out.blockRemoteImages = block;
  out.remoteImages = mode !== undefined && (mode !== 'always') === block ? mode : block ? 'ask' : 'always';
  out.remoteImagesKnown = stored.remoteImagesKnown !== false;

  const undo = stored.undoSend !== false;
  const delay = (UNDO_SEND_DELAYS as readonly unknown[]).includes(stored.undoSendDelay)
    ? (stored.undoSendDelay as number)
    : undefined;
  out.undoSend = undo;
  out.undoSendDelay = delay !== undefined && delay > 0 === undo ? delay : undo ? LEGACY_UNDO_SECONDS : 0;

  // Grouping by conversation is opt-in: absent reads as off, for the web and the mobile apps alike. It is a key
  // of its own: the old `threadedView` (absent read as on) is ignored, so no stored value turns grouping on.
  out.groupByConversation = stored.groupByConversation === true;
  out.shortcutsEnabled = stored.shortcutsEnabled !== false;
  out.undoNotices = stored.undoNotices !== false;
  const readingTheme = oneOf(stored.readingTheme, ['light', 'dark']);
  if (readingTheme) out.readingTheme = readingTheme;
  out.workingHours = sanitizeWorkingHours(stored.workingHours) ?? { ...DEFAULT_WORKING_HOURS };
  out.eventReminderMinutes = eventReminderMinutesOf(stored.eventReminderMinutes);
  out.replyDefault = oneOf(stored.replyDefault, ['reply', 'replyAll']) ?? 'reply';
  out.markReadBehavior = oneOf(stored.markReadBehavior, ['immediate', 'delay', 'manual']) ?? 'immediate';
  out.markReadDelay = intIn(stored.markReadDelay, 1, 10) ?? '1';
  return contractShaped(out);
}

/** `{ [accountId]: path[] }`, how `hiddenFolders` was once kept, as the `accountId:path` list. */
function hiddenFoldersList(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return Object.entries(value).flatMap(([accountId, paths]) =>
    Array.isArray(paths)
      ? paths.filter((p): p is string => typeof p === 'string').map((p) => `${accountId}:${p}`)
      : [],
  );
}

/** The keys once stored in another shape than the contract's, and how each reads in the contract's. */
const LEGACY_SHAPES: Record<string, (value: unknown) => unknown> = { hiddenFolders: hiddenFoldersList };

const CONTRACT_KEYS: Record<string, z.ZodType> = Preferences.shape;

/**
 * Each key of the contract in the contract's shape: an older shape it knows is converted, any other value of
 * the wrong shape is left out of the answer (the frontend then uses its default) and stays stored as it is.
 * One odd value must not break the whole answer: the frontend reads it as a whole. Other keys pass as stored.
 */
function contractShaped(prefs: Record<string, unknown>): Record<string, unknown> {
  for (const [key, schema] of Object.entries(CONTRACT_KEYS)) {
    if (!Object.hasOwn(prefs, key) || schema.safeParse(prefs[key]).success) continue;
    const converted = LEGACY_SHAPES[key]?.(prefs[key]);
    if (converted !== undefined && schema.safeParse(converted).success) prefs[key] = converted;
    else delete prefs[key];
  }
  return prefs;
}
