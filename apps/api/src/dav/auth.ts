// HTTP Basic for CardDAV (specs/api/contacts.md#carddavauth): the Plimail username and password,
// checked with the same pieces as the web sign-in (auth/http.ts, auth/limits.ts, auth/password.ts), so
// both doors share one login budget. A password alone cannot satisfy TOTP, required MFA or SSO-only
// sign-in, so those get a 403.
import type { Context } from 'hono';
import { logAuthEvent } from '../auth/events.ts';
import { clientIp, signInBudgetHit } from '../auth/http.ts';
import { consumeLoginAttempt, rateLimitAddress } from '../auth/limits.ts';
import { mfaRequiredOf } from '../auth/mfaPolicy.ts';
import { equalizeTiming, verifyPassword } from '../auth/password.ts';
import { passwordLoginDisabled, signInBudget } from '../auth/settings.ts';
import type { AppEnv } from '../env.ts';

export const REALM = 'Basic realm="Plimail CardDAV"';
/** Requests one address may send per window: a sync is dozens of requests. */
export const CARDDAV_MAX_REQUESTS = 500;

const challenge = (c: Context<AppEnv>) => c.body(null, 401, { 'WWW-Authenticate': REALM });
const refuse = (c: Context<AppEnv>, reason: string) => c.text(reason, 403);
const tooMany = (c: Context<AppEnv>, resetMs: number) =>
  c.body(null, 429, { 'Retry-After': String(Math.max(1, Math.ceil(resetMs / 1000))) });

/** The authenticated user's id, or the response that refuses the request. */
export async function authenticate(c: Context<AppEnv>): Promise<string | Response> {
  const { db, log, auth } = c.get('deps');
  const ip = clientIp(c);

  const { windowMs } = await signInBudget(db);
  const ceiling = auth.limiter.consume(`carddav:${rateLimitAddress(ip)}`, CARDDAV_MAX_REQUESTS, windowMs);
  if (ceiling.limited) return tooMany(c, ceiling.resetMs);

  const header = c.req.header('authorization') ?? '';
  if (!/^Basic /i.test(header)) return challenge(c);
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon < 0) return challenge(c);
  const username = decoded.slice(0, colon).toLowerCase().trim();
  const password = decoded.slice(colon + 1);

  // Before the password: a server that takes no passwords must not say whether one is right.
  if (await passwordLoginDisabled(db)) {
    return refuse(
      c,
      'Password sign-in is turned off on this server (it signs in through SSO), so CardDAV is not available.',
    );
  }

  // Slots are taken before the password is checked, so concurrent guesses cannot overshoot; a right
  // password hands them back, so a syncing client never uses the budget up.
  const budget = await signInBudgetHit(c);
  if (budget instanceof Response) return tooMany(c, retryMs(budget));
  const attempt = consumeLoginAttempt(auth.limiter, username, ip);
  if (attempt.limited) {
    budget.release();
    return tooMany(c, attempt.resetMs);
  }

  const user = await db
    .selectFrom('users')
    .select(['id', 'username', 'password_hash', 'totp_enabled'])
    .where('username', '=', username)
    .executeTakeFirst();
  const fail = () => {
    void logAuthEvent(db, log, 'carddav_auth_fail', {
      username: user?.username ?? (username || null),
      userId: user?.id,
      ip,
      success: false,
    });
    return challenge(c);
  };
  if (!user?.password_hash) {
    await equalizeTiming(password);
    return fail();
  }
  if (!(await verifyPassword(password, user.password_hash))) return fail();
  attempt.succeeded();
  budget.release();

  if (user.totp_enabled) {
    return refuse(c, 'Two-factor authentication is enabled. CardDAV requires an app-specific password.');
  }
  if (await mfaRequiredOf(db, user.id)) {
    return refuse(
      c,
      'Two-factor authentication is required on this server. CardDAV requires an app-specific password.',
    );
  }
  return user.id;
}

/** Milliseconds a 429 from `signInBudgetHit` asks the client to wait. */
function retryMs(res: Response): number {
  return Number(res.headers.get('retry-after') ?? '1') * 1000;
}
