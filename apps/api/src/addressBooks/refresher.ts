// Brings remote CardDAV address books up to date on their own (specs/api/address-books.md#periodic-sync).
// Every TICK_MS the refresher lists the CardDAV accounts and syncs the ones that are due, one at a time, through
// the AddressBookSync of the app (so its process-wide MAX_PARALLEL_SYNCS gate and its one-run-per-account rule
// hold for the scheduler and the routes together). Each run uses sync-collection when the server offers it and
// the ctag/etag listing otherwise (packages/carddav). The schedule is kept in memory, no table: an account is
// due CARDDAV_SYNC_MS after its last successful sync, a failed one waits longer after each failure in a row
// (BACKOFF_MAX_MS at most), and every wait is spread by JITTER so accounts added together do not stay together.
import type { Database, Logger } from '@plimail/core';
import { loadAccount, tables } from './store.ts';
import type { AddressBookSync, SyncOutcome } from './sync.ts';

/** How often an account is synced when its last sync went through. */
export const CARDDAV_SYNC_MS = 15 * 60 * 1000;
/** How often the refresher looks for due accounts. */
export const TICK_MS = 60 * 1000;
/** The longest wait after failures in a row (the wait doubles from CARDDAV_SYNC_MS up to this). */
export const BACKOFF_MAX_MS = 6 * 60 * 60 * 1000;
/** Each wait is drawn in [wait * (1 - JITTER), wait * (1 + JITTER)]. */
export const JITTER = 0.1;
/**
 * After a restart, an account already due is synced within this window (drawn per account), not all at the
 * first tick.
 */
export const START_SPREAD_MS = 5 * 60 * 1000;
/**
 * Scheduled syncs at once in the process. One less than MAX_PARALLEL_SYNCS: a sync the user asks for always
 * finds a free slot.
 */
export const REFRESH_CONCURRENCY = 1;

type Schedule = {
  /** When the account is next due (epoch ms). */
  dueAt: number;
  /** Failed scheduled runs in a row. */
  failures: number;
  /** `last_sync_at` as last seen: a newer one (a sync the user asked for) resets the schedule. */
  lastSyncAt: number | null;
  /** `last_error` as last seen: cleared since (the password changed) makes a failing account due now. */
  lastError: string | null;
};

export type CarddavRefresherDeps = {
  db: Database;
  sync: Pick<AddressBookSync, 'syncAccount' | 'isSyncing'>;
  log: Logger;
  now?: () => number;
  /** In [0, 1). Tests pass a fixed one. */
  random?: () => number;
  intervalMs?: number;
  tickMs?: number;
};

export type RefreshReport = { synced: number; failed: number };

const time = (v: Date | string | null): number | null => (v == null ? null : new Date(v).getTime());

export class CarddavRefresher {
  readonly #deps: CarddavRefresherDeps;
  readonly #now: () => number;
  readonly #random: () => number;
  readonly #intervalMs: number;
  readonly #tickMs: number;
  readonly #schedules = new Map<string, Schedule>();
  #timer: NodeJS.Timeout | undefined;
  #running: Promise<RefreshReport> | undefined;
  #stopping = false;

  constructor(deps: CarddavRefresherDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
    this.#random = deps.random ?? Math.random;
    this.#intervalMs = deps.intervalMs ?? CARDDAV_SYNC_MS;
    this.#tickMs = deps.tickMs ?? TICK_MS;
  }

  start(): void {
    if (this.#timer || this.#stopping) return;
    const run = () => {
      this.tick().catch((err: unknown) =>
        this.#deps.log.error({ err }, 'address books: refresh tick failed'),
      );
    };
    this.#timer = setInterval(run, this.#tickMs);
    this.#timer.unref();
    run();
  }

  /** Starts no new sync and waits for the one in flight (a sync is bounded by the CardDAV client's timeouts). */
  async stop(): Promise<void> {
    this.#stopping = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#running?.catch(() => {});
  }

  /** When an account is next due, or undefined when the refresher has not seen it (tests, diagnostics). */
  dueAt(accountId: string): number | undefined {
    return this.#schedules.get(accountId)?.dueAt;
  }

  /** One sweep over the due accounts. Not doubled while one runs. */
  tick(): Promise<RefreshReport> {
    if (this.#stopping) return Promise.resolve({ synced: 0, failed: 0 });
    if (!this.#running) {
      this.#running = this.#sweep().finally(() => {
        this.#running = undefined;
      });
    }
    return this.#running;
  }

