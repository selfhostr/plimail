// Health per account (INV-12, specs/invariants.md): the check asserts the sync, not just the process.
import type { MailEngine } from '@plimail/contract';

type AccountHealth = ReturnType<MailEngine['health']>;

/** An account unsynced for longer than this is degraded. */
export const STALE_SYNC_MS = 10 * 60 * 1000;

/** `mode` is what the engine reports once it distinguishes IDLE from poll-only accounts. */
export type ReportedHealth = AccountHealth & { mode?: 'idle' | 'poll' };

export type AccountReport = {
  accountId: string;
  connected: boolean;
  idling: boolean;
  mode: 'idle' | 'poll' | null;
  lastSyncAt: string | null;
  lastError: string | null;
  /** Why the account is degraded; absent when it is fine. */
  problem?: string;
};

export type HealthReport = {
  status: 'ok' | 'degraded';
  accounts: AccountReport[];
};

/**
 * An enabled account is degraded when it is not connected, carries an error, has had no successful sync
 * within `staleMs` (an account that never synced counts from `startedAt`), or is IDLE-capable and
 * persistent but not idling.
 */
export function aggregateHealth(
  accounts: Array<{ accountId: string; health: ReportedHealth }>,
  now: number,
  startedAt: number,
  staleMs = STALE_SYNC_MS,
): HealthReport {
  const reports = accounts.map(({ accountId, health: h }): AccountReport => {
    const report: AccountReport = {
      accountId,
      connected: h.connected,
      idling: h.idling,
      mode: h.mode ?? null,
      lastSyncAt: h.lastSyncAt,
      lastError: h.lastError,
    };
    const lastSync = h.lastSyncAt ? Date.parse(h.lastSyncAt) : Number.NaN;
    const since = Number.isNaN(lastSync) ? startedAt : lastSync;
    if (h.lastError) report.problem = `error: ${h.lastError}`;
    else if (!h.connected) report.problem = 'not connected';
    else if (h.mode === 'idle' && !h.idling) report.problem = 'IDLE is not running';
    else if (now - since > staleMs) report.problem = 'no successful sync recently';
    return report;
  });
  return { status: reports.some((r) => r.problem) ? 'degraded' : 'ok', accounts: reports };
}
