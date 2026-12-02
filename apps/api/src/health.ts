// Health per account (INV-12, specs/invariants.md): the check asserts the sync, not just the process.
import type { AccountHealth } from '@plimail/contract';

/** An account unsynced for longer than this is degraded. */
export const STALE_SYNC_MS = 10 * 60 * 1000;

/**
 * `state` is the real engine's connection verdict (absent on the fake one): `syncing` is an IDLE-capable
 * connection that is up but has not entered IDLE yet, which takes about 3 s after connect and is not a fault
 * until the engine's own streak of missed health checks turns it into `polling`.
 */
export type ReportedHealth = AccountHealth & { state?: string };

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
 * persistent but not idling (once past the engine's grace for IDLE to start).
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
    if (h.lastError) report.problem = `error: ${h.lastError}`;
    else if (!h.connected) report.problem = 'not connected';
    else if (h.mode === 'idle' && !h.idling && h.state !== 'syncing') report.problem = 'IDLE is not running';
    else if (now - since > staleMs) report.problem = 'no successful sync recently';
    return report;
  });
  return { status: reports.some((r) => r.problem) ? 'degraded' : 'ok', accounts: reports };
}
