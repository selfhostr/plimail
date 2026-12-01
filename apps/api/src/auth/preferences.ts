// PATCH /api/auth/preferences: which keys are kept, refused or normalized
// (specs/api/auth.md#authpatchpreferences). Pure: returns the object to merge into
// `users.preferences`, or the 400 message.

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

export type PreferencesPatchResult = { error: string } | { set: Record<string, Json> };

const STRICT_BOOLEANS = [
  'autoOpenReplyDrafts',
  'undoSend',
  'showSentToast',
  'pgpAutoEncrypt',
  'pgpAutoKeys',
  'readReceiptRequestAlways',
  'darkEmailBodies',
] as const;

/** Stored as text as given. */
const TEXT_KEYS = [
  'font',
  'layout',
  'notificationSound',
  'pageSize',
  'scrollMode',
  'syncInterval',
  'language',
];

/** Booleans the old backend cast with `::boolean`. */
const BOOLEAN_KEYS = [
  'blockRemoteImages',
  'threadedView',
  'plaintextEmail',
  'hoverQuickActions',
  'showAppBadge',
  'showFaviconBadge',
  'categorizationEnabled',
  'showMobileAvatars',
  'gravatarAvatars',
  'showMessagePreviews',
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
];

export const THEMES = ['system', 'selfhostr', 'selfhostr-light'];
export const HOVER_ACTIONS = ['markRead', 'star', 'archive', 'snooze', 'delete', 'move'];
const RECEIPT_REPLY_MODES = ['ask', 'always', 'never'];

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

export function normalizePreferencesPatch(body: Record<string, unknown>): PreferencesPatchResult {
  const has = (k: string) => body[k] !== undefined;
  for (const k of STRICT_BOOLEANS) {
    if (has(k) && typeof body[k] !== 'boolean') return { error: `${k} must be a boolean` };
  }
  if (Object.hasOwn(body, 'senderFavicons') && typeof body.senderFavicons !== 'boolean') {
    return { error: 'senderFavicons must be a boolean' };
  }
  if (has('readReceiptReply') && !oneOf(body.readReceiptReply, RECEIPT_REPLY_MODES)) {
    return { error: 'readReceiptReply must be ask, always or never' };
  }
  const fontFamily = has('composeFontFamily') ? normalizeFontFamily(body.composeFontFamily) : null;
  if (fontFamily === undefined) return { error: 'composeFontFamily must be "" or a CSS font stack' };
  const fontSize = has('composeFontSize') ? normalizeFontSize(body.composeFontSize) : null;
  if (fontSize === undefined) return { error: 'composeFontSize must be "" or a size from "8px" to "72px"' };

  let defaultSender: string | null = null;
  if (body.defaultSender != null) {
    const v = typeof body.defaultSender === 'string' ? body.defaultSender.trim() : null;
    const ok =
      v !== null &&
      (v === '' || new RegExp(`^account:${UUID}$`).test(v) || new RegExp(`^alias:${UUID}:${UUID}$`).test(v));
    if (!ok) return { error: 'defaultSender must be "", "account:<id>" or "alias:<id>:<accountId>"' };
    defaultSender = v;
  }
  let listSort: Record<string, Json> | null = null;
  if (body.listSort != null) {
    const clean = sanitizeListSort(body.listSort);
    if (!clean)
      return { error: 'listSort must map "<accountId|all>:<folder>" to { sort, dir, starredFirst }' };
    listSort = clean;
  }

  const set: Record<string, Json> = {};
  const put = (k: string, v: Json | undefined | null) => {
    if (v !== undefined && v !== null) set[k] = v;
  };
  for (const k of TEXT_KEYS) if (body[k] != null) put(k, asText(body[k]));
  for (const k of BOOLEAN_KEYS) if (body[k] != null) put(k, asBoolean(body[k]));
  for (const k of JSON_KEYS) if (body[k] != null) put(k, body[k] as Json);
  if (Object.hasOwn(body, 'senderFavicons')) put('senderFavicons', body.senderFavicons as boolean);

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
  if (body.autoLockMinutes != null && [0, 1, 5, 15, 30].includes(Number(body.autoLockMinutes))) {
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
  return { set };
}
