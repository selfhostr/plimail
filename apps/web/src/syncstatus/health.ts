// How healthy an account's sync looks, in a colour and in words, and how far the folder counts can be
// trusted. Pure, so every case is tested without a browser.
//
// The rule this follows: an account that quietly stopped syncing must not look fine. A missing last sync,
// an old one, a reconnect backoff or a cut live connection are said, not hidden behind a green dot. And a
// number the server has not observed recently is never shown as if it were certain.
import type { BackfillProgress } from '@plimail/client';
import type { SyncErrorReason } from '@plimail/contract';
import type { Account, Folder } from '../app/api.ts';
import { formatDate } from '../i18n/core.ts';
import type { AccountSyncStatus, FolderSyncStatus } from './routes.ts';
import { ts } from './strings.ts';

export type Level = 'ok' | 'warn' | 'error' | 'off';

/** No successful sync for this long, on an enabled account without an error: something is stuck. */
export const STALE_AFTER_MS = 15 * 60_000;

export type CauseId = keyof typeof ts.causes;

/** What the user can do about an error: re-enter a password, sign in again with the provider, or retry. */
export type CauseAction = 'password' | 'reauth' | 'settings' | 'reconnect';

export type Cause = { id: CauseId; title: string; hint: string; action: CauseAction };

const causeAction: Record<CauseId, CauseAction> = {
  auth_failed: 'password',
  oauth_reauth: 'reauth',
  oauth_app_config: 'settings',
  ms_imap_disabled_personal: 'reconnect',
  ms_imap_disabled_work: 'settings',
  connection: 'reconnect',
};

/** The copy and the action for an error code. An unknown or missing code reads as `connection`. */
export function causeOf(code: string | null | undefined): Cause {
  const id: CauseId = code && code in ts.causes ? (code as CauseId) : 'connection';
  return { id, ...ts.causes[id], action: causeAction[id] };
}

/** The cause, and so the action, of a fixed reason when the account has no `sync_error_code`. */
const reasonCause: Record<SyncErrorReason, CauseId> = {
  auth_refused: 'auth_failed',
  oauth_sign_in: 'oauth_reauth',
  oauth_app: 'oauth_app_config',
  imap_disabled: 'ms_imap_disabled_work',
  unreachable: 'connection',
  connection_lost: 'connection',
  timeout: 'connection',
  tls: 'connection',
  server_busy: 'connection',
  unknown: 'connection',
};

/** The French sentence of a reason of `sync_status`; null for no reason. Never the server's text. */
export function reasonText(reason: SyncErrorReason | null | undefined): string | null {
  return (reason && ts.reasons[reason]) || null;
}

function time(at: Date): string {
  return formatDate(at, { hour: '2-digit', minute: '2-digit' });
}

/** "à l'instant", "il y a 4 min", "il y a 3 h", then "le 30 nov. à 08:00". */
export function agoLabel(at: Date, now: Date): string {
  const ms = now.getTime() - at.getTime();
  if (ms < 60_000) return ts.ago.now;
  if (ms < 3_600_000) return ts.ago.minutes(Math.floor(ms / 60_000));
  if (ms < 12 * 3_600_000) return ts.ago.hours(Math.floor(ms / 3_600_000));
  return ts.ago.on(formatDate(at, { day: 'numeric', month: 'short' }), time(at));
}

/** "25 min", "3 h", "2 jours". */
export function durationLabel(ms: number): string {
  if (ms < 3_600_000) return ts.duration.minutes(Math.max(1, Math.floor(ms / 60_000)));
  if (ms < 48 * 3_600_000) return ts.duration.hours(Math.floor(ms / 3_600_000));
  return ts.duration.days(Math.floor(ms / 86_400_000));
}

export type AccountHealth = {
  level: Level;
  /** One short line: what the dot means. Its tooltip and accessible name. */
  label: string;
  /** The error, when there is one. */
  cause: Cause | null;
};

export type HealthInput = {
  account: Pick<Account, 'enabled' | 'sync_error' | 'sync_error_code' | 'last_sync' | 'sync_status'>;
  /** What the engine says (`sync.status`); null when the server does not give it. */
  status: AccountSyncStatus | null;
  backfill: BackfillProgress | null;
  /** The live connection to Plimail has been down for a while: what is shown may be old. */
  liveDown: boolean;
  now: Date;
};

