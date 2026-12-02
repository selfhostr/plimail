// The per-user `syncInterval` preference (seconds, kept between 15 and 120 by the engine, else 60) sets how
// often the engine polls each of the user's accounts. The engine reads it when it connects an account, so a
// change reaches running accounts by connecting them again: stop, then start, which re-reads the row. This
// needs nothing new on `MailEngine`.

import type { MailEngine } from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import { parseSyncIntervalSeconds } from '@plimail/imap';

/** The interval the engine will use for a stored preference value, in seconds. */
export const effectiveSyncSeconds = (stored: unknown): number => parseSyncIntervalSeconds(stored) / 1000;

/** True when two stored values give the engine a different interval. */
export const syncIntervalChanged = (before: unknown, after: unknown): boolean =>
  effectiveSyncSeconds(before) !== effectiveSyncSeconds(after);

/** Restarts the user's enabled accounts so their polling uses the new interval. Never throws. */
export async function retimeUserAccounts(
  db: Database,
  engine: Pick<MailEngine, 'start' | 'stop'>,
  log: Logger,
  userId: string,
): Promise<void> {
  try {
    const rows = await db
      .selectFrom('email_accounts')
      .select('id')
      .where('user_id', '=', userId)
      .where('enabled', 'is not', false)
      .execute();
    for (const { id } of rows) {
      await engine.stop(id);
      await engine.start(id);
    }
  } catch (err) {
    log.error({ err, userId }, 'retiming the user accounts failed');
  }
}

/** A change waits this long for others of the same user before the restart (coalescing window). */
export const RETIME_COALESCE_MS = 30_000;
/** At most one restart of a user's accounts per this long. */
export const RETIME_MIN_GAP_MS = 60_000;

type Timer = object;

/**
 * Debounces the restarts a `syncInterval` change causes, per user: changes arriving within
 * `coalesceMs` of the first one share one restart, and two restarts of the same user are at least
 * `minGapMs` apart. Without it a loop of preference writes reconnects the user's IMAP servers
 * continuously, which a provider may answer by throttling the instance's address. The restart reads the
 * stored preference when it runs, so the last value wins.
 */
export class RetimeScheduler {
  readonly #entries = new Map<string, { timer: Timer | null; last: number }>();
  readonly #run: (userId: string) => Promise<void>;
  readonly #coalesceMs: number;
  readonly #minGapMs: number;
  readonly #now: () => number;
  readonly #setTimer: (fn: () => void, ms: number) => Timer;
  readonly #clearTimer: (t: Timer) => void;

  constructor(
    run: (userId: string) => Promise<void>,
    opts: {
      coalesceMs?: number;
      minGapMs?: number;
      now?: () => number;
      setTimer?: (fn: () => void, ms: number) => Timer;
      clearTimer?: (t: Timer) => void;
    } = {},
  ) {
    this.#run = run;
    this.#coalesceMs = opts.coalesceMs ?? RETIME_COALESCE_MS;
    this.#minGapMs = opts.minGapMs ?? RETIME_MIN_GAP_MS;
    this.#now = opts.now ?? Date.now;
    this.#setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.#clearTimer = opts.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout));
  }

  /** Asks for a restart of this user's accounts; a request already waiting absorbs this one. */
  schedule(userId: string): void {
    const now = this.#now();
    for (const [id, e] of this.#entries) {
      if (!e.timer && now - e.last >= this.#minGapMs) this.#entries.delete(id);
    }
    const entry = this.#entries.get(userId) ?? { timer: null, last: Number.NEGATIVE_INFINITY };
    this.#entries.set(userId, entry);
    if (entry.timer) return;
    const wait = Math.max(this.#coalesceMs, entry.last + this.#minGapMs - now);
    const timer = this.#setTimer(() => void this.#fire(userId), wait);
    (timer as { unref?: () => unknown }).unref?.();
    entry.timer = timer;
  }

  async #fire(userId: string): Promise<void> {
    const entry = this.#entries.get(userId);
    if (!entry) return;
    entry.timer = null;
    entry.last = this.#now();
    await this.#run(userId);
  }

  /** Runs every waiting restart now (tests, shutdown). */
  async flush(): Promise<void> {
    const waiting = [...this.#entries].filter(([, e]) => e.timer);
    for (const [, e] of waiting) if (e.timer) this.#clearTimer(e.timer);
    await Promise.all(waiting.map(([id]) => this.#fire(id)));
  }
}

const schedulers = new WeakMap<object, RetimeScheduler>();

/** The restart scheduler of one app. */
export function retimeScheduler(deps: {
  db: Database;
  engine: Pick<MailEngine, 'start' | 'stop'>;
  log: Logger;
}): RetimeScheduler {
  let s = schedulers.get(deps);
  if (!s) {
    s = new RetimeScheduler((userId) => retimeUserAccounts(deps.db, deps.engine, deps.log, userId));
    schedulers.set(deps, s);
  }
  return s;
}
