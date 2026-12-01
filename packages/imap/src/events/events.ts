/**
 * The WebSocket events of SPEC section 11, with the field names the existing frontend reads. Payload
 * fields keep the old camelCase / snake_case mix on purpose: the frontend is unchanged.
 *
 * `connected` and `pong` are sent by the socket layer to one socket only; the engine never emits them,
 * but they belong to the union because the wire protocol is one set of types.
 */

/** The six codes of rule 77. */
export type AccountErrorCode =
  | 'ms_imap_disabled_personal'
  | 'ms_imap_disabled_work'
  | 'oauth_reauth'
  | 'oauth_app_config'
  | 'auth_failed'
  | 'connection';

/** A message as carried by `new_messages`: parsed fields plus identity. Extra fields are allowed. */
export type NewMessagePayload = {
  id: string;
  accountId: string;
  folder: string;
  fromName?: string | null;
  fromEmail?: string | null;
  subject?: string | null;
  isRead?: boolean;
  [field: string]: unknown;
};

export type MessageFlagChange = { id: string; is_read?: boolean; is_starred?: boolean };

export type WsEvent =
  | { type: 'connected' }
  | { type: 'pong' }
  | { type: 'exists_hint'; accountId: string; delta: number }
  | {
      type: 'new_messages';
      accountId: string;
      folder: string;
      messages: NewMessagePayload[];
      count: number;
      alertMessages: NewMessagePayload[];
      alertCount: number;
    }
  | { type: 'sync_complete'; accountId: string | null }
  | { type: 'flags_synced'; accountId: string }
  | { type: 'folders_synced'; accountId: string }
  | { type: 'folder_counts'; accountId: string }
  | { type: 'folder_updated'; accountId: string; folder: string }
  | { type: 'folder_emptied'; accountId: string; folder: string; ok: boolean }
  | { type: 'message_flags'; accountId?: string; changes: MessageFlagChange[] }
  | { type: 'account_connected'; accountId: string }
  | { type: 'account_error'; accountId: string; error: string; code: AccountErrorCode }
  | { type: 'backfill_all_start'; accountId: string }
  | { type: 'backfill_progress'; accountId: string; synced: number; total: number }
  | { type: 'backfill_complete'; accountId: string }
  | { type: 'backfill_all_complete'; accountId: string }
  | { type: 'drafts_changed'; accountId: string }
  | { type: 'snooze_wakeup'; accountId: string }
  | { type: 'scheduled_changed'; id: string; status: string }
  | { type: 'rules_run_complete'; ok: boolean; processed?: number; matched?: number }
  /** Plugin hook; payload is defined by the plugin, not by the engine. */
  | { type: 'gtd_sections_updated'; [field: string]: unknown };

export type WsEventType = WsEvent['type'];

export const WS_EVENT_TYPES = [
  'connected',
  'pong',
  'exists_hint',
  'new_messages',
  'sync_complete',
  'flags_synced',
  'folders_synced',
  'folder_counts',
  'folder_updated',
  'folder_emptied',
  'message_flags',
  'account_connected',
  'account_error',
  'backfill_all_start',
  'backfill_progress',
  'backfill_complete',
  'backfill_all_complete',
  'drafts_changed',
  'snooze_wakeup',
  'scheduled_changed',
  'rules_run_complete',
  'gtd_sections_updated',
] as const satisfies readonly WsEventType[];

/** Events whose broadcast also schedules a folder-count refresh of that account (rule 81). */
export const COUNT_REFRESH_EVENTS = [
  'new_messages',
  'flags_synced',
  'folder_updated',
  'folder_emptied',
  'snooze_wakeup',
  'backfill_complete',
] as const satisfies readonly WsEventType[];

/** Builders. They exist so that a field name is spelled once and checked by the compiler. */
export const ws = {
  connected: (): WsEvent => ({ type: 'connected' }),
  pong: (): WsEvent => ({ type: 'pong' }),
  existsHint: (accountId: string, count: number, prevCount: number): WsEvent => ({
    type: 'exists_hint',
    accountId,
    delta: count - prevCount,
  }),
  /** `messages` and `alertMessages` are cut to the last 5 (rule 81 table). */
  newMessages: (p: {
    accountId: string;
    folder: string;
    messages: NewMessagePayload[];
    count: number;
    alertMessages: NewMessagePayload[];
    alertCount: number;
  }): WsEvent => ({
    type: 'new_messages',
    accountId: p.accountId,
    folder: p.folder,
    messages: p.messages.slice(-5),
    count: p.count,
    alertMessages: p.alertMessages.slice(-5),
    alertCount: p.alertCount,
  }),
  syncComplete: (accountId: string | null): WsEvent => ({ type: 'sync_complete', accountId }),
  flagsSynced: (accountId: string): WsEvent => ({ type: 'flags_synced', accountId }),
  foldersSynced: (accountId: string): WsEvent => ({ type: 'folders_synced', accountId }),
  folderCounts: (accountId: string): WsEvent => ({ type: 'folder_counts', accountId }),
  folderUpdated: (accountId: string, folder: string): WsEvent => ({
    type: 'folder_updated',
    accountId,
    folder,
  }),
  folderEmptied: (accountId: string, folder: string, ok: boolean): WsEvent => ({
    type: 'folder_emptied',
    accountId,
    folder,
    ok,
  }),
  messageFlags: (changes: MessageFlagChange[], accountId?: string): WsEvent =>
    accountId === undefined
      ? { type: 'message_flags', changes }
      : { type: 'message_flags', accountId, changes },
  accountConnected: (accountId: string): WsEvent => ({ type: 'account_connected', accountId }),
  accountError: (accountId: string, error: string, code: AccountErrorCode): WsEvent => ({
    type: 'account_error',
    accountId,
    error,
    code,
  }),
  backfillAllStart: (accountId: string): WsEvent => ({ type: 'backfill_all_start', accountId }),
  backfillProgress: (accountId: string, synced: number, total: number): WsEvent => ({
    type: 'backfill_progress',
    accountId,
    synced,
    total,
  }),
  backfillComplete: (accountId: string): WsEvent => ({ type: 'backfill_complete', accountId }),
  backfillAllComplete: (accountId: string): WsEvent => ({ type: 'backfill_all_complete', accountId }),
  draftsChanged: (accountId: string): WsEvent => ({ type: 'drafts_changed', accountId }),
  snoozeWakeup: (accountId: string): WsEvent => ({ type: 'snooze_wakeup', accountId }),
  scheduledChanged: (id: string, status: string): WsEvent => ({ type: 'scheduled_changed', id, status }),
  rulesRunComplete: (p: { ok: boolean; processed?: number; matched?: number }): WsEvent => ({
    type: 'rules_run_complete',
    ...p,
  }),
};

/** The folder to refresh counts for, when `event` asks for it (rule 81); otherwise null. */
export function countRefreshTarget(event: WsEvent): { accountId: string; folder: string | null } | null {
  if (!(COUNT_REFRESH_EVENTS as readonly string[]).includes(event.type)) return null;
  const e = event as { accountId?: unknown; folder?: unknown };
  if (typeof e.accountId !== 'string') return null;
  return { accountId: e.accountId, folder: typeof e.folder === 'string' ? e.folder : null };
}