export function accountHealth({ account, status, backfill, liveDown, now }: HealthInput): AccountHealth {
  if (account.enabled === false) return { level: 'off', label: ts.state.off, cause: null };
  const reason = account.sync_status?.last_error_reason ?? null;
  if (account.sync_error !== null || status?.state === 'failed' || reason) {
    const code =
      account.sync_error_code ??
      (reason ? reasonCause[reason] : null) ??
      status?.recentErrors[0]?.code ??
      null;
    const cause = causeOf(code);
    // Without a stored code, the engine's fixed reason says more than a guessed title (TLS is not "unreachable").
    const label = account.sync_error_code ? cause.title : (reasonText(reason) ?? cause.title);
    return { level: 'error', label, cause };
  }
  const cooldown = status?.cooldownUntil ? new Date(status.cooldownUntil) : null;
  if (cooldown && cooldown > now) {
    return { level: 'warn', label: ts.state.cooldown(time(cooldown)), cause: null };
  }
  if (status?.state === 'reconnecting') return { level: 'warn', label: ts.state.reconnecting, cause: null };
  if (status?.state === 'stopped') return { level: 'warn', label: ts.state.stopped, cause: null };
  if (liveDown) return { level: 'warn', label: ts.state.liveDown, cause: null };
  const lastAt = account.sync_status?.last_success_at ?? account.last_sync;
  const last = lastAt ? new Date(lastAt) : null;
  if (!last) {
    return backfill
      ? { level: 'ok', label: ts.state.firstSync, cause: null }
      : { level: 'warn', label: ts.state.never, cause: null };
  }
  const age = now.getTime() - last.getTime();
  if (age > STALE_AFTER_MS) {
    return { level: 'warn', label: ts.state.stale(durationLabel(age)), cause: null };
  }
  const synced = ts.state.syncedAgo(agoLabel(last, now));
  const mode = status ? modeLabel(status) : null;
  return { level: 'ok', label: mode ? `${synced} · ${mode}` : synced, cause: null };
}

/** "IDLE actif", "Sondage toutes les 60 s", or null when the engine does not say. */
export function modeLabel(status: Pick<AccountSyncStatus, 'mode' | 'pollIntervalSec' | 'connected'>) {
  if (status.mode === 'idle') return ts.mode.idle;
  if (status.mode === 'poll') {
    return status.pollIntervalSec ? ts.mode.pollEvery(status.pollIntervalSec) : ts.mode.poll;
  }
  return status.connected ? null : ts.mode.disconnected;
}

/** 0 to 100, or null while the total is not known yet. */
export function backfillPercent(progress: BackfillProgress): number | null {
  if (progress.total === null || progress.total <= 0) return null;
  return Math.min(100, Math.round((progress.synced / progress.total) * 100));
}

export type CountView =
  | { kind: 'unknown' }
  | { kind: 'known'; total: number; unread: number | null; stale: boolean; observedAt: string | null };

type CountFields = Pick<
  Folder,
  | 'total_count'
  | 'unread_count'
  | 'cached_total_count'
  | 'cached_unread_count'
  | 'counts_known'
  | 'counts_stale'
  | 'server_counts_at'
>;

/** The server's numbers, as far as they are known: never a cached count passed off as the server's. */
export function serverCounts(folder: CountFields): CountView {
  if (!folder.counts_known || folder.total_count === null) return { kind: 'unknown' };
  return {
    kind: 'known',
    total: folder.total_count,
    unread: folder.unread_count,
    stale: folder.counts_stale,
    observedAt: folder.server_counts_at ?? null,
  };
}

export type FolderCheck = 'ok' | 'stale' | 'unknown' | 'mismatch' | 'not_synced';

/**
 * The verdict on one folder. Equal counts are not proof of equal mail (the engine re-checks UIDs on its own),
 * so `ok` only says the server's fresh count matches the rows Plimail holds.
 */
export function folderCheck(folder: CountFields & { synced?: boolean }): FolderCheck {
  if (folder.synced === false) return 'not_synced';
  const server = serverCounts(folder);
  if (server.kind === 'unknown') return 'unknown';
  if (server.stale) return 'stale';
  if (folder.cached_total_count !== null && folder.cached_total_count !== server.total) return 'mismatch';
  return 'ok';
}

/** The engine's view of one folder, by path. */
export function folderStatusOf(status: AccountSyncStatus | null, path: string): FolderSyncStatus | undefined {
  return status?.folders.find((f) => f.path === path);
}
