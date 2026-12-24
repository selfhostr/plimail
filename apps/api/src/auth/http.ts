// Request helpers shared by the auth, totp, passkeys and admin routes: client address, the user
// object of every sign-in, trusted-device cookie, 429 answers.
import { createHash, randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import { clientAddress } from '../clientAddress.ts';
import type { AppEnv } from '../env.ts';
import { requestIsSecure } from '../middleware.ts';
import { readCookie } from '../session.ts';
import { logAuthEvent } from './events.ts';
import { rateLimitAddress } from './limits.ts';
import { markReauthenticated } from './sessionEpoch.ts';
import { deviceTrustMs, readSetting, signInBudget } from './settings.ts';

type Ctx = Context<AppEnv>;

/** The client address (clientAddress.ts): `X-Forwarded-For` read from the right past `TRUST_PROXY_HOPS`. */
export const clientIp = (c: Ctx): string => clientAddress(c);

/** The longest User-Agent kept on a session (auth.sessions). */
export const SIGN_IN_UA_MAX = 512;

export type UserRow = {
  id: string;
  username: string;
  display_name: string | null;
  avatar: string | null;
  avatar_color: number | null;
  is_admin: boolean;
  totp_enabled: boolean;
};

export const USER_COLUMNS = [
  'id',
  'username',
  'display_name',
  'avatar',
  'avatar_color',
  'is_admin',
  'totp_enabled',
] as const;

/** The `user` object of every completed sign-in. */
export function authUser(u: UserRow) {
  return {
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    avatar: u.avatar,
    ...(u.avatar_color === null ? {} : { avatarColor: u.avatar_color }),
    isAdmin: u.is_admin,
    totpEnabled: u.totp_enabled,
  };
}

/**
 * A completed sign-in: new session id (no fixation), the signed-in fields with `epoch` (auth/sessionEpoch.ts)
 * and the time of this authentication, the user's mail accounts started, the event logged. Returns the
 * `{ user }` body. `epoch` is the one read with the credential that was just checked (the same SELECT as
 * the password hash or the passkey's user, or the pending sign-in's for a second factor), never re-read
 * here: a password change committed meanwhile must leave this session revoked. `reauthenticated: false`
 * (QR sign-in) leaves `reauthAt` unset, so the sensitive changes of `requireReauth` still ask for the password.
 */
export async function completeSignIn(
  c: Ctx,
  user: UserRow,
  event: 'login_success' | 'totp_success' | null,
  epoch: number,
  opts: { reauthenticated?: boolean } = {},
) {
  const { db, log, auth } = c.get('deps');
  const session = c.get('session');
  session.regenerate();
  session.data.userId = user.id;
  session.data.username = user.username;
  session.data.isAdmin = user.is_admin;
  session.data.sessionEpoch = epoch;
  // What auth.sessions shows of this sign-in, to tell one's sessions apart.
  session.data.signInIp = clientIp(c).slice(0, 45) || null;
  session.data.signInUserAgent = c.req.header('user-agent')?.slice(0, SIGN_IN_UA_MAX) || null;
  // A sign-in where no credential was typed in this browser (QR approval) is not a fresh re-authentication.
  if (opts.reauthenticated !== false) markReauthenticated(session.data, auth.now());
  auth.mail.connectUser(user.id);
  if (event) {
    void logAuthEvent(db, log, event, {
      username: user.username,
      userId: user.id,
      ip: clientIp(c),
      success: true,
    });
  }
  return { user: authUser(user) };
}

/** 429 with `Retry-After` in whole seconds (at least 1). */
export function tooMany(c: Ctx, resetMs: number, body: Record<string, unknown>) {
  c.header('Retry-After', String(Math.max(1, Math.ceil(resetMs / 1000))));
  return c.json(body, 429);
}

export const TOO_MANY = 'Too many attempts. Please try again later.';

// ── Trusted devices (specs/api/auth.md#trusted-devices-migration-0020) ────────

export const DEVICE_COOKIE = 'mf_td';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

function deviceCookie(c: Ctx, value: string, maxAgeSeconds: number | null): string {
  const secure = requestIsSecure(c, c.get('deps').config.trustProxy);
  const parts = [`${DEVICE_COOKIE}=${value}`, 'Path=/'];
  if (maxAgeSeconds === null) parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  else {
    parts.push(`Max-Age=${maxAgeSeconds}`);
    parts.push(`Expires=${new Date(c.get('deps').auth.now() + maxAgeSeconds * 1000).toUTCString()}`);
  }
  parts.push('HttpOnly');
  if (secure) parts.push('Secure');
  parts.push('SameSite=Lax');
  return parts.join('; ');
}

export function clearDeviceCookie(c: Ctx): void {
  c.header('Set-Cookie', deviceCookie(c, '', null), { append: true });
}

export function deviceToken(c: Ctx): string | null {
  return readCookie(c.req.header('cookie'), DEVICE_COOKIE);
}

/** Remembers this browser after a second factor, unless the setting is `never`. Failures are logged only. */
export async function rememberDevice(c: Ctx, userId: string): Promise<void> {
  const { db, log, auth } = c.get('deps');
  try {
    const trustMs = deviceTrustMs(await readSetting(db, 'mfa_device_trust'));
    if (trustMs === 0) return;
    const token = randomBytes(32).toString('hex');
    await db
      .insertInto('trusted_devices')
      .values({ user_id: userId, token_hash: sha256(token), expires_at: new Date(auth.now() + trustMs) })
      .execute();
    c.header('Set-Cookie', deviceCookie(c, token, Math.floor(trustMs / 1000)), { append: true });
  } catch (err) {
    log.error({ err }, 'remembering the device failed');
  }
}

/** How long a completed sign-in keeps its address familiar to the account (familiarSignIn). */
export const FAMILIAR_ADDRESS_MS = 30 * 24 * 3_600_000;

/**
 * Whether a sign-in comes from somewhere the account already knows: a browser it still trusts (`mf_td`), or an
 * address with a completed sign-in in the last 30 days. Read only while the account-wide limit is reached, so
 * that someone who knows nothing but the username cannot lock the owner out from their usual places.
 */
export async function familiarSignIn(c: Ctx, username: string, ip: string): Promise<boolean> {
  const { db, auth } = c.get('deps');
  const user = await db.selectFrom('users').select('id').where('username', '=', username).executeTakeFirst();
  if (!user) return false;
  const now = auth.now();
  const token = deviceToken(c);
  if (token) {
    const device = await db
      .selectFrom('trusted_devices')
      .select('id')
      .where('user_id', '=', user.id)
      .where('token_hash', '=', sha256(token))
      .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', new Date(now))]))
      .executeTakeFirst();
    if (device) return true;
  }
  const address = ip.slice(0, 45);
  if (!address) return false;
  const seen = await db
    .selectFrom('auth_events')
    .select('id')
    .where('user_id', '=', user.id)
    .where('ip', '=', address)
    .where('success', '=', true)
    .where('event_type', 'in', ['login_success', 'totp_success', 'oauth_success'])
    .where('created_at', '>', new Date(now - FAMILIAR_ADDRESS_MS))
    .limit(1)
    .executeTakeFirst();
  return Boolean(seen);
}

/**
 * True when the browser's `mf_td` cookie is a device of this user still trusted under the current
 * setting (lowering the duration shortens existing trust; `never` disables it). Marks it used.
 */
export async function trustedDevice(c: Ctx, userId: string, trustMs: number): Promise<boolean> {
  const token = deviceToken(c);
  if (!token || trustMs === 0) return false;
  const { db, auth } = c.get('deps');
  const row = await db
    .selectFrom('trusted_devices')
    .select('id')
    .where('user_id', '=', userId)
    .where('token_hash', '=', sha256(token))
    .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', new Date(auth.now()))]))
    .where('created_at', '>', new Date(auth.now() - trustMs))
    .executeTakeFirst();
  if (!row) return false;
  await db
    .updateTable('trusted_devices')
    .set({ last_used_at: new Date() })
    .where('id', '=', row.id)
    .execute();
  return true;
}

export async function forgetDevice(c: Ctx, userId: string): Promise<void> {
  const token = deviceToken(c);
  if (!token) return;
  const { db, log } = c.get('deps');
  await db
    .deleteFrom('trusted_devices')
    .where('user_id', '=', userId)
    .where('token_hash', '=', sha256(token))
    .execute()
    .catch((err) => log.error({ err }, 'forgetting the trusted device failed'));
}

/** Forgets every browser the user trusted but the one of this request (an app holds none). */
export async function forgetOtherDevices(c: Ctx, userId: string): Promise<void> {
  const token = deviceToken(c);
  let q = c.get('deps').db.deleteFrom('trusted_devices').where('user_id', '=', userId);
  if (token) q = q.where('token_hash', '<>', sha256(token));
  await q.execute();
}

export { sha256 };

// ── Sign-in budget (per client address) ────────────────────────────────────

export type Budget = { release(): void };

/**
 * Counts one hit on the address's sign-in budget (`auth_max_attempts` per `auth_window_minutes`).
 * Returns the 429 to answer, or a handle whose `release()` gives the hit back after a success.
 */
export async function signInBudgetHit(
  c: Ctx,
  limitedBody: Record<string, unknown> = { error: TOO_MANY },
): Promise<Response | Budget> {
  const { db, auth } = c.get('deps');
  const key = `auth:${rateLimitAddress(clientIp(c))}`;
  const { max, windowMs } = await signInBudget(db);
  const r = auth.limiter.consume(key, max, windowMs);
  if (r.limited) return tooMany(c, r.resetMs, limitedBody);
  return { release: () => auth.limiter.release(key) };
}
