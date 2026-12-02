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

export const syncRoutes = defineRoutes([
  {
    id: 'sync.status',
    method: 'GET',
    path: '/api/sync-status',
    auth: 'session',
    responses: { 200: SyncStatusBody, 401: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#syncstatus`,
  },
]);
