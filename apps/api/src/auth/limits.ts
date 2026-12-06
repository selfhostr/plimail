// Rate limits and one-time guards, in memory (specs/api/auth.md#rate-limits, open question 2: one API
// process, so a restart only forgets in-flight counters). Both sit behind small interfaces so a
// Postgres version can replace them if the API ever runs as several processes.
import { createHash } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';

export type LimitResult = {
  limited: boolean;
  /** Until the window ends, in ms. */
  resetMs: number;
  /** Hits in the current window, this one included. */
  count: number;
};

export interface RateLimiter {
  /** Counts one hit; `limited` once the window holds more than `max`. */
  consume(key: string, max: number, windowMs: number): LimitResult;
  /** Hands one hit back (a success that should not count). */
  release(key: string): void;
  /** Forgets the key. */
  reset(key: string): void;
}

export interface OnceGuard {
  /** True the first time `key` is seen within `ttlMs`, false after that (replays). */
  first(key: string, ttlMs: number): boolean;
}

type Bucket = { count: number; resetAt: number };

export class MemoryRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  consume(key: string, max: number, windowMs: number): LimitResult {
    const t = this.now();
    const b = this.buckets.get(key);
    if (!b || t >= b.resetAt) {
      this.buckets.set(key, { count: 1, resetAt: t + windowMs });
      return { limited: max < 1, resetMs: windowMs, count: 1 };
    }
    b.count++;
    return { limited: b.count > max, resetMs: b.resetAt - t, count: b.count };
  }

  release(key: string): void {
    const b = this.buckets.get(key);
    if (b && b.count > 0) b.count--;
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }

  /** Drops finished windows; main.ts calls it every few minutes. */
  prune(): void {
    const t = this.now();
    for (const [k, b] of this.buckets) if (t >= b.resetAt) this.buckets.delete(k);
  }
}

export class MemoryOnceGuard implements OnceGuard {
  private readonly seen = new Map<string, number>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  first(key: string, ttlMs: number): boolean {
    const t = this.now();
    const until = this.seen.get(key);
    if (until !== undefined && until > t) return false;
    this.seen.set(key, t + ttlMs);
    return true;
  }

  prune(): void {
    const t = this.now();
    for (const [k, until] of this.seen) if (until <= t) this.seen.delete(k);
  }
}

/**
 * The address a limit is keyed on: IPv4 as is (also when IPv4-mapped), IPv6 reduced to its /64,
 * since one host usually holds a whole /64. Anything unreadable shares the key `unknown`.
 */
export function rateLimitAddress(ip: string | null | undefined): string {
  if (!ip) return 'unknown';
  const bare = ip.split('%')[0] as string;
  if (!isIPv6(bare)) return ip;
  // An embedded dotted quad becomes two groups, so every spelling of an address reads the same.
  const expand = (part: string | undefined) =>
    part
      ? part.split(':').flatMap((g) => {
          if (!isIPv4(g)) return [g];
          const [a = 0, b = 0, c = 0, d = 0] = g.split('.').map(Number);
          return [((a << 8) | b).toString(16), ((c << 8) | d).toString(16)];
        })
      : [];
  const [head, tail] = bare.split('::');
  const hi = expand(head);
  const lo = tail === undefined ? [] : expand(tail);
  const groups = (
    tail === undefined ? hi : [...hi, ...Array(8 - hi.length - lo.length).fill('0'), ...lo]
  ).map((g) => Number.parseInt(g, 16));
  // IPv4-mapped (::ffff:a.b.c.d, in dotted or hex form) is the IPv4 address itself.
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    const [hiWord = 0, loWord = 0] = groups.slice(6);
    return `${hiWord >> 8}.${hiWord & 255}.${loWord >> 8}.${loWord & 255}`;
  }
  return `${groups
    .slice(0, 4)
    .map((g) => g.toString(16))
    .join(':')}::/64`;
}

export const SECOND_FACTOR_LIMIT = { max: 5, windowMs: 15 * 60 * 1000 };
export const EMAIL_CODE_SEND_LIMIT = { max: 3, windowMs: 5 * 60 * 1000 };
export const PASSKEY_OPTIONS_LIMIT = { max: 60, windowMs: 15 * 60 * 1000 };
export const TOTP_SETTINGS_LIMIT = { max: 5, windowMs: 15 * 60 * 1000 };
/** New TOTP secrets (`/api/totp/setup`), per user: each one rewrites the session. */
export const TOTP_SETUP_LIMIT = { max: 10, windowMs: 15 * 60 * 1000 };
/** Confirmation links for a new recovery address, per user. */
export const RECOVERY_EMAIL_LINK_LIMIT = { max: 5, windowMs: 60 * 60 * 1000 };
export const LOGIN_LIMITS = {
  perUserAndAddress: { max: 10, windowMs: 15 * 60 * 1000 },
  perUser: { max: 30, windowMs: 60 * 60 * 1000 },
};

export type LoginAttempt = Omit<LimitResult, 'count'> & {
  /** Only the account-wide limit is reached: the address itself still has attempts left. */
  accountWideOnly: boolean;
  succeeded(): void;
};

/**
 * One password (or passkey) attempt on an account: 10 per 15 minutes from one address and 30 an hour
 * from anywhere, counted for any username, existing or not. A success clears the address's count and
 * hands back its hit on the account-wide one.
 */
export function consumeLoginAttempt(limiter: RateLimiter, username: string, ip: string): LoginAttempt {
  const user = createHash('sha256').update(username).digest('hex').slice(0, 32);
  const pairKey = `login:${user}:${rateLimitAddress(ip)}`;
  const userKey = `login:${user}`;
  const { perUserAndAddress, perUser } = LOGIN_LIMITS;
  const pair = limiter.consume(pairKey, perUserAndAddress.max, perUserAndAddress.windowMs);
  const account = limiter.consume(userKey, perUser.max, perUser.windowMs);
  const results = [pair, account].filter((r) => r.limited);
  return {
    limited: results.length > 0,
    resetMs: Math.max(0, ...results.map((r) => r.resetMs)),
    accountWideOnly: account.limited && !pair.limited,
    succeeded() {
      limiter.reset(pairKey);
      limiter.release(userKey);
    },
  };
}
