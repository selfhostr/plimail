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