  #jittered(ms: number): number {
    return Math.round(ms * (1 - JITTER + 2 * JITTER * this.#random()));
  }

  #wait(failures: number): number {
    if (failures === 0) return this.#intervalMs;
    return Math.min(BACKOFF_MAX_MS, this.#intervalMs * 2 ** failures);
  }

  // Reads every account and updates the schedules from what the rows say; returns the due ones, oldest first.
  async #due(): Promise<{ id: string; userId: string }[]> {
    const rows = await tables(this.#deps.db)
      .selectFrom('carddav_accounts')
      .select(['id', 'user_id', 'last_sync_at', 'last_error'])
      .execute();
    const now = this.#now();
    const seen = new Set<string>();
    for (const row of rows) {
      seen.add(row.id);
      const lastSyncAt = time(row.last_sync_at);
      const held = this.#schedules.get(row.id);
      if (!held) {
        // First sight (a restart, a new account): due an interval after its last sync, but one already due
        // is drawn within START_SPREAD_MS. A new account's first sync is started by the route that adds it.
        // One that never synced is due now (its first sync failed, or the process stopped before it ran).
        const next = lastSyncAt === null ? now : lastSyncAt + this.#jittered(this.#intervalMs);
        this.#schedules.set(row.id, {
          dueAt:
            next > now || lastSyncAt === null ? next : now + Math.floor(this.#random() * START_SPREAD_MS),
          failures: 0,
          lastSyncAt,
          lastError: row.last_error,
        });
        continue;
      }
      if (lastSyncAt !== null && (held.lastSyncAt === null || lastSyncAt > held.lastSyncAt)) {
        // A sync went through outside the schedule (the user asked for one): start over from it.
        held.failures = 0;
        held.dueAt = lastSyncAt + this.#jittered(this.#intervalMs);
      } else if (held.failures > 0 && held.lastError !== null && row.last_error === null) {
        // The error was cleared (a new password): try again now rather than at the end of the backoff.
        held.failures = 0;
        held.dueAt = now;
      }
      held.lastSyncAt = lastSyncAt;
      held.lastError = row.last_error;
    }
    // A removed account is forgotten: it is never synced again.
    for (const id of this.#schedules.keys()) if (!seen.has(id)) this.#schedules.delete(id);
    return rows
      .filter((r) => (this.#schedules.get(r.id)?.dueAt ?? Number.POSITIVE_INFINITY) <= now)
      .sort((a, b) => (this.#schedules.get(a.id)?.dueAt ?? 0) - (this.#schedules.get(b.id)?.dueAt ?? 0))
      .map((r) => ({ id: r.id, userId: r.user_id }));
  }

  async #sweep(): Promise<RefreshReport> {
    const report: RefreshReport = { synced: 0, failed: 0 };
    const queue = await this.#due();
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        if (this.#stopping) return;
        const outcome = await this.#syncOne(next.id, next.userId);
        if (outcome === null) continue;
        if (outcome.ok) report.synced++;
        else report.failed++;
      }
    };
    await Promise.all(Array.from({ length: Math.min(REFRESH_CONCURRENCY, queue.length) }, worker));
    return report;
  }

  // Null when nothing ran: the account is gone, or a sync of it is already running (the user's).
  async #syncOne(accountId: string, userId: string): Promise<SyncOutcome | null> {
    const { db, sync, log } = this.#deps;
    const schedule = this.#schedules.get(accountId);
    if (!schedule) return null;
    if (sync.isSyncing(accountId)) return null;
    // Read again just before the run: an account removed since the listing is not synced.
    const account = await loadAccount(db, userId, accountId);
    if (!account) {
      this.#schedules.delete(accountId);
      return null;
    }
    let outcome: SyncOutcome;
    try {
      outcome = await sync.syncAccount(account);
    } catch (err) {
      log.warn({ err, accountId }, 'address books: scheduled sync failed');
      outcome = { ok: false, error: 'Sync failed', unread: 'all' };
    }
    // Removed while it ran: the schedule is gone and stays gone.
    if (!this.#schedules.has(accountId)) return outcome;
    schedule.failures = outcome.ok ? 0 : schedule.failures + 1;
    schedule.dueAt = this.#now() + this.#jittered(this.#wait(schedule.failures));
    // What the run wrote: the next listing must not read it as a sync from outside the schedule.
    const after = await tables(db)
      .selectFrom('carddav_accounts')
      .select(['last_sync_at', 'last_error'])
      .where('id', '=', accountId)
      .executeTakeFirst();
    if (!after) {
      this.#schedules.delete(accountId);
      return outcome;
    }
    schedule.lastSyncAt = time(after.last_sync_at);
    schedule.lastError = after.last_error;
    if (!outcome.ok && schedule.failures >= 3) {
      log.warn(
        { accountId, failures: schedule.failures },
        'address books: scheduled sync keeps failing, backing off',
      );
    }
    return outcome;
  }
}
