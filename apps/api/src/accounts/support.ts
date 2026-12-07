import type { ConnectionSettings } from './store.ts';

/** Fixed-window counter per key, in memory. One process serves the API, so no shared store is needed. */
export class RateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();
  private readonly now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Counts a hit. `limited` once more than `max` hits fall in the window; `resetMs` until it ends. */
  consume(key: string, max: number, windowMs: number): { limited: boolean; resetMs: number } {
    const t = this.now();
    for (const [k, b] of this.buckets) if (t >= b.resetAt) this.buckets.delete(k);
    const b = this.buckets.get(key);
    if (!b) {
      this.buckets.set(key, { count: 1, resetAt: t + windowMs });
      return { limited: max < 1, resetMs: windowMs };
    }
    b.count++;
    return { limited: b.count > max, resetMs: b.resetAt - t };
  }

  /** Whether `key` already holds `max` hits in its window, without counting a new one. */
  full(key: string, max: number): boolean {
    const b = this.buckets.get(key);
    return !!b && this.now() < b.resetAt && b.count >= max;
  }
}

/** The instance's connection settings, cached for 30 s and dropped when an admin changes them. */
export class ConnectionPolicy {
  private cached: { value: ConnectionSettings; at: number } | null = null;
  private readonly load: () => Promise<ConnectionSettings>;
  private readonly now: () => number;
  private readonly ttlMs: number;
  constructor(load: () => Promise<ConnectionSettings>, now: () => number = Date.now, ttlMs = 30_000) {
    this.load = load;
    this.now = now;
    this.ttlMs = ttlMs;
  }

  async get(): Promise<ConnectionSettings> {
    if (this.cached && this.now() - this.cached.at < this.ttlMs) return this.cached.value;
    const value = await this.load();
    this.cached = { value, at: this.now() };
    return value;
  }

  invalidate(): void {
    this.cached = null;
  }
}

/** Runs tasks with the same key one after the other, so overlapping reconnect chains cannot interleave. */
export function createKeyedSerializer() {
  const tails = new Map<string, Promise<unknown>>();
  return <T>(key: string, task: () => Promise<T>): Promise<T> => {
    const run = (tails.get(key) ?? Promise.resolve()).then(task, task);
    const tail = run.catch(() => {});
    tails.set(key, tail);
    void tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    return run;
  };
}

/** One reconnect of an account, as `ReconnectQueue` hands it out. */
export type ReconnectAttempt = {
  /** Set by the attempt when its engine call starts (a queued attempt waits for the one before it). */
  began: boolean;
  /** Forget the account's recorded error when the attempt begins (a `wait` caller asked for it). */
  forgetError: boolean;
  /** What the attempt threw, if anything. */
  failure: unknown;
  /** Settles when the attempt is over (connected, failed, or out of time). Never rejects. */
  settled: Promise<void>;
};

/**
 * At most one reconnect attempt per account runs, and one more waits behind it. A request while one runs
 * is queued; a request while one is already queued joins it. The engine joins a connect under way and
 * returns at once (#132), so the queued attempt is what makes a click during a long connect count, and
 * many clicks still make a single extra attempt.
 */
export class ReconnectQueue {
  private readonly running = new Map<string, ReconnectAttempt>();
  private readonly queued = new Map<string, ReconnectAttempt>();

  request(
    key: string,
    opts: { forgetError: boolean },
    run: (attempt: ReconnectAttempt) => Promise<void>,
  ): ReconnectAttempt {
    const waiting = this.queued.get(key);
    if (waiting) {
      waiting.forgetError ||= opts.forgetError;
      return waiting;
    }
    const attempt: ReconnectAttempt = {
      began: false,
      forgetError: opts.forgetError,
      failure: null,
      settled: Promise.resolve(),
    };
    const start = async () => {
      if (this.queued.get(key) === attempt) this.queued.delete(key);
      this.running.set(key, attempt);
      try {
        await run(attempt);
      } catch (err) {
        attempt.failure ??= err;
      } finally {
        if (this.running.get(key) === attempt) this.running.delete(key);
      }
    };
    const before = this.running.get(key);
    if (before) {
      this.queued.set(key, attempt);
      attempt.settled = before.settled.then(start);
    } else {
      attempt.settled = start();
    }
    return attempt;
  }
}
