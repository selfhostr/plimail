// Sign-in, session, second factor at sign-in, profile, preferences, password, push
// (specs/api/auth.md). Bodies are read loosely (`loose`) and checked here, in the order and with the
// messages of the spec: the sign-in budget must count a request before its body is looked at.
import { createHash, createHmac, randomBytes, randomInt } from 'node:crypto';
import { authRoutes } from '@plimail/contract';
import type { Database } from '@plimail/core';
import { PushStore } from '@plimail/push';
import { smtpDisabled } from '@plimail/smtp';
import { sql } from 'kysely';
import { notifyAccessEnded, removePasskeys } from '../auth/accessEnded.ts';
import { adminConfirmedUntil } from '../auth/adminConfirmation.ts';
import { BcryptBusyError } from '../auth/bcryptPool.ts';
import { keepRequestToken, moveDeviceEpoch } from '../auth/deviceTokens.ts';
import { logAuthEvent } from '../auth/events.ts';
import {
  authUser,
  clearDeviceCookie,
  clientIp,
  completeSignIn,
  forgetDevice,
  forgetTrustedDevices,
  reauthAttempt,
  rememberDevice,
  sessionKey,
  signInAttempt,
  signInBudgetHit,
  TOO_MANY,
  tooMany,
  trustedDevice,
  USER_COLUMNS,
} from '../auth/http.ts';
import {
  consumePinAttempt,
  EMAIL_CODE_SEND_LIMIT,
  RECOVERY_EMAIL_LINK_LIMIT,
  RESET_LINK_LIMIT,
  SECOND_FACTOR_LIMIT,
} from '../auth/limits.ts';
import { SystemEmailNotConfigured } from '../auth/mailer.ts';
import { mfaRequiredOf } from '../auth/mfaPolicy.ts';
import { logMeansSet } from '../auth/newMeans.ts';
import {
  equalizeTiming,
  hashPassword,
  looksLikeEmail,
  normalizeUsername,
  PIN_COST,
  passwordProblem,
  verifyPassword,
} from '../auth/password.ts';
import { effectivePreferences, normalizePreferencesPatch } from '../auth/preferences.ts';
import {
  normalizeRecoveryCode,
  recoveryCodesStatus,
  recoveryKey,
  replaceRecoveryCodes,
  useRecoveryCode,
} from '../auth/recoveryCodes.ts';
import {
  dropPendingRecoveryEmail,
  findRecoveryChange,
  newRecoveryToken,
  pendingRecoveryEmail,
  RECOVERY_CONFIRM_PATH,
  RECOVERY_LINK_MS,
  RECOVERY_TOKEN_RE,
  recoveryPage,
  storePendingRecoveryEmail,
  takeRecoveryChange,
} from '../auth/recoveryEmail.ts';
import { reviewNotice, securityNotice } from '../auth/securityNotice.ts';
import {
  bumpSessionEpoch,
  markReauthenticated,
  reauthenticatedRecently,
  sessionEpochSql,
} from '../auth/sessionEpoch.ts';
import { deviceTrustMs, passwordLoginDisabled, readSetting, readSettings } from '../auth/settings.ts';
import { hasNoUser } from '../auth/setupCode.ts';
import {
  decryptTotpSecret,
  encryptTotpSecret,
  normalizeCode,
  setTotpLastStep,
  totpSetup,
  totpStep,
  useTotpCode,
} from '../auth/totp.ts';
import { background } from '../background.ts';
import { tellProfile } from '../chat/profile.ts';
import { retimeScheduler, syncIntervalChanged } from '../mail/syncInterval.ts';
import { cookieIsSecure } from '../middleware.ts';
import type { Api } from '../route.ts';
import { clearSessionCookie } from '../session.ts';
import { requestLanguage } from '../systemMail/language.ts';
import {
  pageTexts,
  recoveryChangedMail,
  recoveryConfirmMail,
  resetMail,
  signInCodeMail,
} from '../systemMail/mails.ts';
import { byId, type Ctx, loose, sendingOff, str } from './helpers.ts';
import { pushDevicesOf, pushSignIn } from './push.ts';
import { dropFromBundle, endBundle, lockBundle } from './sessionBundle.ts';

export const SECOND_FACTOR_MS = 5 * 60 * 1000;
export const EMAIL_CODE_MS = 10 * 60 * 1000;
const SETUP_MS = 10 * 60 * 1000;
const RESET_LINK_MS = 60 * 60 * 1000;
const LOCK_PIN_RE = /^\d{4,6}$/;
/** Where the PIN's length is kept: `users.preferences`, no column of its own. Only the hash proves a PIN. */
const PIN_LENGTH_KEY = 'lockPinLength';
function storedPinLength(preferences: unknown): number | null {
  const v =
    preferences && typeof preferences === 'object'
      ? (preferences as Record<string, unknown>)[PIN_LENGTH_KEY]
      : null;
  return typeof v === 'number' && Number.isInteger(v) && v >= 4 && v <= 6 ? v : null;
}
/**
 * What `auth.me` says of the PIN set now: another PIN, another text (the stored hash has its own salt). A native app
 * compares it with the one it knew, and drops the check of the old PIN it keeps for when there is no network. Keyed, so
 * that it tells nothing of the hash.
 */
const pinVersion = (userId: string, hash: string, key: string) =>
  createHmac('sha256', key).update(`lock-pin-version:v1:${userId}:${hash}`).digest('hex').slice(0, 16);
const AVATAR_RE = /^data:image\/(jpeg|png|gif|webp);base64,/;
const REGISTRATION_LOCK = 7936352;
const RECOVERY_EMAIL_LOCK = 7936353;
export const RECOVERY_EMAIL_TAKEN = 'This recovery email is already used by another account.';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** `jdoe@example.com` gives `j**e@example.com`. */
export function maskEmail(email: string): string {
  const at = email.indexOf('@');
  if (at < 0) return email;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const masked =
    local.length <= 2
      ? `${local[0] ?? ''}*`
      : `${local[0]}${'*'.repeat(Math.min(local.length - 2, 4))}${local[local.length - 1]}`;
  return `${masked}@${domain}`;
}

/** The page of a link that no longer works: in the browser's language, since nothing says whose link it was. */
async function invalidLink(c: Ctx) {
  const lang = await requestLanguage(c, null);
  const { title, text } = pageTexts(lang).invalid;
  return c.html(recoveryPage(lang, title, text), 400);
}

