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

/** Below this many a member is never taken for greedy. */
const MODEST = 10;

/** The `Urgency` header (RFC 8030), for what matters here. */
export type LimitUrgency = 'low' | 'normal' | 'high';

export function limitUrgency(header: string | undefined): LimitUrgency {
  const u = header?.toLowerCase();
  return u === 'low' || u === 'very-low' ? 'low' : u === 'high' ? 'high' : 'normal';
}

/**
 * A fixed-window limit per group that no member can take alone. While nobody abuses it the whole group has all of it,
 * as with a plain limit. A member is refused only when the budget runs short and it took far more than the others:
 * - past half of it, with a quarter of the whole its own;
 * - past three quarters (nine tenths for an urgent push), with four times what the others have on average.
 *
 * A silent push (`low`) gives way from three quarters on. An urgent one (`high`) has a reserve of a tenth above the
 * limit.
 */
export class FairLimiter {
  private readonly groups = new Map<string, { start: number; total: number; members: Map<string, number> }>();
  readonly limit: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(limit: number, windowMs: number, now: () => number = Date.now) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
  }

  /** 0 when the call is allowed (and counted), else the ms until the next window. The groups are few: the instances. */
  take(group: string, member: string, urgency: LimitUrgency = 'normal'): number {
    const t = this.now();
    let g = this.groups.get(group);
    if (!g || t - g.start >= this.windowMs) {
      g = { start: t, total: 0, members: new Map() };
      this.groups.set(group, g);
    }
    const used = g.members.get(member) ?? 0;
    if (!this.allows(g.total, used, g.members.size - (used > 0 ? 1 : 0), urgency))
      return Math.max(1, g.start + this.windowMs - t);
    g.total++;
    g.members.set(member, used + 1);
    return 0;
  }

  private allows(total: number, used: number, others: number, urgency: LimitUrgency): boolean {
    const { limit } = this;
    if (total >= limit + (urgency === 'high' ? Math.floor(limit / 10) : 0)) return false;
    if (used >= Math.max(MODEST, limit / 4) && total >= limit / 2) return false;
    const scarce = total >= (limit * 3) / 4;
    if (scarce && urgency === 'low') return false;
    const ahead = used >= MODEST && used * others >= 4 * (total - used);
    return !(ahead && (urgency === 'high' ? total >= (limit * 9) / 10 : scarce));
  }
}
