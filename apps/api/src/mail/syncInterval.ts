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

/** Shortest time between two retimes of one user's accounts. */
export const RETIME_MIN_GAP_MS = 30_000;

type RetimeState = {
  running: boolean;
  queued: boolean;
  last: number;
  timer: ReturnType<typeof setTimeout> | null;
};

/**
 * Retimes a user's accounts at most once at a time and at most once every `minGapMs`: a burst of interval
 * changes collapses into one trailing retime, which reads the value stored by then. Without it, a loop of
 * preference writes would reconnect the user's IMAP servers nonstop, and a provider may then throttle or ban
 * the instance's address, which every user shares (audit L3).
 */
export class AccountRetimer {
  readonly #run: (userId: string) => Promise<void>;
  readonly #gap: number;
  readonly #now: () => number;
  readonly #users = new Map<string, RetimeState>();

  constructor(run: (userId: string) => Promise<void>, opts: { minGapMs?: number; now?: () => number } = {}) {
    this.#run = run;
    this.#gap = opts.minGapMs ?? RETIME_MIN_GAP_MS;
    this.#now = opts.now ?? Date.now;
  }

  request(userId: string): void {
    let s = this.#users.get(userId);
    if (!s) {
      s = { running: false, queued: false, last: Number.NEGATIVE_INFINITY, timer: null };
      this.#users.set(userId, s);
    }
    if (s.timer || s.queued) return;
    if (s.running) {
      s.queued = true;
      return;
    }
    this.#schedule(userId, s);
  }

  /** Cancels the pending retimes (shutdown, tests). */
  stop(): void {
    for (const s of this.#users.values()) if (s.timer) clearTimeout(s.timer);
    this.#users.clear();
  }

  #schedule(userId: string, s: RetimeState): void {
    const wait = s.last + this.#gap - this.#now();
    if (wait <= 0) {
      void this.#go(userId, s);
      return;
    }
    s.timer = setTimeout(() => {
      s.timer = null;
      void this.#go(userId, s);
    }, wait);
    s.timer.unref?.();
  }

  async #go(userId: string, s: RetimeState): Promise<void> {
    s.running = true;
    try {
      await this.#run(userId);
    } catch {
      // The runner logs its own failures.
    } finally {
      s.running = false;
      s.last = this.#now();
      if (s.queued) {
        s.queued = false;
        this.#schedule(userId, s);
      }
    }
  }
}