class Refusal extends Error {
  readonly status: 403 | 409;
  readonly code: string | undefined;
  constructor(status: 403 | 409, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function selectUser(c: Ctx, userId: string) {
  return c
    .get('deps')
    .db.selectFrom('users')
    .select([
      ...USER_COLUMNS,
      'totp_secret',
      'recovery_email',
      'password_hash',
      sessionEpochSql.as('session_epoch'),
    ])
    .where('id', '=', userId)
    .executeTakeFirst();
}

/**
 * The epoch a second factor completes under: the one read with the password hash at login, so a
 * password changed in between leaves this sign-in revoked. A pending sign-in from before the field
 * (a deploy in the middle of it) falls back to the current one.
 */
function pendingEpoch(c: Ctx, user: { session_epoch: number }): number {
  const e = c.get('session').data.pendingSessionEpoch;
  return typeof e === 'number' ? e : user.session_epoch;
}

/** Six digits, stored as SHA-256 for 10 minutes after the user's unused codes are dropped, then mailed. */
export async function sendEmailCode(c: Ctx, userId: string, to: string): Promise<void> {
  const { db, auth } = c.get('deps');
  const code = String(randomInt(100000, 1000000));
  await db
    .deleteFrom('email_otp_tokens')
    .where('user_id', '=', userId)
    .where('used_at', 'is', null)
    .execute();
  await db
    .insertInto('email_otp_tokens')
    .values({ user_id: userId, code_hash: sha256(code), expires_at: new Date(auth.now() + EMAIL_CODE_MS) })
    .execute();
  await auth.mailer.send({ to, ...signInCodeMail(await requestLanguage(c, userId), code) });
}

/** Marks the user's newest unused, unexpired email code with this value as used; false when there is none. */
export async function useEmailCode(db: Database, userId: string, code: string): Promise<boolean> {
  const used = await db
    .updateTable('email_otp_tokens')
    .set({ used_at: sql`NOW()` })
    .where(
      'id',
      '=',
      db
        .selectFrom('email_otp_tokens')
        .select('id')
        .where('user_id', '=', userId)
        .where('code_hash', '=', sha256(code.trim()))
        .where('used_at', 'is', null)
        .where('expires_at', '>', sql<Date>`NOW()`)
        .orderBy('created_at', 'desc')
        .limit(1),
    )
    .where('used_at', 'is', null)
    .returning('id')
    .executeTakeFirst();
  return !!used;
}

/** The pending sign-in of the session, or the 400 to answer. Clears an expired one. */
function pendingSignIn(
  c: Ctx,
  opts: { enrollment: boolean; clearOnTimeout: boolean; method?: 'email' },
): { refusal: Response; userId?: undefined } | { refusal?: undefined; userId: string } {
  const session = c.get('session');
  const d = session.data;
  const enrolling = d.pendingMFAEnrollment === true;
  // The email code only answers a sign-in that asked for it (`requiresEmailOTP`): with TOTP on, it would
  // otherwise stand in for the authenticator.
  const wrongMethod = opts.method !== undefined && d.pendingMethod !== opts.method;
  if (typeof d.pendingUserId !== 'string' || enrolling !== opts.enrollment || wrongMethod) {
    return {
      refusal: c.json(
        { error: opts.enrollment ? 'No pending enrollment' : 'No pending authentication' },
        400,
      ),
    };
  }
  if (c.get('deps').auth.now() > Number(d.pendingTOTPExpiry ?? 0)) {
    if (opts.clearOnTimeout) {
      delete d.pendingUserId;
      delete d.pendingTOTPExpiry;
    }
    const error = opts.enrollment
      ? 'Session expired. Please log in again.'
      : 'Authentication timed out. Please log in again.';
    return { refusal: c.json({ error }, 400) };
  }
  return { userId: d.pendingUserId };
}

/** The per-pending-user budget of second factor attempts. */
export function secondFactorHit(c: Ctx, userId: string): Response | null {
  const { limiter } = c.get('deps').auth;
  const r = limiter.consume(`totp:${userId}`, SECOND_FACTOR_LIMIT.max, SECOND_FACTOR_LIMIT.windowMs);
  return r.limited ? tooMany(c, r.resetMs, { error: 'Too many attempts. Please log in again.' }) : null;
}

/**
 * The re-authentication a sensitive change needs: the current password when given (checked as
 * auth.changePassword checks it, same answers), else a sign-in or password check of the last
 * REAUTH_FRESH_MS. Null when it passes; a correct password also counts as a fresh re-authentication.
 * `field` names the body field in the 400 answer; `what` ends the `reauth_required` texts. With
 * `recentSignIn: false` the sign-in does not count, only the password or a confirmation of the last minutes
 * (auth/adminConfirmation.ts): for the changes that give their author a way to confirm anything else afterwards.
 */
export async function requireReauth(
  c: Ctx,
  user: { username: string; hash: string | null },
  given: unknown,
  opts: { field: string; what: string; recentSignIn?: boolean },
): Promise<Response | null> {
  const deps = c.get('deps');
  const session = c.get('session');
  if (given === undefined || given === null || given === '') {
    if (adminConfirmedUntil(c, deps.auth.now()) !== null) return null;
    if (opts.recentSignIn !== false && reauthenticatedRecently(session.data, deps.auth.now())) return null;
    return c.json(
      {
        error: user.hash
          ? `Enter your current password to ${opts.what}.`
          : `Sign out and sign in again, then ${opts.what} within 10 minutes.`,
        code: 'reauth_required',
      },
      403,
    );
  }
  if (typeof given !== 'string' || given.length > 1024) {
    return c.json({ error: `${opts.field} is required` }, 400);
  }
  if (!user.hash) {
    return c.json({ error: 'This account signs in without a password', code: 'no_password' }, 400);
  }
  const attempt = reauthAttempt(c);
  if (attempt.limited) {
    return tooMany(c, attempt.resetMs, {
      error: 'Too many attempts. Try again later.',
      code: 'rate_limited',
    });
  }
  if (!(await verifyPassword(given, user.hash))) {
    return c.json({ error: 'The current password is wrong', code: 'wrong_password' }, 403);
  }
  attempt.succeeded();
  markReauthenticated(session.data, deps.auth.now());
  return null;
}

export function registerAuthRoutes(api: Api): void {
  const R = byId(authRoutes);
  const { deps } = api;

  api.route(loose(R['auth.register']), async (c, { body }) => {
    const budget = await signInBudgetHit(c);
    if (budget instanceof Response) return budget;
    const { username, password, inviteToken, setupCode } = body;
    if (!username || !password || typeof username !== 'string') {
      return c.json({ error: 'Username and password required' }, 400);
    }
    const problem = passwordProblem(password);
    if (problem) return c.json({ error: problem }, 400);
    const normalized = normalizeUsername(username);
    if ('error' in normalized) return c.json({ error: normalized.error }, 400);
    const invite = typeof inviteToken === 'string' && inviteToken ? inviteToken : null;
    const hash = await hashPassword(password as string);

    let user: Awaited<ReturnType<typeof selectUser>>;
    let firstAccount = false;
    try {
      user = await deps.db.transaction().execute(async (trx) => {
        await sql`SELECT pg_advisory_xact_lock(${REGISTRATION_LOCK})`.execute(trx);
        const { count } = await trx
          .selectFrom('users')
          .select((eb) => eb.fn.countAll<string>().as('count'))
          .executeTakeFirstOrThrow();
        const first = Number(count) === 0;
        // The first account administers the server: only someone who can read its log takes it.
        if (first && deps.auth.setupCode && !deps.auth.setupCode.matches(setupCode)) {
          // A server emptied since it started has a code nobody was told.
          deps.auth.setupCode.tell(deps.log);
          throw setupCode
            ? new Refusal(403, 'This setup code is not right.', 'setup_code_wrong')
            : new Refusal(403, 'Enter the setup code written in the server log.', 'setup_code_required');
        }
        if (!first) {
          const s = await readSettings(trx, ['registration_open', 'internal_auth_disabled']);
          if (s.internal_auth_disabled === 'true') {
            throw new Refusal(
              403,
              'Password-based registration is disabled. Please sign in with your SSO provider.',
            );
          }
          if (s.registration_open !== 'true' && !invite) {
            throw new Refusal(403, 'Registration is currently by invitation only.');
          }
          if (invite) {
            const row = await trx
              .selectFrom('invites')
              .select('id')
              .where('token', '=', invite)
              .where('used_at', 'is', null)
              .where('expires_at', '>', sql<Date>`NOW()`)
              .forUpdate()
              .executeTakeFirst();
            if (!row) throw new Refusal(403, 'Invalid or expired invite link.');
          }
        }
        const created = await trx
          .insertInto('users')
          .values({ username: normalized.username, password_hash: hash, is_admin: first, ai_enabled: true })
          .returning('id')
          .executeTakeFirstOrThrow();
        if (first) {
          firstAccount = true;
          await trx
            .insertInto('system_settings')
            .values({ key: 'registration_open', value: 'false', updated_at: sql`NOW()` })
            .onConflict((oc) => oc.column('key').doUpdateSet({ value: 'false', updated_at: sql`NOW()` }))
            .execute();
          // An emptied database may keep password sign-in off, and this account has only a password.
          await trx
            .updateTable('system_settings')
            .set({ value: 'false', updated_at: sql`NOW()` })
            .where('key', '=', 'internal_auth_disabled')
            .execute();
        }
        if (invite) {
          const used = await trx
            .updateTable('invites')
            .set({ used_by: created.id, used_at: sql`NOW()` })
            .where('token', '=', invite)
            .returning('email')
            .executeTakeFirst();
          if (used?.email) {
            const applied = await applyRecoveryEmail(trx, created.id, used.email.toLowerCase().trim());
            // The account is still made; it only goes without a recovery address another account holds.
            if (applied === 'taken')
              deps.log.warn('invite email is another account recovery email, not copied');
          }
        }
        return trx
          .selectFrom('users')
          .select([
            ...USER_COLUMNS,
            'totp_secret',
            'recovery_email',
            'password_hash',
            sessionEpochSql.as('session_epoch'),
          ])
          .where('id', '=', created.id)
          .executeTakeFirst();
      });
    } catch (err) {
      if (err instanceof Refusal) {
        return c.json({ error: err.message, ...(err.code && { code: err.code }) }, err.status);
      }
      if ((err as { code?: string }).code === '23505')
        return c.json({ error: 'Username already taken' }, 409);
      deps.log.error({ err }, 'registration failed');
      return c.json({ error: 'Registration failed' }, 500);
    }
    if (!user) return c.json({ error: 'Registration failed' }, 500);
    if (firstAccount) deps.auth.setupCode?.used();
    return c.json(
      await completeSignIn(
        c,
        { ...user, display_name: null, avatar: null, totp_enabled: false },
        null,
        user.session_epoch,
      ),
    );
  });

  api.route(loose(R['auth.login']), async (c, { body }) => {
    const budget = await signInBudgetHit(c, undefined, body.username);
    if (budget instanceof Response) return budget;
    const { username, password } = body;
    if (!username || !password || typeof username !== 'string' || typeof password !== 'string') {
      return c.json({ error: 'Username and password required' }, 400);
    }
    const ip = clientIp(c);
    try {
      if (await passwordLoginDisabled(deps.db)) {
        return c.json({ error: 'Password login is disabled. Please sign in with your SSO provider.' }, 403);
      }
      const name = username.toLowerCase().trim();
      const attempt = await signInAttempt(c, name, ip);
      if (attempt.limited) return tooMany(c, attempt.resetMs, { error: TOO_MANY });

      const user = await deps.db
        .selectFrom('users')
        // The epoch is read with the hash: a password change committed while bcrypt runs revokes this.
        .select([...USER_COLUMNS, 'password_hash', 'recovery_email', sessionEpochSql.as('session_epoch')])
        .where('username', '=', name)
        .executeTakeFirst();
      const fail = (error: string) => {
        void logAuthEvent(deps.db, deps.log, 'login_fail', {
          username: user?.username ?? name,
          userId: user?.id,
          ip,
          success: false,
        });
        return c.json({ error }, 401);
      };
      if (!user) {
        await equalizeTiming(password);
        return fail('Invalid credentials');
      }
      if (!user.password_hash) {
        await equalizeTiming(password);
        // The same answer as a wrong password: a distinct one would tell who has an account.
        return fail('Invalid credentials');
      }
      if (!(await verifyPassword(password, user.password_hash))) return fail('Invalid credentials');

      attempt.succeeded();
      budget.release();
      const session = c.get('session');
      session.regenerate();

      const policy = await readSettings(deps.db, ['mfa_enforcement', 'mfa_device_trust']);
      const trustMs = deviceTrustMs(policy.mfa_device_trust);
      const deviceTrustAvailable = trustMs > 0;
      if (await trustedDevice(c, user.id, trustMs)) {
        return c.json(await completeSignIn(c, user, 'login_success', user.session_epoch));
      }
      const now = deps.auth.now();
      const mfaRequired = await mfaRequiredOf(deps.db, user.id, policy);
      if (user.totp_enabled || mfaRequired) {
        session.data.pendingSessionEpoch = user.session_epoch;
      }
      if (user.totp_enabled) {
        session.data.pendingUserId = user.id;
        session.data.pendingTOTPExpiry = now + SECOND_FACTOR_MS;
        session.data.pendingMethod = 'totp';
        return c.json({ requiresTOTP: true as const, deviceTrustAvailable });
      }
      if (mfaRequired) {
        session.data.pendingUserId = user.id;
        session.data.pendingTOTPExpiry = now + EMAIL_CODE_MS;
        if (user.recovery_email) {
          try {
            await sendEmailCode(c, user.id, user.recovery_email);
            session.data.pendingMethod = 'email';
            return c.json({
              requiresEmailOTP: true as const,
              emailHint: maskEmail(user.recovery_email),
              deviceTrustAvailable,
            });
          } catch (err) {
            // Enrollment here would let a password alone register its own authenticator on the account.
            deps.log.warn({ err }, 'sign-in code not sent, sign-in refused');
            delete session.data.pendingUserId;
            delete session.data.pendingTOTPExpiry;
            delete session.data.pendingSessionEpoch;
            return c.json({ error: 'The sign-in code could not be sent, try again in a few minutes' }, 503);
          }
        }
        session.data.pendingMFAEnrollment = true;
        return c.json({ requiresMFAEnrollment: true as const });
      }
      return c.json(await completeSignIn(c, user, 'login_success', user.session_epoch));
    } catch (err) {
      if (err instanceof BcryptBusyError) throw err; // the error handler answers 429 + Retry-After
      deps.log.error({ err }, 'login failed');
      return c.json({ error: 'Login failed' }, 500);
    }
  });

  api.route(loose(R['auth.totpChallenge']), async (c, { body }) => {
    const budget = await signInBudgetHit(c);
    if (budget instanceof Response) return budget;
    if (!body.code) return c.json({ error: 'Code required' }, 400);
    const pending = pendingSignIn(c, { enrollment: false, clearOnTimeout: true });
    if (pending.refusal) return pending.refusal;
    const limited = secondFactorHit(c, pending.userId);
    if (limited) return limited;

    const ip = clientIp(c);
    const user = await selectUser(c, pending.userId);
    const fail = (error: string) => {
      void logAuthEvent(deps.db, deps.log, 'totp_fail', {
        username: user?.username,
        userId: pending.userId,
        ip,
        success: false,
      });
      return c.json({ error }, 401);
    };
    const secret = user && decryptTotpSecret(user.totp_secret, deps.config.encryptionKey, deps.log);
    if (!user || !secret) return fail('Authentication failed');
    const code = normalizeCode(body.code);
    // A recovery code stands in for the authenticator (specs/api/auth.md#totprecoverycodes): same
    // budgets as a TOTP code (counted above), single use, and never remembers the device.
    const recovery = /^\d{6}$/.test(code) ? null : normalizeRecoveryCode(body.code);
    if (recovery) {
      const key = deps.config.encryptionKey;
      if (!(await useRecoveryCode(deps.db, key, deps.log, user.id, secret, recovery))) {
        void logAuthEvent(deps.db, deps.log, 'recovery_code_fail', {
          username: user.username,
          userId: user.id,
          ip,
          success: false,
        });
        return c.json({ error: 'Invalid code' }, 401);
      }
      const answer = await completeSignIn(c, user, null, pendingEpoch(c, user));
      void logAuthEvent(deps.db, deps.log, 'recovery_code_used', {
        username: user.username,
        userId: user.id,
        ip,
        success: true,
      });
      const { remaining } = await recoveryCodesStatus(deps.db, key, deps.log, user.id, secret);
      budget.release();
      deps.auth.limiter.reset(`totp:${pending.userId}`);
      return c.json({ ...answer, recoveryCodesRemaining: remaining });
    }
    // A code already used (here or by a device sign-in) is refused like a wrong one.
    if (!(await useTotpCode(deps.db, user.id, secret, code, deps.auth.now()))) return fail('Invalid code');

    const answer = await completeSignIn(c, user, 'totp_success', pendingEpoch(c, user));
    if (body.rememberDevice === true) await rememberDevice(c, user.id);
    budget.release();
    deps.auth.limiter.reset(`totp:${pending.userId}`);
    return c.json(answer);
  });

  api.route(R['auth.sendEmailOtp'], async (c) => {
    const budget = await signInBudgetHit(c);
    if (budget instanceof Response) return budget;
    const pending = pendingSignIn(c, { enrollment: false, clearOnTimeout: false, method: 'email' });
    if (pending.refusal) return pending.refusal;
    const off = sendingOff(c);
    if (off) return off;
    const { max, windowMs } = EMAIL_CODE_SEND_LIMIT;
    if (deps.auth.limiter.consume(`otp-send:${pending.userId}`, max, windowMs).limited) {
      return c.json({ error: 'Too many code requests. Please wait before requesting another.' }, 429);
    }
    const user = await selectUser(c, pending.userId);
    if (!user?.recovery_email) return c.json({ error: 'No recovery email configured' }, 400);
    try {
      await sendEmailCode(c, user.id, user.recovery_email);
    } catch (err) {
      deps.log.error({ err }, 'sign-in code not sent');
      return c.json({ error: 'Failed to send verification code. Check system email configuration.' }, 500);
    }
    return c.json({ ok: true as const, emailHint: maskEmail(user.recovery_email) });
  });

  api.route(loose(R['auth.verifyEmailOtp']), async (c, { body }) => {
    const budget = await signInBudgetHit(c);
    if (budget instanceof Response) return budget;
    if (!body.code) return c.json({ error: 'Code required' }, 400);
    const pending = pendingSignIn(c, { enrollment: false, clearOnTimeout: true, method: 'email' });
    if (pending.refusal) return pending.refusal;
    const limited = secondFactorHit(c, pending.userId);
    if (limited) return limited;

    const used = await useEmailCode(deps.db, pending.userId, String(body.code));
    if (!used) {
      void logAuthEvent(deps.db, deps.log, 'totp_fail', {
        userId: pending.userId,
        ip: clientIp(c),
        success: false,
      });
      return c.json({ error: 'Invalid or expired code' }, 401);
    }
    const user = await selectUser(c, pending.userId);
    if (!user) return c.json({ error: 'Authentication failed' }, 401);
    const answer = await completeSignIn(c, user, 'totp_success', pendingEpoch(c, user));
    if (body.rememberDevice === true) await rememberDevice(c, user.id);
    budget.release();
    deps.auth.limiter.reset(`totp:${pending.userId}`);
    return c.json(answer);
  });

  api.route(R['auth.enrollmentSetup'], async (c) => {
    const pending = pendingSignIn(c, { enrollment: true, clearOnTimeout: false });
    if (pending.refusal) return pending.refusal;
    const user = await selectUser(c, pending.userId);
    const setup = await totpSetup(user?.username ?? 'user');
    const d = c.get('session').data;
    d.pendingTOTPSecret = setup.secret;
    d.pendingTOTPSetupExpiry = deps.auth.now() + SETUP_MS;
    return c.json(setup);
  });

  api.route(loose(R['auth.enrollmentEnable']), async (c, { body }) => {
    const budget = await signInBudgetHit(c);
    if (budget instanceof Response) return budget;
    if (!body.code) return c.json({ error: 'Code required' }, 400);
    const pending = pendingSignIn(c, { enrollment: true, clearOnTimeout: false });
    if (pending.refusal) return pending.refusal;
    const d = c.get('session').data;
    const secret = d.pendingTOTPSecret;
    if (typeof secret !== 'string' || deps.auth.now() > Number(d.pendingTOTPSetupExpiry ?? 0)) {
      return c.json({ error: 'Setup session expired. Start over.' }, 400);
    }
    const limited = secondFactorHit(c, pending.userId);
    if (limited) return limited;
    const step = await totpStep(secret, normalizeCode(body.code), deps.auth.now());
    if (step === null) {
      return c.json({ error: 'Invalid code, check your device clock and try again.' }, 400);
    }
    const hmacKey = await recoveryKey(deps.db, deps.config.encryptionKey, deps.log, { create: true });
    if (!hmacKey) throw new Error('TOTP recovery code key missing after creation');
    const recoveryCodes = await deps.db.transaction().execute(async (trx) => {
      // As auth.deviceEnrollmentEnable: locked, so a password change or a second factor turned on elsewhere
      // waits for this or comes first.
      const row = await trx
        .selectFrom('users')
        .select(['username', 'totp_enabled', sessionEpochSql.as('session_epoch')])
        .where('id', '=', pending.userId)
        .forUpdate()
        .executeTakeFirst();
      // A password changed since the first step: whoever held the old one may not enroll an authenticator.
      if (!row || row.session_epoch !== pendingEpoch(c, row)) return 'expired' as const;
      // Never replaces an authenticator the user turned on meanwhile.
      if (row.totp_enabled) return 'on' as const;
      await trx
        .updateTable('users')
        .set({ totp_secret: encryptTotpSecret(secret, deps.config.encryptionKey), totp_enabled: true })
        .where('id', '=', pending.userId)
        .execute();
      // The code just typed cannot sign in again.
      await setTotpLastStep(trx, pending.userId, step);
      await forgetTrustedDevices(trx, pending.userId);
      await logMeansSet(trx, 'totp_enabled', { id: pending.userId, username: row.username, ip: clientIp(c) });
      // Codes of an earlier secret would no longer match anyway; the new set replaces them and the
      // answer shows it this once.
      return replaceRecoveryCodes(trx, hmacKey, pending.userId, secret);
    });
    if (recoveryCodes === 'expired') return c.json({ error: 'Session expired. Please log in again.' }, 400);
    if (recoveryCodes === 'on') {
      return c.json({ error: 'Two-factor authentication is already on. Please log in again.' }, 400);
    }
    const user = await selectUser(c, pending.userId);
    if (!user) return c.json({ error: 'Authentication failed' }, 401);
    const answer = await completeSignIn(c, user, 'totp_success', pendingEpoch(c, user));
    budget.release();
    deps.auth.limiter.reset(`totp:${pending.userId}`);
    securityNotice(c, pending.userId, 'totp_enabled');
    return c.json({ ...answer, recoveryCodes });
  });

  api.route(loose(R['auth.logout']), async (c, { body }) => {
    const session = c.get('session');
    const userId = session.userId;
    const sessionId = session.id;
    if (userId) {
      await forgetDevice(c, userId);
      // The app installs this sign-in registered for push (specs/api/push.md) stop with it.
      const devices = pushDevicesOf(deps);
      const deviceId = (session as { deviceId?: string | null }).deviceId;
      await (deviceId
        ? devices.removeForDeviceToken(userId, deviceId)
        : sessionId
          ? devices.removeForSession(userId, sessionId)
          : Promise.resolve(0)
      ).catch((err) => deps.log.error({ err }, 'removing the app push installs at logout failed'));
      if (typeof body.pushEndpoint === 'string' && body.pushEndpoint) {
        await deps.db
          .deleteFrom('push_subscriptions')
          .where('user_id', '=', userId)
          .where('endpoint', '=', body.pushEndpoint)
          .execute()
          .catch((err) => deps.log.error({ err }, 'removing the push subscription at logout failed'));
      }
    }
    // With a device token, signing out revokes the token (auth/bearer.ts); no cookie is involved.
    const device = session.deviceId !== null;
    session.signOut();
    if (userId && sessionId) session.afterSave.push(() => deps.hub.closeSession(sessionId, 'Unauthorized'));
    if (!device) {
      // The other users signed in on this browser stay signed in (multi-session).
      if (sessionId) dropFromBundle(c, sessionId);
      c.header('Set-Cookie', clearSessionCookie(cookieIsSecure(c, deps.config) === true), {
        append: true,
      });
      clearDeviceCookie(c);
      // Photos, attachments and pictures of mails the browser may keep for up to a year. Its storage is the page's to
      // empty (apps/web/src/app/leave.ts): it knows what to keep. About 0.2 s for 60 MB in Chromium.
      c.header('Clear-Site-Data', '"cache"');
    }
    if (userId) void deps.auth.mail.disconnectUser(userId);
    return c.json({ ok: true as const, endSessionUrl: null });
  });

  api.route(R['auth.me'], async (c) => {
    const session = c.get('session');
    const user = await deps.db
      .selectFrom('users')
      .select([...USER_COLUMNS, 'password_hash', 'lock_pin_hash', 'preferences'])
      .where('id', '=', c.get('userId'))
      .executeTakeFirst();
    if (!user) return c.json({ error: 'Not authenticated' }, 401);
    session.data.isAdmin = user.is_admin;
    return c.json({
      user: {
        ...authUser(user),
        hasPassword: !!user.password_hash,
        hasLockPin: !!user.lock_pin_hash,
        lockPinLength: user.lock_pin_hash ? storedPinLength(user.preferences) : null,
        lockPinVersion: user.lock_pin_hash
          ? pinVersion(user.id, user.lock_pin_hash, deps.config.encryptionKey)
          : null,
        locked: session.data.locked === true,
        createKeys: true,
      },
    });
  });

  api.route(R['auth.lock'], async (c) => {
    const session = c.get('session');
    // The screen lock holds a browser session; a native app locks itself (its token is never stored locked).
    if (session.deviceId) {
      return c.json({ error: 'The screen lock is for browser sessions', code: 'device_session' }, 403);
    }
    session.data.locked = true;
    // Whoever unlocks has typed the PIN, not signed in: the 10-minute grace of `requireReauth` ends here.
    // So does the confirmation of auth/adminConfirmation.ts.
    delete session.data.reauthAt;
    delete session.data.backupConfirmation;
    const id = session.id;
    // After the save: a socket that reconnects at once is then refused as locked.
    if (id) session.afterSave.push(() => deps.hub.closeSession(id, 'Locked'));
    // The lock holds the whole browser: the other users signed in here are locked too (multi-session).
    await lockBundle(c);
    return c.json({ ok: true as const });
  });

  api.route(loose(R['auth.unlock']), async (c, { body }) => {
    const userId = c.get('userId');
    const pin = str(body.pin);
    if (!pin) return c.json({ error: 'PIN required' }, 400);
    const row = await deps.db
      .selectFrom('users')
      .select('lock_pin_hash')
      .where('id', '=', userId)
      .executeTakeFirst();
    if (!row?.lock_pin_hash) return c.json({ error: 'No lock PIN set for this account' }, 400);
    // Counted before the PIN is compared; the last try allowed, when wrong, signs out, and so does one beyond it.
    const attempt = consumePinAttempt(deps.auth.limiter, 'unlock', sessionKey(c));
    if (attempt.limited || !(await verifyPassword(pin, row.lock_pin_hash))) {
      if (attempt.limited || attempt.left === 0) {
        // Everyone signed in on this browser goes, or a switch would step around the lock.
        if (c.get('session').deviceId === null) await endBundle(c);
        c.get('session').signOut();
        return c.json({ error: 'Too many attempts', signedOut: true as const }, 401);
      }
      return c.json({ error: 'Incorrect PIN', attemptsLeft: attempt.left }, 401);
    }
    attempt.succeeded();
    // A PIN set before the length was kept: the one just verified tells it.
    if (LOCK_PIN_RE.test(pin)) {
      await deps.db
        .updateTable('users')
        .set({
          preferences: sql`COALESCE(preferences, '{}'::jsonb) || ${JSON.stringify({ [PIN_LENGTH_KEY]: pin.length })}::jsonb`,
        })
        .where('id', '=', userId)
        .execute();
    }
    // The dedicated path: a plain `locked = false` is not saved over a stored lock.
    // Nor does a request of before the lock, saved after it, make the PIN a sign-in or a confirmation.
    delete c.get('session').data.reauthAt;
    delete c.get('session').data.backupConfirmation;
    c.get('session').unlock();
    return c.json({ ok: true as const });
  });

  /**
   * Whether the PIN may be changed or removed: no PIN yet; the current PIN, when given, right; without it, a
   * full sign-in (password, and the second factor when on) of the last REAUTH_FRESH_MS in this session, so a
   * forgotten PIN is replaced by signing in again. A PIN unlock is not a sign-in: the lock drops `reauthAt`.
   * `null` when there is no PIN; else the 403 or 429 to answer, or `undefined` when it may.
   */
  async function pinChangeRefusal(c: Ctx, given: unknown): Promise<Response | null | undefined> {
    const row = await deps.db
      .selectFrom('users')
      .select('lock_pin_hash')
      .where('id', '=', c.get('userId'))
      .executeTakeFirst();
    if (!row?.lock_pin_hash) return null;
    const pin = str(given);
    if (pin) {
      const attempt = consumePinAttempt(deps.auth.limiter, 'confirm', sessionKey(c));
      if (attempt.limited) {
        return tooMany(c, attempt.resetMs, {
          error: 'Too many attempts. Try again later.',
          code: 'rate_limited',
        });
      }
      if (!(await verifyPassword(pin, row.lock_pin_hash))) {
        return c.json({ error: 'Current PIN is incorrect' }, 403);
      }
      attempt.succeeded();
      return undefined;
    }
    if (reauthenticatedRecently(c.get('session').data, deps.auth.now())) return undefined;
    return c.json(
      { error: 'Enter your current PIN, or sign in again to choose a new one.', code: 'reauth_required' },
      403,
    );
  }

  const logPin = (c: Ctx, type: 'lock_pin_set' | 'lock_pin_removed') =>
    void logAuthEvent(deps.db, deps.log, type, {
      userId: c.get('userId'),
      username: c.get('session').data.username,
      ip: clientIp(c),
      success: true,
    });

  api.route(loose(R['auth.setLockPin']), async (c, { body }) => {
    const userId = c.get('userId');
    const pin = str(body.pin);
    if (!LOCK_PIN_RE.test(pin)) return c.json({ error: 'PIN must be 4 to 6 digits' }, 400);
    const refused = await pinChangeRefusal(c, body.currentPin);
    if (refused) return refused;
    const hash = await hashPassword(pin, PIN_COST);
    await deps.db
      .updateTable('users')
      .set({
        lock_pin_hash: hash,
        preferences: sql`COALESCE(preferences, '{}'::jsonb) || ${JSON.stringify({ [PIN_LENGTH_KEY]: pin.length })}::jsonb`,
      })
      .where('id', '=', userId)
      .execute();
    logPin(c, 'lock_pin_set');
    return c.json({ ok: true as const });
  });

  api.route(loose(R['auth.removeLockPin']), async (c, { body }) => {
    const userId = c.get('userId');
    const refused = await pinChangeRefusal(c, body.currentPin);
    if (refused === null) return c.json({ ok: true as const });
    if (refused) return refused;
    await deps.db
      .updateTable('users')
      .set({
        lock_pin_hash: null,
        preferences: sql`COALESCE(preferences, '{}'::jsonb) - ${PIN_LENGTH_KEY}::text`,
      })
      .where('id', '=', userId)
      .execute();
    logPin(c, 'lock_pin_removed');
    return c.json({ ok: true as const });
  });

  api.route(loose(R['auth.updateProfile']), async (c, { body }) => {
    if (body.displayName === undefined) return c.json({ error: 'Nothing to update' }, 400);
    const name =
      String(body.displayName ?? '')
        .trim()
        .slice(0, 100) || null;
    await deps.db
      .updateTable('users')
      .set({ display_name: name })
      .where('id', '=', c.get('userId'))
      .execute();
    // The chat shows this name: the members of the user's organisation read it again.
    await tellProfile(deps, c.get('userId'));
    return c.json({ ok: true as const, displayName: name });
  });

  api.route(loose(R['auth.uploadAvatar']), async (c, { body }) => {
    const { avatar } = body;
    if (!avatar || typeof avatar !== 'string') return c.json({ error: 'Invalid avatar' }, 400);
    if (!AVATAR_RE.test(avatar)) return c.json({ error: 'Invalid image format' }, 400);
    if (avatar.length > 512 * 1024) return c.json({ error: 'Image too large' }, 400);
    await deps.db.updateTable('users').set({ avatar }).where('id', '=', c.get('userId')).execute();
    return c.json({ ok: true as const });
  });

  api.route(R['auth.deleteAvatar'], async (c) => {
    await deps.db.updateTable('users').set({ avatar: null }).where('id', '=', c.get('userId')).execute();
    return c.json({ ok: true as const });
  });

  api.route(R['auth.registrationStatus'], async (c) => {
    const s = await readSettings(deps.db, ['registration_open', 'internal_auth_disabled']);
    // Asked before every sign-in page: one row at most is read.
    const setup = deps.auth.setupCode !== null && (await hasNoUser(deps.db));
    if (setup) deps.auth.setupCode?.tell(deps.log);
    return c.json({
      // The first account is always accepted, whatever an earlier life of the database left in the setting.
      open: s.registration_open === 'true' || setup,
      internalAuthDisabled: !setup && s.internal_auth_disabled === 'true',
      ...(setup && { setup: true as const }),
    });
  });

  api.route(R['auth.validateInvite'], async (c, { params }) => {
    const row = await deps.db
      .selectFrom('invites')
      .select('email')
      .where('token', '=', params.token)
      .where('used_at', 'is', null)
      .where('expires_at', '>', sql<Date>`NOW()`)
      .executeTakeFirst();
    if (!row) return c.json({ error: 'Invalid or expired invite' }, 404);
    return c.json({ valid: true as const, email: row.email });
  });

  api.route(R['auth.getPreferences'], async (c) => {
    const [row, css] = await Promise.all([
      deps.db.selectFrom('users').select('preferences').where('id', '=', c.get('userId')).executeTakeFirst(),
      readSetting(deps.db, 'custom_css'),
    ]);
    const stored = row?.preferences;
    const prefs = effectivePreferences(
      stored && typeof stored === 'object' && !Array.isArray(stored)
        ? (stored as Record<string, unknown>)
        : {},
    );
    if (css) prefs.customCss = css;
    return c.json(prefs);
  });

  api.route(loose(R['auth.patchPreferences']), async (c, { body }) => {
    const result = normalizePreferencesPatch(body);
    if ('error' in result) return c.json({ error: result.error }, 400);
    const userId = c.get('userId');
    let retime = false;
    if (Object.keys(result.set).length > 0) {
      if ('syncInterval' in result.set) {
        const before = await deps.db
          .selectFrom('users')
          .select(sql<unknown>`preferences->'syncInterval'`.as('v'))
          .where('id', '=', userId)
          .executeTakeFirst();
        retime = syncIntervalChanged(before?.v, result.set.syncInterval);
      }
      await deps.db
        .updateTable('users')
        .set({ preferences: sql`preferences || ${JSON.stringify(result.set)}::jsonb` })
        .where('id', '=', userId)
        .execute();
      // The engine caches the switch per account: the next sync must see the new one.
      if ('categorizationEnabled' in result.set) deps.engine.invalidateCategories(c.get('userId'));
      // What the conversations count and say changes with it: their tabs and apps read them again.
      if ('chatNotifications' in result.set) deps.hub.send(userId, { type: 'chat', kind: 'conversations' });
    }
    // The engine reads syncInterval when it connects an account: connect the user's accounts again so
    // the new interval applies now, as the old backend retimed its pollers. folderSyncInterval is read
    // the same way and only applies on the next connect. Debounced per user: a burst of changes shares one
    // restart, and a user's accounts are never restarted more than once a minute.
    if (retime) retimeScheduler(deps).schedule(userId);
    return c.json({ ok: true as const });
  });

  api.route(loose(R['auth.whitelistAdd']), async (c, { body }) => {
    const { type, value } = body;
    if ((type !== 'address' && type !== 'domain') || typeof value !== 'string' || !value.trim()) {
      return c.json(
        { error: 'type must be "address" or "domain" and value must be a non-empty string' },
        400,
      );
    }
    const v = value.trim().toLowerCase();
    if (type === 'domain') {
      const bare = v.startsWith('.') ? v.slice(1) : v;
      const label = '[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?';
      if (!new RegExp(`^${label}(\\.${label})*\\.[a-z]{2,}$`).test(bare)) {
        return c.json({ error: 'Invalid domain format' }, 400);
      }
    } else if (!looksLikeEmail(v)) {
      return c.json({ error: 'Invalid email address format' }, 400);
    }
    const key = type === 'address' ? 'addresses' : 'domains';
    // One statement, so two adds at once both land (no read-modify-write).
    const list = sql`COALESCE(preferences->'imageWhitelist'->${key}::text, '[]'::jsonb)`;
    const merged = sql`(SELECT COALESCE(jsonb_agg(DISTINCT x), '[]'::jsonb) FROM jsonb_array_elements_text(${list} || to_jsonb(${v}::text)) AS x)`;
    const whitelist = sql`COALESCE(preferences->'imageWhitelist', '{}'::jsonb) || jsonb_build_object(${key}::text, ${merged})`;
    await deps.db
      .updateTable('users')
      .set({
        preferences: sql`COALESCE(preferences, '{}'::jsonb) || jsonb_build_object('imageWhitelist', ${whitelist})`,
      })
      .where('id', '=', c.get('userId'))
      .execute();
    return c.json({ ok: true as const });
  });

  api.route(R['auth.getRecoveryEmail'], async (c) => {
    const row = await deps.db
      .selectFrom('users')
      .select('recovery_email')
      .where('id', '=', c.get('userId'))
      .executeTakeFirst();
    const pendingEmail = await pendingRecoveryEmail(deps.db, c.get('userId'), new Date(deps.auth.now()));
    // `email` stays the active address, the one reset links and sign-in codes go to.
    // Without a system email nothing goes to it: no use asking for one.
    const canSend = (await deps.auth.mailer.configured?.()) ?? true;
    return c.json({ email: row?.recovery_email || null, pendingEmail, canSend });
  });

  api.route(loose(R['auth.updateRecoveryEmail']), async (c, { body }) => {
    if (body.email === undefined) return c.json({ error: 'email required' }, 400);
    const email = body.email ? String(body.email).trim().toLowerCase() || null : null;
    if (email && !looksLikeEmail(email)) return c.json({ error: 'Invalid email address' }, 400);
    const userId = c.get('userId');
    const user = await deps.db
      .selectFrom('users')
      .select(['username', 'recovery_email', 'password_hash'])
      .where('id', '=', userId)
      .executeTakeFirst();
    if (!user) return c.json({ error: 'Not authenticated' }, 401);
    const active = user.recovery_email?.trim().toLowerCase() || null;
    // Pointing reset links elsewhere, or removing them, takes the current password or a confirmation of the
    // last minutes (specs/api/auth.md#authupdaterecoveryemail): a session alone is not enough.
    if (email !== active) {
      const refused = await requireReauth(
        c,
        { username: user.username, hash: user.password_hash },
        body.currentPassword,
        { field: 'currentPassword', what: 'change the recovery email', recentSignIn: false },
      );
      if (refused) return refused;
    }
    if (!email || email === active) {
      // Keeping the active address hands nothing to anyone; removing it was re-authenticated above.
      // Either way a change still waiting for its link is dropped.
      const applied = await deps.db.transaction().execute((trx) => applyRecoveryEmail(trx, userId, email));
      if (applied === 'taken') return c.json({ error: RECOVERY_EMAIL_TAKEN }, 409);
      notifyRecoveryEmailChange(c, applied);
      logRecoveryEmailChange(c, applied);
      return c.json({ ok: true as const });
    }
    // A new address only becomes active from the link mailed to it. Whether another account holds it
    // is not looked at here (no answer or timing tells it): the link fails then.
    const off = sendingOff(c);
    if (off) return off;
    const { max, windowMs } = RECOVERY_EMAIL_LINK_LIMIT;
    const limit = deps.auth.limiter.consume(`recovery-email:${userId}`, max, windowMs);
    if (limit.limited) {
      return tooMany(c, limit.resetMs, { error: 'Too many recovery email changes. Try again later.' });
    }
    const token = newRecoveryToken();
    const link = `${deps.config.appUrl ?? ''}${RECOVERY_CONFIRM_PATH}?token=${token}`;
    try {
      await deps.auth.mailer.send({
        to: email,
        ...recoveryConfirmMail(await requestLanguage(c, userId), link),
      });
    } catch (err) {
      deps.log.error({ err }, 'recovery email confirmation not sent');
      return c.json(
        { error: 'The confirmation email could not be sent. Check the system email configuration.' },
        500,
      );
    }
    // Only once the mail is out: a failed send leaves the earlier link working.
    await storePendingRecoveryEmail(deps.db, {
      userId,
      email,
      previous: active,
      token,
      expiresAt: new Date(deps.auth.now() + RECOVERY_LINK_MS),
    });
    return c.json({ ok: true as const });
  });

  api.route(
    R['auth.recoveryEmailConfirmPage'],
    async (c, { query }) => {
      const token = typeof query.token === 'string' ? query.token.trim() : '';
      const change = RECOVERY_TOKEN_RE.test(token)
        ? await findRecoveryChange(deps.db, token, new Date(deps.auth.now()))
        : undefined;
      if (!change) return invalidLink(c);
      const lang = await requestLanguage(c, change.user_id);
      const { title, text } = pageTexts(lang).confirm;
      return c.html(recoveryPage(lang, title, text(change.email, change.username), { token }));
    },
    { rawBody: true },
  );

  api.route(
    R['auth.confirmRecoveryEmail'],
    async (c, { query }) => {
      const token = typeof query.token === 'string' ? query.token.trim() : '';
      if (!RECOVERY_TOKEN_RE.test(token)) {
        return invalidLink(c);
      }
      const now = new Date(deps.auth.now());
      let outcome: RecoveryEmailChange | 'taken' | 'invalid';
      try {
        outcome = await deps.db.transaction().execute(async (trx) => {
          const change = await takeRecoveryChange(trx, token, now);
          if (!change) return 'invalid' as const;
          const user = await trx
            .selectFrom('users')
            .select('recovery_email')
            .where('id', '=', change.user_id)
            .forUpdate()
            .executeTakeFirst();
          // The address changed another way since the link was sent (an older backend after a rollback).
          const current = user?.recovery_email?.trim().toLowerCase() || null;
          if (!user || current !== (change.previous_email ?? null)) return 'invalid' as const;
          return applyRecoveryEmail(trx, change.user_id, change.email);
        });
      } catch (err) {
        // The unique index on lower(users.recovery_email) caught a holder the check did not see.
        if ((err as { code?: string }).code !== '23505') throw err;
        await deps.db.transaction().execute(async (trx) => void (await takeRecoveryChange(trx, token, now)));
        outcome = 'taken';
      }
      if (outcome === 'invalid') return invalidLink(c);
      if (outcome === 'taken') {
        const lang = await requestLanguage(c, null);
        const { title, text } = pageTexts(lang).taken;
        return c.html(recoveryPage(lang, title, text), 409);
      }
      notifyRecoveryEmailChange(c, outcome);
      logRecoveryEmailChange(c, outcome);
      const lang = await requestLanguage(c, outcome.userId);
      const { title, text } = pageTexts(lang).done;
      return c.html(recoveryPage(lang, title, text(outcome.email ?? '', outcome.username ?? '')));
    },
    { rawBody: true },
  );

  api.route(loose(R['auth.changePassword']), async (c, { body }) => {
    const userId = c.get('userId');
    const { currentPassword, newPassword } = body;
    if (typeof currentPassword !== 'string' || !currentPassword || currentPassword.length > 1024) {
      return c.json({ error: 'currentPassword is required' }, 400);
    }
    const problem = passwordProblem(newPassword);
    if (problem) return c.json({ error: problem }, 400);
    const user = await deps.db
      .selectFrom('users')
      .select(['username', 'password_hash'])
      .where('id', '=', userId)
      .executeTakeFirst();
    if (!user) return c.json({ error: 'Not authenticated' }, 401);
    if (!user.password_hash) {
      return c.json({ error: 'This account signs in without a password', code: 'no_password' }, 400);
    }
    const ip = clientIp(c);
    const attempt = reauthAttempt(c);
    if (attempt.limited) {
      return tooMany(c, attempt.resetMs, {
        error: 'Too many attempts. Try again later.',
        code: 'rate_limited',
      });
    }
    if (!(await verifyPassword(currentPassword, user.password_hash))) {
      void logAuthEvent(deps.db, deps.log, 'password_change_fail', {
        userId,
        username: user.username,
        ip,
        success: false,
      });
      return c.json({ error: 'The current password is wrong', code: 'wrong_password' }, 403);
    }
    attempt.succeeded();
    // pgpKeys: PGP is V1.1, the field is accepted and ignored (specs/api/auth.md, open question 4).
    const hash = await hashPassword(newPassword as string);
    const changed = await deps.db.transaction().execute(async (trx) => {
      const locked = await trx
        .selectFrom('users')
        .select('password_hash')
        .where('id', '=', userId)
        .forUpdate()
        .executeTakeFirst();
      if (locked?.password_hash !== user.password_hash) return false;
      await trx.updateTable('users').set({ password_hash: hash }).where('id', '=', userId).execute();
      await trx.deleteFrom('password_reset_tokens').where('user_id', '=', userId).execute();
      await trx.deleteFrom('email_otp_tokens').where('user_id', '=', userId).execute();
      // A device an intruder had marked as trusted must not keep skipping the second factor.
      await trx.deleteFrom('trusted_devices').where('user_id', '=', userId).execute();
      // An API token an intruder made must not outlive the password change that answers the compromise
      // (as on a reset or an admin password set). A token cannot call this route, so none is in use here.
      await trx.deleteFrom('api_tokens').where('user_id', '=', userId).execute();
      // The passkeys stay: whoever changes the password here knew it. The web shows them and offers to remove them.
      // A recovery address still waiting for its link may be an intruder's: the new password voids it.
      await dropPendingRecoveryEmail(trx, userId);
      const { deviceId, deviceTokenHash } = c.get('session');
      if (deviceId && deviceTokenHash) await keepRequestToken(trx, deviceId, deviceTokenHash);
      const epoch = await bumpSessionEpoch(trx, userId);
      // A device token that made the change moves to the new epoch in the same transaction: no request can see
      // it dead in between (a sign-out sent meanwhile would fail with 401 and leave it valid once moved).
      if (deviceId) await moveDeviceEpoch(trx, deviceId, epoch);
      await logMeansSet(trx, 'password_changed', { id: userId, username: user.username, ip });
      return { epoch };
    });
    if (!changed) return c.json({ error: 'The password changed meanwhile', code: 'password_changed' }, 409);
    // Every other session is revoked by the new epoch; this one moves to it and stays signed in.
    const session = c.get('session');
    session.data.sessionEpoch = changed.epoch;
    markReauthenticated(session.data, deps.auth.now());
    const keep = session.id ?? undefined;
    await deps.sessions.destroyUser(userId, keep);
    deps.hub.closeUser(userId, keep);
    securityNotice(c, userId, 'password_changed');
    return c.json({ ok: true as const });
  });

  api.route(loose(R['auth.forgotPassword']), async (c, { body }) => {
    const budget = await signInBudgetHit(c);
    if (budget instanceof Response) return budget;
    if (await passwordLoginDisabled(deps.db)) {
      return c.json({ error: 'Password login is disabled on this server.' }, 403);
    }
    // The same answer for every address, at once: it says nothing about who has an account.
    const off = sendingOff(c);
    if (off) return off;
    const { email } = body;
    if (!email || typeof email !== 'string') return c.json({ error: 'Email required' }, 400);
    const address = email.trim().toLowerCase();
    if (!looksLikeEmail(address)) return c.json({ error: 'Invalid email address' }, 400);
    // Looked up and mailed after the answer: its timing says nothing about the address either.
    void background(sendResetLink(c, address));
    return c.json({ ok: true as const });
  });

  api.route(loose(R['auth.resetPassword']), async (c, { body }) => {
    const budget = await signInBudgetHit(c);
    if (budget instanceof Response) return budget;
    const { token, password } = body;
    if (!token || typeof token !== 'string') return c.json({ error: 'Token required' }, 400);
    const problem = passwordProblem(password);
    if (problem) return c.json({ error: problem }, 400);
    const ip = clientIp(c);
    try {
      const hash = await hashPassword(password as string);
      const ssoOn = !(await passwordLoginDisabled(deps.db));
      const reset = await deps.db.transaction().execute(async (trx) => {
        const row = await trx
          .deleteFrom('password_reset_tokens')
          .where('token_hash', '=', sha256(token.trim()))
          .where('expires_at', '>', sql<Date>`NOW()`)
          .returning('user_id')
          .executeTakeFirst();
        if (!row) return null;
        const id = row.user_id;
        const user = await trx
          .selectFrom('users')
          .select(['username', 'recovery_email'])
          .where('id', '=', id)
          .forUpdate()
          .executeTakeFirst();
        await trx.updateTable('users').set({ password_hash: hash }).where('id', '=', id).execute();
        await trx.deleteFrom('trusted_devices').where('user_id', '=', id).execute();
        // With password sign-in on, a reset also drops linked identities (V1.1 table, usually empty).
        const unlinked = ssoOn
          ? await trx.deleteFrom('user_identities').where('user_id', '=', id).returning('id').execute()
          : [];
        await trx.deleteFrom('api_tokens').where('user_id', '=', id).execute();
        // Nor a passkey: whoever had the old password may have added one, and it asks for no password.
        const passkeys = await removePasskeys(trx, id);
        await dropPendingRecoveryEmail(trx, id);
        await bumpSessionEpoch(trx, id);
        await logMeansSet(trx, 'password_reset', { id, username: user?.username ?? null, ip });
        return {
          id,
          username: user?.username ?? null,
          recoveryEmail: user?.recovery_email ?? null,
          unlinked: unlinked.length,
          passkeys,
        };
      });
      if (!reset) return c.json({ error: 'Invalid or expired reset link' }, 400);
      await deps.sessions.destroyUser(reset.id);
      deps.hub.closeUser(reset.id);
      reviewNotice(c, reset.id);
      for (let i = 0; i < reset.unlinked; i++) {
        void logAuthEvent(deps.db, deps.log, 'identity_unlinked', {
          userId: reset.id,
          username: reset.username,
          ip,
          success: true,
        });
      }
      notifyAccessEnded(c, { ...reset, why: 'reset' });
      budget.release();
      return c.json({ ok: true as const });
    } catch (err) {
      deps.log.error({ err }, 'reset-password failed');
      return c.json({ error: 'Failed to reset password' }, 500);
    }
  });

  api.route(R['auth.pushVapidKey'], (c) => {
    const key = deps.config.vapidPublicKey;
    if (!key) return c.json({ error: 'Push notifications are not configured on this server.' }, 503);
    return c.json({ publicKey: key });
  });

  api.route(loose(R['auth.pushSubscribe']), async (c, { body }) => {
    const { endpoint } = body;
    const keys = (body.keys ?? {}) as Record<string, unknown>;
    if (
      !endpoint ||
      typeof endpoint !== 'string' ||
      !keys.p256dh ||
      typeof keys.p256dh !== 'string' ||
      !keys.auth ||
      typeof keys.auth !== 'string'
    ) {
      return c.json({ error: 'Invalid push subscription object.' }, 400);
    }
    // Real values are far shorter (an endpoint of a few hundred characters, keys of 87 and 22): each row
    // is read on every new mail, so the 1 MB body limit is not the bound.
    if (endpoint.length > 2048 || keys.p256dh.length > 256 || keys.auth.length > 128) {
      return c.json({ error: 'Push subscription is too long.' }, 400);
    }
    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      return c.json({ error: 'Push endpoint is not a valid URL.' }, 400);
    }
    if (url.protocol !== 'https:') return c.json({ error: 'Push endpoint must use HTTPS.' }, 400);
    if (!(await deps.auth.isPublicHost(url.hostname))) {
      return c.json({ error: 'Push endpoint host is not allowed.' }, 400);
    }
    const signIn = pushSignIn(c.get('session'));
    if (!signIn) return c.json({ error: 'Not authenticated' }, 401);
    try {
      const store = new PushStore(deps.db);
      const userId = c.get('userId');
      // `renew`: a browser that no longer knows whose its subscription is registers it only for who had it.
      if (body.renew === true && !(await store.has(userId, endpoint))) {
        return c.json({ ok: true as const, renewed: false });
      }
      // Upsert on (user_id, endpoint); past MAX_PUSH_SUBSCRIPTIONS the user's oldest are dropped.
      await store.upsert(userId, endpoint, keys.p256dh, keys.auth, signIn);
      if (body.renew === true) return c.json({ ok: true as const, renewed: true });
    } catch (err) {
      deps.log.error({ err }, 'push subscription not saved');
      return c.json({ error: 'Failed to save push subscription.' }, 500);
    }
    return c.json({ ok: true as const });
  });

  api.route(loose(R['auth.pushUnsubscribe']), async (c, { body }) => {
    const { endpoint } = body;
    if (!endpoint || typeof endpoint !== 'string') return c.json({ error: 'endpoint required.' }, 400);
    try {
      await deps.db
        .deleteFrom('push_subscriptions')
        .where('user_id', '=', c.get('userId'))
        .where('endpoint', '=', endpoint)
        .execute();
    } catch (err) {
      deps.log.error({ err }, 'push subscription not removed');
      return c.json({ error: 'Failed to remove push subscription.' }, 500);
    }
    return c.json({ ok: true as const });
  });
}

/**
 * The forgot-password mail, run after the answer. Only an address held by exactly one account with a
 * password gets a link. A unique index on `lower(recovery_email)` now prevents duplicates; the several-holders
 * check stays as a guard for a database that has not been migrated yet, where there is no right account to
 * pick, so none is mailed and the admin is told in the log.
 */
async function sendResetLink(c: Ctx, address: string): Promise<void> {
  const { db, auth, config, log } = c.get('deps');
  try {
    const holders = await db
      .selectFrom('users')
      .select(['id', 'password_hash'])
      .where(sql<string>`lower(recovery_email)`, '=', address)
      .limit(2)
      .execute();
    if (holders.length > 1) {
      log.warn('forgot-password: several accounts share this recovery email, no reset link sent');
      return;
    }
    const user = holders[0];
    if (!user?.password_hash) return;
    // Said to nobody but the log: the answer that already went out is the same for every address.
    const limitKey = `reset-link:${user.id}`;
    if (auth.limiter.consume(limitKey, RESET_LINK_LIMIT.max, RESET_LINK_LIMIT.windowMs).limited) {
      log.warn({ userId: user.id }, 'forgot-password: too many reset links for this account, none sent');
      return;
    }
    const token = randomBytes(32).toString('hex');
    const link = `${config.appUrl ?? ''}/?reset_token=${token}`;
    // System email only, no fallback option: a personal account would keep the link in its Sent folder.
    const mail = { to: address, ...resetMail(await requestLanguage(c, user.id), link) };
    await auth.mailer.send(mail).catch((err) => {
      auth.limiter.release(limitKey);
      throw err;
    });
    // Only once the mail is out: a failed send leaves the earlier link working.
    await db.transaction().execute(async (trx) => {
      await trx.deleteFrom('password_reset_tokens').where('user_id', '=', user.id).execute();
      await trx
        .insertInto('password_reset_tokens')
        .values({
          user_id: user.id,
          token_hash: sha256(token),
          expires_at: new Date(auth.now() + RESET_LINK_MS),
        })
        .execute();
    });
  } catch (err) {
    // The answer is already out and identical either way; the log is the only trace.
    if (err instanceof SystemEmailNotConfigured) log.warn('forgot-password: system email not configured');
    else log.error({ err }, 'forgot-password mail not sent');
  }
}

export type RecoveryEmailChange = {
  userId: string;
  username: string;
  previous: string | null;
  email: string | null;
};

/**
 * Sets the recovery address inside the caller's transaction; when it changes, reset links and sign-in
 * codes sent to the old one stop working. `'taken'` (nothing written) when another account already has
 * that address: the reset could not tell the two apart. The check holds a transaction lock on the
 * address, so two accounts saving the same one at once cannot both pass.
 */
export async function applyRecoveryEmail(
  trx: Database,
  userId: string,
  email: string | null,
): Promise<RecoveryEmailChange | 'taken'> {
  if (email) {
    await sql`SELECT pg_advisory_xact_lock(${RECOVERY_EMAIL_LOCK}, hashtext(${email}))`.execute(trx);
    const other = await trx
      .selectFrom('users')
      .select('id')
      .where(sql<string>`lower(recovery_email)`, '=', email)
      .where('id', '!=', userId)
      .executeTakeFirst();
    if (other) return 'taken';
  }
  const current = await trx
    .selectFrom('users')
    .select(['username', 'recovery_email'])
    .where('id', '=', userId)
    .forUpdate()
    .executeTakeFirst();
  const previous = current?.recovery_email ?? null;
  await trx.updateTable('users').set({ recovery_email: email }).where('id', '=', userId).execute();
  // Whatever set the address, a change still waiting for its link no longer applies.
  await dropPendingRecoveryEmail(trx, userId);
  if (previous !== email) {
    await trx.deleteFrom('password_reset_tokens').where('user_id', '=', userId).execute();
    await trx.deleteFrom('email_otp_tokens').where('user_id', '=', userId).execute();
  }
  return { userId, username: current?.username ?? '', previous, email };
}

/** In the person's own security log, when they changed it themselves (an administrator's change has its own event). */
function logRecoveryEmailChange(c: Ctx, change: RecoveryEmailChange): void {
  if (change.previous === change.email) return;
  const { db, log } = c.get('deps');
  void logAuthEvent(db, log, change.email ? 'recovery_email_changed' : 'recovery_email_removed', {
    userId: change.userId,
    username: change.username,
    ip: clientIp(c),
    success: true,
  });
}

/**
 * Tells the old recovery address that it was replaced or removed, in the background (the answer does not
 * wait for SMTP), and not at all while sending is switched off (SMTP_DISABLED). The new address is masked.
 */
export function notifyRecoveryEmailChange(c: Ctx, change: RecoveryEmailChange): void {
  const { previous, email, username } = change;
  if (!previous || previous === email || smtpDisabled()) return;
  const { auth, log } = c.get('deps');
  const send = async () => {
    const lang = await requestLanguage(c, change.userId);
    await auth.mailer.send({
      to: previous,
      ...recoveryChangedMail(lang, username, email ? maskEmail(email) : null),
    });
  };
  void background(send()).catch((err) => log.warn({ err }, 'recovery email change notice not sent'));
}
