// What the user can see of their accounts' synchronisation: one read per user, the per-account view of
// `MailEngine.health` without the admin detail of `/api/health`. Behaviour: specs/api/sync.md.
import { z } from 'zod';
import { ErrorBody } from '../common.ts';
import { defineRoutes } from '../route.ts';
import { AccountErrorCode } from '../ws.ts';
import { AccountWithAliases } from './accounts.ts';
import { MailFolder, MessageListItem } from './mail-read.ts';

const SPEC = 'specs/api/sync.md';

export const SyncState = z.enum(['idle', 'syncing', 'polling', 'reconnecting', 'failed', 'stopped']);
export type SyncState = z.infer<typeof SyncState>;

/** One `account_error` the process saw for the account, most recent first. */
export const SyncRecentError = z.object({ at: z.string(), code: AccountErrorCode, error: z.string() });

export const SyncFolderStatus = z.object({
  path: z.string(),
  /** Last successful checkpoint of the folder's sync. */
  lastSyncAt: z.string().nullable(),
  /** Last re-check of the folder's UIDs against the server. */
  lastMembershipCheckAt: z.string().nullable(),
  synced: z.boolean(),
});

export const SyncAccountStatus = z.object({
  accountId: z.string(),
  state: SyncState,
  mode: z.enum(['idle', 'poll']).nullable(),
  connected: z.boolean(),
  idling: z.boolean(),
  /** For a polled account, the interval of its poll in seconds; else null. */
  pollIntervalSec: z.number().int().positive().nullable(),
  lastSyncAt: z.string().nullable(),
  cooldownUntil: z.string().nullable(),
  recentErrors: z.array(SyncRecentError).max(10),
  folders: z.array(SyncFolderStatus),
});

export const SyncStatusBody = z.object({ accounts: z.array(SyncAccountStatus) });

/** What the "sync now" button refreshes. Tasks have no local copy: the web refetches them. */
export const SyncNowKind = z.enum(['mail', 'calendar', 'contacts']);
export type SyncNowKind = z.infer<typeof SyncNowKind>;

export const SyncNowBody = z.object({
  kind: SyncNowKind,
  /** One account of the user; absent: all of the user's accounts of that kind. */
  accountId: z.uuid().optional(),
});

// ── sync.changes: the change feed of the offline clients ───────────────────

/** Opaque position in the user's change feed. Pass back as `cursor`; never parse it. */
export const SyncCursor = z.string().regex(/^v1\.\d{1,20}\.\d{1,20}$/);

export const SyncChangesQuery = z.object({
  /** `cursor` of the previous answer. Absent: the answer is a `reset` with a cursor to start from. */
  cursor: z.string().max(64).optional(),
  /** Changes per page, 1 to 500 (default 200). */
  limit: z
    .string()
    .regex(/^\d{1,4}$/)
    .optional(),
});

export const SyncChangeKind = z.enum(['account', 'folder', 'message']);
export type SyncChangeKind = z.infer<typeof SyncChangeKind>;

/** A message as the flat list shows it (`mail.listMessages`), plus its thread key. */
export const SyncMessage = MessageListItem.omit({ snooze_until: true, snoozed_folder: true }).extend({
  /** `thread_id` when the message has one, else the message id: the key `threaded=true` groups on. */
  thread_id: z.string(),
});

/**
 * An account as `accounts.list` sends it. Its own schema rather than `AccountWithAliases`, whose
 * `notificationFolders` has a default (optional on input, required on output): referenced from here, the
 * OpenAPI generator would see it on the input side too and rename the public model to `AccountWithAliasesOutput`,
 * breaking the generated clients. The server always sends `notificationFolders`.
 */
export const SyncAccount = AccountWithAliases.extend({ notificationFolders: z.array(z.string()) });

/** Change position, as a decimal string: increases along the feed (for logs; page with `cursor`). */
const Seq = z.string().regex(/^\d+$/);

export const SyncChange = z.union([
  z.object({
    kind: z.literal('account'),
    op: z.literal('upsert'),
    id: z.uuid(),
    seq: Seq,
    payload: SyncAccount,
  }),
  z.object({
    kind: z.literal('folder'),
    op: z.literal('upsert'),
    id: z.uuid(),
    seq: Seq,
    payload: MailFolder,
  }),
  z.object({
    kind: z.literal('message'),
    op: z.literal('upsert'),
    id: z.uuid(),
    seq: Seq,
    payload: SyncMessage,
  }),
  z.object({ kind: SyncChangeKind, op: z.literal('delete'), id: z.string(), seq: Seq }),
]);
export type SyncChange = z.infer<typeof SyncChange>;

export const SyncChangesBody = z.object({
  /**
   * True: the client must drop its copy and load everything again with the list routes (accounts.list,
   * mail.listFolders, mail.listMessages), then ask for changes from `cursor`. `changes` is then empty.
   */
  reset: z.boolean(),
  /** Where the next call starts. */
  cursor: SyncCursor,
  /** True when more changes are ready now: call again at once with `cursor`. */
  hasMore: z.boolean(),
  /**
   * True when changes are written but held back by an older transaction still open (specs/api/sync.md,
   * Ordering): call again in a second or two, without waiting for an event. False with `reset`.
   */
  pending: z.boolean(),
  changes: z.array(SyncChange),
});

export const syncRoutes = defineRoutes([
  {
    id: 'sync.status',
    method: 'GET',
    path: '/api/sync-status',
    auth: 'session',
    responses: { 200: SyncStatusBody, 401: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#syncstatus`,
  },
  {
    id: 'sync.now',
    method: 'POST',
    path: '/api/sync/now',
    auth: 'session',
    body: SyncNowBody,
    // 202 whatever the server decided (started, merged with a run under way, or left for the cooldown)
    responses: { 202: z.object({ ok: z.literal(true) }), 400: ErrorBody, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#syncnow`,
  },
  {
    id: 'sync.changes',
    method: 'GET',
    path: '/api/sync/changes',
    auth: 'session',
    query: SyncChangesQuery,
    responses: { 200: SyncChangesBody, 400: ErrorBody, 401: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#syncchanges`,
  },
]);
