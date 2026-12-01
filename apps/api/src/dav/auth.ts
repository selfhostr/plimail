// HTTP Basic for CardDAV (specs/api/contacts.md#carddavauth): the Plimail username and password.
// A password alone cannot satisfy TOTP, required MFA or SSO-only sign-in, so those get a 403.
import type { Database } from '@plimail/core';
import bcrypt from 'bcryptjs';
import type { Context } from 'hono';
import type { AppEnv } from '../env.ts';
import type { WindowLimiter } from './limiter.ts';

export const REALM = 'Basic realm="Plimail CardDAV"';
/** Requests one IP may send per window: a sync is dozens of requests. */
export const CARDDAV_MAX_REQUESTS = 500;

const SETTING_KEYS = [
  'internal_auth_disabled',
  'mfa_enforcement',
  'auth_max_attempts',
  'auth_window_minutes',
];

export type DavPolicy = {
  passwordLoginDisabled: boolean;
  mfaRequired: boolean;
  /** The login budget, shared with the sign-in routes' defaults. */
  maxAttempts: number;
  windowMs: number;
};

export async function readPolicy(db: Database): Promise<DavPolicy> {
  const rows = await db
    .selectFrom('system_settings')
    .select(['key', 'value'])
    .where('key', 'in', SETTING_KEYS)
    .execute();
  const s = new Map(rows.map((r) => [r.key, r.value]));
  const attempts = Number(s.get('auth_max_attempts'));
  const minutes = Number(s.get('auth_window_minutes'));
  return {
    passwordLoginDisabled: s.get('internal_auth_disabled') === 'true',
    mfaRequired: s.get('mfa_enforcement') === 'required',
    maxAttempts: Number.isInteger(attempts) && attempts >= 1 && attempts <= 100 ? attempts : 10,
    windowMs: (Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440 ? minutes : 15) * 60 * 1000,
  };
}

let dummyHash: Promise<string> | null = null;
/** A valid hash to compare against when the user does not exist, so the answer time is the same. */
const dummy = (): Promise<string> => {
  dummyHash ??= bcrypt.hash('plimail-timing-equalizer', 12);
  return dummyHash;
};

async function safeCompare(password: string, hash: string): Promise<boolean> {
  try {
    return await bcrypt.compare(password, hash);
  } catch {
    return false;
  }
}

/** The client address: the Nth `X-Forwarded-For` entry from the right when we run behind N proxies. */
export function clientIp(c: Context<AppEnv>): string {
  const { config } = c.get('deps');
  const hops = (config as { trustProxyHops?: number }).trustProxyHops ?? (config.trustProxy ? 1 : 0);
  if (hops > 0) {
    const entries = (c.req.header('x-forwarded-for') ?? '')
      .split(',')
      .map((e) => e.trim())
      .filter(Boolean);
    const picked = entries[Math.max(0, entries.length - hops)];
    if (picked) return picked;
  }
  const socket = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming
    ?.socket;
  return socket?.remoteAddress ?? 'unknown';
}

const challenge = (c: Context<AppEnv>) => c.body(null, 401, { 'WWW-Authenticate': REALM });
const refuse = (c: Context<AppEnv>, reason: string) => c.text(reason, 403);
const tooMany = (c: Context<AppEnv>, resetMs: number) =>
  c.body(null, 429, { 'Retry-After': String(Math.ceil(resetMs / 1000)) });

export type DavAuthState = { ceiling: WindowLimiter; logins: WindowLimiter };

/** The authenticated user's id, or the response that refuses the request. */
export async function authenticate(c: Context<AppEnv>, state: DavAuthState): Promise<string | Response> {
  const { db, log } = c.get('deps');
  const ip = clientIp(c);
  const policy = await readPolicy(db);

  const ceiling = state.ceiling.consume(ip, CARDDAV_MAX_REQUESTS, policy.windowMs);
  if (ceiling.limited) return tooMany(c, ceiling.resetMs);

  const header = c.req.header('authorization') ?? '';
  if (!/^Basic /i.test(header)) return challenge(c);
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon < 0) return challenge(c);
  const username = decoded.slice(0, colon);
  const password = decoded.slice(colon + 1);

  // Before the password: a server that takes no passwords must not say whether one is right.
  if (policy.passwordLoginDisabled) {
    return refuse(
      c,
      'Password sign-in is turned off on this server (it signs in through SSO), so CardDAV is not available.',
    );
  }
  const user = await db
    .selectFrom('users')
    .select(['id', 'password_hash', 'totp_enabled'])
    .where('username', '=', username)
    .executeTakeFirst();

  // A slot of the login budget is taken before the password is checked, so concurrent guesses cannot
  // overshoot it; only a wrong password keeps it, so a syncing client never uses the budget up.
  const key = `auth:${ip}`;
  const login = state.logins.consume(key, policy.maxAttempts, policy.windowMs);
  if (login.limited) {
    // Handing the slot back in the window's last seconds could uncount a guess of the next window.
    if (login.resetMs > 2000) state.logins.release(key);
    return tooMany(c, login.resetMs);
  }
  const fail = () => {
    log.warn({ event: 'carddav_auth_fail', username: username || null, ip }, 'carddav_auth_fail');
    return challenge(c);
  };
  if (!user?.password_hash) {
    await safeCompare(password, await dummy());
    return fail();
  }
  if (!(await safeCompare(password, user.password_hash))) return fail();
  state.logins.release(key);
  if (user.totp_enabled) {
    return refuse(c, 'Two-factor authentication is enabled. CardDAV requires an app-specific password.');
  }
  if (policy.mfaRequired) {
    return refuse(
      c,
      'Two-factor authentication is required on this server. CardDAV requires an app-specific password.',
    );
  }
  return user.id;
}
