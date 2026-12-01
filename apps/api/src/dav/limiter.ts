// Fixed-window counters in memory, for the CardDAV ceiling and the share of the login budget CardDAV
// uses. One API process: a restart only forgets in-flight counters.
type Bucket = { count: number; resetAt: number };

export type LimitResult = { limited: boolean /** Until the window ends, in ms. */; resetMs: number };

export class WindowLimiter {
  readonly #buckets = new Map<string, Bucket>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** Counts one hit; `limited` once the window holds more than `max`. */
  consume(key: string, max: number, windowMs: number): LimitResult {
    const t = this.#now();
    if (this.#buckets.size > 10_000) this.#sweep(t);
    const b = this.#buckets.get(key);
    if (!b || t >= b.resetAt) {
      this.#buckets.set(key, { count: 1, resetAt: t + windowMs });
      return { limited: max < 1, resetMs: windowMs };
    }
    b.count++;
    return { limited: b.count > max, resetMs: b.resetAt - t };
  }

  /** Hands one hit back. */
  release(key: string): void {
    const b = this.#buckets.get(key);
    if (b && b.count > 0) b.count--;
  }

  #sweep(t: number): void {
    for (const [key, b] of this.#buckets) if (t >= b.resetAt) this.#buckets.delete(key);
  }
}
