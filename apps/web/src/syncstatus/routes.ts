// Routes the sync status page and the notification centre need and the contract does not have yet, asked
// from the backend on issue #49 (sync status). Proposed shapes, beside the routes
// of `accounts.ts` and `system.ts`. Until they land the mocks serve them, and the real server's 404 makes the
// page fall back to what `accounts.list` and `mail.listFolders` say. When they land, take them from
// `@plimail/contract` and delete this file: only the imports of `queries.ts` and the mocks change.
import { AccountErrorCode, defineRoutes, ErrorBody, OkBody } from '@plimail/contract';
import { z } from 'zod';

const iso = z.string();

export const FolderSyncStatus = z.object({
  path: z.string(),
  /** The last checkpoint of this folder that was saved. */
  lastSyncAt: iso.nullable(),
  /** The last check of the folder's UID set against the server (every 15 minutes). */
  lastMembershipCheckAt: iso.nullable(),
  synced: z.boolean(),
});

export const AccountSyncStatus = z.object({
  accountId: z.string(),
  state: z.enum(['idle', 'syncing', 'polling', 'reconnecting', 'failed', 'stopped']),
  /** `idle`: a persistent connection runs IDLE. `poll`: polled on a timer. null: not connected. */
  mode: z.enum(['idle', 'poll']).nullable(),
  connected: z.boolean(),
  idling: z.boolean(),
  pollIntervalSec: z.number().int().nullable(),
  lastSyncAt: iso.nullable(),
  /** When the reconnect backoff ends, while the account waits after a failure. */
  cooldownUntil: iso.nullable(),
  /** Newest first, at most 10. */
  recentErrors: z.array(z.object({ at: iso, code: AccountErrorCode, error: z.string() })),
  folders: z.array(FolderSyncStatus),
});

export const SyncStatusBody = z.object({ accounts: z.array(AccountSyncStatus) });

// The notification feed, exactly as #310 (`packages/contract/src/api/notifications.ts`) defines it. Delete
// this copy and take `notificationsRoutes` from `@plimail/contract` once #310 is on main.
export const NotificationKind = z.enum([
  'rule_failed',
  'ai_quota',
  'new_sign_in',
  'security',
  'calendar_share',
]);

export const ServerNotification = z.object({
  id: z.string(),
  kind: NotificationKind,
  at: z.string(),
  title: z.string(),
  detail: z.string().nullable(),
  accountId: z.string().nullable(),
  /** `rule_failed`: the rule id. `new_sign_in`: null. */
  ref: z.string().nullable(),
  read: z.boolean(),
});

export const notificationsRoutes = defineRoutes([
  {
    id: 'notifications.list',
    method: 'GET',
    path: '/api/notifications',
    auth: 'session',
    query: z.object({ limit: z.string().optional() }),
    responses: {
      200: z.object({ notifications: z.array(ServerNotification), unread: z.number().int().nonnegative() }),
      400: ErrorBody,
      401: ErrorBody,
    },
    spec: 'specs/api/notifications.md#notificationslist',
  },
  {
    id: 'notifications.markRead',
    method: 'POST',
    path: '/api/notifications/read',
    auth: 'session',
    body: z.union([
      z.object({ ids: z.array(z.string()).min(1).max(200) }),
      z.object({ all: z.literal(true) }),
    ]),
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody },
    spec: 'specs/api/notifications.md#notificationsmarkread',
  },
  {
    id: 'notifications.clear',
    method: 'DELETE',
    path: '/api/notifications',
    auth: 'session',
    responses: { 200: OkBody, 401: ErrorBody },
    spec: 'specs/api/notifications.md#notificationsclear',
  },
]);

export const syncRoutes = defineRoutes([
  {
    id: 'sync.status',
    method: 'GET',
    path: '/api/sync-status',
    auth: 'session',
    responses: { 200: SyncStatusBody, 401: ErrorBody, 404: ErrorBody },
    spec: 'issue #49, [noe] DEMANDE état de la synchronisation',
  },
]);

export const [syncStatusRoute] = syncRoutes;
export const [noticesRoute, markNoticesReadRoute, clearNoticesRoute] = notificationsRoutes;

export type AccountSyncStatus = z.infer<typeof AccountSyncStatus>;
export type FolderSyncStatus = z.infer<typeof FolderSyncStatus>;
export type ServerNotice = z.infer<typeof ServerNotification>;
