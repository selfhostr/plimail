// What the user can see of their accounts' synchronisation: one read per user, the per-account view of
// `MailEngine.health` without the admin detail of `/api/health`. Behaviour: specs/api/sync.md.
import { z } from 'zod';
import { ErrorBody } from '../common.ts';
import { defineRoutes } from '../route.ts';
import { AccountErrorCode } from '../ws.ts';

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
]);
