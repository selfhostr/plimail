// Health per account (INV-12, specs/invariants.md): the check asserts the sync, not just the process.
import type { AccountHealth } from '@plimail/contract';

/** An account unsynced for longer than this is degraded. */
export const STALE_SYNC_MS = 10 * 60 * 1000;

/**
 * `state` is the engine's connection verdict: `syncing` is an IDLE-capable connection that is up but has not
 * entered IDLE yet (about 3 s after connect), not a fault until the engine's own streak of missed health
 * checks turns it into `polling` with a `problem`.
 */
export type ReportedHealth = AccountHealth;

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
 * An enabled account is degraded when the engine reports a `problem` (reconnects failing, an error, no sync
 * for too long, IDLE expected but missing on several checks in a row), carries an error, is not connected, or
 * has had no successful sync within `staleMs` (an account that never synced counts from `startedAt`).
 * `idling` alone proves nothing: it is false for a moment whenever a command runs, and a polled account
 * (`mode: 'poll'`) never idles.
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
      mode: h.mode,
      lastSyncAt: h.lastSyncAt,
      lastError: h.lastError,
    };
    const lastSync = h.lastSyncAt ? Date.parse(h.lastSyncAt) : Number.NaN;
    const since = Number.isNaN(lastSync) ? startedAt : lastSync;
    if (h.problem) report.problem = h.problem;
    else if (h.lastError) report.problem = `error: ${h.lastError}`;
    else if (!h.connected) report.problem = 'not connected';
    else if (now - since > staleMs) report.problem = 'no successful sync recently';
    return report;
  });
  return { status: reports.some((r) => r.problem) ? 'degraded' : 'ok', accounts: reports };
}
