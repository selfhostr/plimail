// Health per account (INV-12, specs/invariants.md): the check asserts the sync, not just the process.
import type {
  AccountHealth,
  BodyIndexProgress as BodyIndexProgressBody,
  SemanticIndexProgress,
  StatusFreshness as StatusFreshnessBody,
} from '@plimail/contract';
import type { z } from 'zod';

/** The background body indexer of one account, as the health detail shows it. */
export type BodyIndexProgress = z.infer<typeof BodyIndexProgressBody>;

/** The semantic indexer's counter for one account (specs/search-semantic.md#health). */
export type SemanticProgress = z.infer<typeof SemanticIndexProgress>;
/** Whether every folder of one account has a recent successful STATUS, as the health detail shows it. */
export type StatusFreshness = z.infer<typeof StatusFreshnessBody>;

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
  /** The background body indexer's progress, when the engine has one; never a problem. */
  bodyIndex?: BodyIndexProgress;
  /** The semantic indexer's progress, when the instance has one; never a problem. */
  semantic?: SemanticProgress;
  /** The folders' STATUS freshness, once the engine checked it; never a problem (the engine logs a violation). */
  statusFreshness?: StatusFreshness;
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
  accounts: Array<{
    accountId: string;
    health: ReportedHealth;
    bodyIndex?: BodyIndexProgress | null;
    semantic?: SemanticProgress | null;
    statusFreshness?: StatusFreshness | null;
  }>,
  now: number,
  startedAt: number,
  staleMs = STALE_SYNC_MS,
): HealthReport {
  const reports = accounts.map((account): AccountReport => {
    const { accountId, health: h, bodyIndex, semantic, statusFreshness } = account;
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
    if (bodyIndex) report.bodyIndex = bodyIndex;
    if (semantic) report.semantic = semantic;
    if (statusFreshness) report.statusFreshness = statusFreshness;
    if (h.problem) report.problem = h.problem;
    else if (h.lastError) report.problem = `error: ${h.lastError}`;
    else if (!h.connected) report.problem = 'not connected';
    else if (now - since > staleMs) report.problem = 'no successful sync recently';
    return report;
  });
  return { status: reports.some((r) => r.problem) ? 'degraded' : 'ok', accounts: reports };
}

/** A remote CardDAV or CalDAV account as stored: its sync interval and the outcome of its last sync. */
export type DavAccountState = {
  accountId: string;
  kind: 'carddav' | 'caldav';
  /** How often the account is synced when all goes well. */
  intervalMs: number;
  lastSyncAt: string | null;
  lastError: string | null;
};

export type DavAccountReport = Omit<DavAccountState, 'intervalMs'> & { problem?: string };

/**
 * Syncs an account may miss before it counts as stale: its scheduler runs it every interval (plus up to one
 * minute of tick and 10% of jitter), so three intervals without a successful sync is not a slow tick.
 */
export const DAV_STALE_INTERVALS = 3;

/**
 * The rule of `aggregateHealth` for the remote DAV accounts: a problem when the last sync stored an error, or
 * when no sync went through for DAV_STALE_INTERVALS intervals (an account that never synced counts from
 * `startedAt`). There is no connection to report: each sync is its own set of requests.
 */
export function davHealth(accounts: DavAccountState[], now: number, startedAt: number): DavAccountReport[] {
  return accounts.map(({ intervalMs, ...a }): DavAccountReport => {
    const report: DavAccountReport = { ...a };
    const lastSync = a.lastSyncAt ? Date.parse(a.lastSyncAt) : Number.NaN;
    const since = Number.isNaN(lastSync) ? startedAt : lastSync;
    if (a.lastError) report.problem = `error: ${a.lastError}`;
    else if (now - since > DAV_STALE_INTERVALS * intervalMs) report.problem = 'no successful sync recently';
    return report;
  });
}
