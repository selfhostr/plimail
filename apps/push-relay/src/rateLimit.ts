/** Expired windows reclaimed per call: more than one, so the table shrinks faster than new keys can grow it. */
const RECLAIM_PER_CALL = 4;

/**
 * Fixed-window counter per key, in memory: the relay is one process, and losing counts on restart is harmless.
 *
 * A window that restarts moves its key to the end of the map, so the map stays ordered by window start and
 * the expired windows are always at the front. Each call drops a few of them from there: memory follows the
 * keys seen in the last window, and no call ever walks the whole table.
 */
export class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(limit: number, windowMs: number, now: () => number = Date.now) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
  }

  /** Keys currently held. */
  get size(): number {
    return this.windows.size;
  }

  /** True when the call is allowed (and counted). */
  take(key: string): boolean {
    const t = this.now();
    this.reclaim(t);
    const w = this.windows.get(key);
    if (!w || t - w.start >= this.windowMs) {
      this.windows.delete(key);
      this.windows.set(key, { start: t, count: 1 });
      return true;
    }
    if (w.count >= this.limit) return false;
    w.count++;
    return true;
  }

  private reclaim(t: number): void {
    let n = 0;
    for (const [k, w] of this.windows) {
      if (n++ >= RECLAIM_PER_CALL || t - w.start < this.windowMs) return;
      this.windows.delete(k);
    }
  }
}
