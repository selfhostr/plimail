/** Fixed-window counter per key, in memory: the relay is one process, and losing counts on restart is harmless. */
export class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private sweptAt = Number.NEGATIVE_INFINITY;

  constructor(limit: number, windowMs: number, now: () => number = Date.now) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
  }

  /** True when the call is allowed (and counted). */
  take(key: string): boolean {
    const t = this.now();
    const w = this.windows.get(key);
    if (!w || t - w.start >= this.windowMs) {
      // At most ten sweeps per window: with this many live keys each one frees little and reads them all.
      if (this.windows.size > 100_000 && t - this.sweptAt >= this.windowMs / 10) this.sweep(t);
      this.windows.set(key, { start: t, count: 1 });
      return true;
    }
    if (w.count >= this.limit) return false;
    w.count++;
    return true;
  }

  private sweep(t: number): void {
    this.sweptAt = t;
    for (const [k, w] of this.windows) if (t - w.start >= this.windowMs) this.windows.delete(k);
  }
}

/** Always allowed to one member, whatever its share, while the group's limit is not reached. */
const MIN_SHARE = 2;

/**
 * A fixed-window limit per group, shared fairly between its members: anyone may use the first half; past it, a member
 * goes on only below its equal share of the other half (one more member counted, the next to come). So a few members
 * that send without end cannot leave the others with nothing.
 */
export class FairLimiter {
  private readonly groups = new Map<string, { start: number; total: number; members: Map<string, number> }>();
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(limit: number, windowMs: number, now: () => number = Date.now) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
  }

  /** True when the call is allowed (and counted). The groups are few: the relay's instances. */
  take(group: string, member: string): boolean {
    const t = this.now();
    let g = this.groups.get(group);
    if (!g || t - g.start >= this.windowMs) {
      g = { start: t, total: 0, members: new Map() };
      this.groups.set(group, g);
    }
    if (g.total >= this.limit) return false;
    const used = g.members.get(member) ?? 0;
    const half = this.limit / 2;
    if (g.total >= half && used >= Math.max(MIN_SHARE, Math.floor(half / (g.members.size + 1)))) return false;
    g.total++;
    g.members.set(member, used + 1);
    return true;
  }
}
