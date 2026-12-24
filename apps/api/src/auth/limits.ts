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
/** Password reset links mailed to one account. Beyond, nothing is sent and the last link stays good. */
export const RESET_LINK_LIMIT = { max: 3, windowMs: 60 * 60 * 1000 };
export const LOGIN_LIMITS = {
  perUserAndAddress: { max: 10, windowMs: 15 * 60 * 1000 },
  perUser: { max: 30, windowMs: 60 * 60 * 1000 },
};
/**
 * Past the 30 an hour of an account, a place it does not know is slowed down, not refused for the hour: one try a
 * minute for all of them together, and three per address, so that one address cannot take every turn.
 */
export const SLOW_LOGIN_LIMITS = {
  perAddress: { max: 3, windowMs: 15 * 60 * 1000 },
  perUser: { max: 1, windowMs: 60 * 1000 },
};
/** The lock PIN, per session: tries before it is refused (or the session ends), and in a day. */
export const PIN_LIMITS = {
  burst: { max: 5, windowMs: 15 * 60 * 1000 },
  day: { max: 15, windowMs: 24 * 60 * 60 * 1000 },
};

export type LoginAttempt = Omit<LimitResult, 'count'> & {
  /** Only the account-wide limit is reached: the address itself still has attempts left. */
  accountWideOnly: boolean;
  succeeded(): void;
};

const loginKey = (username: string) => createHash('sha256').update(username).digest('hex').slice(0, 32);

/**
 * One password attempt of a sign-in: 10 per 15 minutes from one address and 30 an hour
 * from anywhere, counted for any username, existing or not. A success clears the address's count and
 * hands back its hit on the account-wide one.
 */
export function consumeLoginAttempt(limiter: RateLimiter, username: string, ip: string): LoginAttempt {
  const user = loginKey(username);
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

/** The turn of a place the account does not know, once its account-wide limit is reached (SLOW_LOGIN_LIMITS). */
export function consumeSlowLoginAttempt(limiter: RateLimiter, username: string, ip: string): LimitResult {
  const { perAddress, perUser } = SLOW_LOGIN_LIMITS;
  const user = loginKey(username);
  // The address first: one that has used its tries up takes no turn from the others.
  const own = limiter.consume(
    `login-slow:${user}:${rateLimitAddress(ip)}`,
    perAddress.max,
    perAddress.windowMs,
  );
  if (own.limited) return own;
  const turn = limiter.consume(`login-slow:${user}`, perUser.max, perUser.windowMs);
  // No try was made: waiting for one's turn costs nothing.
  if (turn.limited) limiter.release(`login-slow:${user}:${rateLimitAddress(ip)}`);
  return turn;
}

/**
 * The present password asked again of someone signed in (`session`: user and session). A budget of its own, with the
 * numbers of a sign-in: what strangers try at the sign-in page does not count here, nor one session against another.
 */
export function consumeReauthAttempt(
  limiter: RateLimiter,
  session: string,
): Pick<LoginAttempt, 'limited' | 'resetMs' | 'succeeded'> {
  const keys = [`reauth:${session}`, `reauth-hour:${session}`] as const;
  const { perUserAndAddress, perUser } = LOGIN_LIMITS;
  const results = [
    limiter.consume(keys[0], perUserAndAddress.max, perUserAndAddress.windowMs),
    limiter.consume(keys[1], perUser.max, perUser.windowMs),
  ].filter((r) => r.limited);
  return {
    limited: results.length > 0,
    resetMs: Math.max(0, ...results.map((r) => r.resetMs)),
    succeeded() {
      for (const key of keys) limiter.reset(key);
    },
  };
}

/**
 * One try of the lock PIN, counted before the PIN is compared so that tries sent together all count. Per session:
 * whoever holds one device uses up the tries of that device only. `left` is 0 at the last try allowed.
 */
export function consumePinAttempt(
  limiter: RateLimiter,
  use: 'unlock' | 'confirm',
  session: string,
): { limited: boolean; resetMs: number; left: number; succeeded(): void } {
  const keys = [`pin-${use}:${session}`, `pin-${use}-day:${session}`] as const;
  const { burst, day } = PIN_LIMITS;
  const a = limiter.consume(keys[0], burst.max, burst.windowMs);
  const b = limiter.consume(keys[1], day.max, day.windowMs);
  return {
    limited: a.limited || b.limited,
    resetMs: Math.max(a.count >= burst.max ? a.resetMs : 0, b.count >= day.max ? b.resetMs : 0),
    left: Math.max(0, Math.min(burst.max - a.count, day.max - b.count)),
    succeeded() {
      for (const key of keys) limiter.reset(key);
    },
  };
}
