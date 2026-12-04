// Native app sign-in with a device token, and the user's list of devices (specs/api/auth.md#device-tokens,
// #authdevicelogin to #authrevokedevice). The sign-in runs the checks and budgets of auth.login and its second
// factor, without a cookie: the pending second step is a `challenge` the app sends back, kept server side in
// the session store under the hash of its value (never usable as a cookie session).
import { createHash, randomBytes } from 'node:crypto';
import { authRoutes } from '@plimail/contract';
import { BcryptBusyError } from '../auth/bcryptPool.ts';
import {
  bearerToken,
  createDevice,
  DEFAULT_DEVICE_LIFETIMES,
  DEVICE_NAME_MAX,
  DEVICE_PLATFORMS,
  DEVICE_REFRESH_LIMIT,
  type DevicePlatform,
  type DeviceRow,
  deviceSessionId,
  listActiveDevices,
  revokeDevice,
  rotateDeviceToken,
} from '../auth/deviceTokens.ts';
import { logAuthEvent } from '../auth/events.ts';
import {
  authUser,
  clientIp,
  signInBudgetHit,
  TOO_MANY,
  tooMany,
  USER_COLUMNS,
  type UserRow,
} from '../auth/http.ts';
import { consumeLoginAttempt, EMAIL_CODE_SEND_LIMIT } from '../auth/limits.ts';
import { equalizeTiming, verifyPassword } from '../auth/password.ts';
import { normalizeRecoveryCode, recoveryCodesStatus, useRecoveryCode } from '../auth/recoveryCodes.ts';
import { sessionEpochSql } from '../auth/sessionEpoch.ts';
import { passwordLoginDisabled, readSettings } from '../auth/settings.ts';
import { decryptTotpSecret, normalizeCode, verifyTotp } from '../auth/totp.ts';
import type { Api } from '../route.ts';
import {
  EMAIL_CODE_MS,
  maskEmail,
  REPLAY_MS,
  SECOND_FACTOR_MS,
  secondFactorHit,
  selectUser,
  sendEmailCode,
  useEmailCode,
} from './auth.ts';
import { byId, type Ctx, loose, sendingOff, UUID_RE } from './helpers.ts';

/** A pending device sign-in, as stored (session store, id `devchal:<sha256 of the challenge>`). */
type Challenge = {
  userId: string;
  method: 'totp' | 'email';
  /** The epoch read with the password hash: a password changed before the code is given revokes the device. */
  epoch: number;
  name: string;
  platform: DevicePlatform;
  expiresAt: number;
};

const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
const challengeKey = (challenge: string) => `devchal:${createHash('sha256').update(challenge).digest('hex')}`;

function deviceView(d: DeviceRow, currentId: string | null) {
  return {
    id: d.id,
    name: d.name,
    platform: d.platform,
    createdAt: d.createdAt.toISOString(),
    lastUsedAt: d.lastUsedAt ? d.lastUsedAt.toISOString() : null,
    lastIp: d.lastIp,
    current: d.id === currentId,
  };
}

/** `deviceName` trimmed (control characters dropped), 1-100 characters; null when missing or empty. */
function deviceName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed
  const name = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return name && name.length <= DEVICE_NAME_MAX ? name : null;
}

export function registerAuthDeviceRoutes(api: Api): void {
  const R = byId(authRoutes);
  const { deps } = api;
  const lifetimes = () => deps.config.deviceLifetimes ?? DEFAULT_DEVICE_LIFETIMES;

  /** Stores the device, logs `device_login`, starts the mail connections; the 200 or 409 to answer. */
  async function signInDevice(
    c: Ctx,
    user: UserRow,
    pending: { name: string; platform: DevicePlatform; epoch: number },
    extra: { recoveryCodesRemaining?: number } = {},
  ): Promise<Response> {
    const ip = clientIp(c);
    const created = await createDevice(deps.db, {
      userId: user.id,
      name: pending.name,
      platform: pending.platform,
      epoch: pending.epoch,
      ip,
      now: deps.auth.now(),
      isAdmin: user.is_admin,
      lifetimes: lifetimes(),
    });
    if (!created) {
      return c.json(
        {
          error: 'Too many devices are signed in. Sign one out in Settings > Security.',
          code: 'too_many_devices',
        },
        409,
      );
    }
    deps.auth.mail.connectUser(user.id);
    void logAuthEvent(deps.db, deps.log, 'device_login', {
      username: user.username,
      userId: user.id,
      ip,
      success: true,
    });
    return c.json(
      {
        token: created.token,
        expiresAt: new Date(created.expiresAt).toISOString(),
        device: deviceView(created.device, null),
        user: authUser(user),
        ...extra,
      },
      200,
    );
  }

  /** Step 2 (and resend): the code for a pending device sign-in. */
  async function secondStep(c: Ctx, body: Record<string, unknown>): Promise<Response> {
    const budget = await signInBudgetHit(c);
    if (budget instanceof Response) return budget;
    const raw = body.challenge;
    const key = typeof raw === 'string' && CHALLENGE_RE.test(raw) ? challengeKey(raw) : null;
    const stored = key ? await deps.sessions.get(key) : null;
    const pending = stored?.data.deviceChallenge as Challenge | undefined;
    if (!key || !pending) return c.json({ error: 'No pending authentication' }, 400);
    if (deps.auth.now() > pending.expiresAt) {
      await deps.sessions.destroy(key);
      return c.json({ error: 'Authentication timed out. Please log in again.' }, 400);
    }

    if (body.resend === true) {
      if (pending.method !== 'email') return c.json({ error: 'No pending authentication' }, 400);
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
      return c.json({ ok: true as const, emailHint: maskEmail(user.recovery_email) }, 200);
    }

    if (typeof body.code !== 'string' || !body.code) return c.json({ error: 'Code required' }, 400);
    const limited = secondFactorHit(c, pending.userId);
    if (limited) return limited;
    const ip = clientIp(c);
    const user = await selectUser(c, pending.userId);
    if (!user) return c.json({ error: 'Authentication failed' }, 401);
    const fail = (type: 'totp_fail' | 'recovery_code_fail', error: string) => {
      void logAuthEvent(deps.db, deps.log, type, {
        username: user.username,
        userId: user.id,
        ip,
        success: false,
      });
      return c.json({ error }, 401);
    };
    const done = async (extra: { recoveryCodesRemaining?: number } = {}) => {
      // Single use, claimed atomically before the token exists: of two requests with valid codes in parallel
      // (two recovery codes, say), only the one whose DELETE removed the row signs a device in.
      if (!(await deps.sessions.destroy(key))) return c.json({ error: 'No pending authentication' }, 400);
      budget.release();
      deps.auth.limiter.reset(`totp:${pending.userId}`);
      return signInDevice(c, user, pending, extra);
    };

    if (pending.method === 'email') {
      if (!(await useEmailCode(deps.db, user.id, body.code)))
        return fail('totp_fail', 'Invalid or expired code');
      return done();
    }
    const secret = decryptTotpSecret(user.totp_secret, deps.config.encryptionKey, deps.log);
    if (!secret) return fail('totp_fail', 'Authentication failed');
    const code = normalizeCode(body.code);
    const recovery = /^\d{6}$/.test(code) ? null : normalizeRecoveryCode(body.code);
    if (recovery) {
      const encKey = deps.config.encryptionKey;
      if (!(await useRecoveryCode(deps.db, encKey, deps.log, user.id, secret, recovery))) {
        return fail('recovery_code_fail', 'Invalid code');
      }
      void logAuthEvent(deps.db, deps.log, 'recovery_code_used', {
        username: user.username,
        userId: user.id,
        ip,
        success: true,
      });
      const { remaining } = await recoveryCodesStatus(deps.db, encKey, deps.log, user.id, secret);
      return done({ recoveryCodesRemaining: remaining });
    }
    if (!(await verifyTotp(secret, code, deps.auth.now()))) return fail('totp_fail', 'Invalid code');
    // The same replay guard as the web sign-in: one TOTP code signs in once, browser or device.
    if (!deps.auth.once.first(`totp_used:${user.id}:${code}`, REPLAY_MS))
      return fail('totp_fail', 'Invalid code');
    return done();
  }

  api.route(loose(R['auth.deviceLogin']), async (c, { body }) => {
    if (body.challenge !== undefined) return secondStep(c, body);

    const budget = await signInBudgetHit(c);
    if (budget instanceof Response) return budget;
    const { username, password } = body;
    if (!username || !password || typeof username !== 'string' || typeof password !== 'string') {
      return c.json({ error: 'Username and password required' }, 400);
    }
    const name = deviceName(body.deviceName);
    if (!name) return c.json({ error: `deviceName is required (1 to ${DEVICE_NAME_MAX} characters)` }, 400);
    const platform = body.platform;
    if (typeof platform !== 'string' || !(DEVICE_PLATFORMS as readonly string[]).includes(platform)) {
      return c.json({ error: `platform must be one of ${DEVICE_PLATFORMS.join(', ')}` }, 400);
    }
    const ip = clientIp(c);
    try {
      if (await passwordLoginDisabled(deps.db)) {
        return c.json({ error: 'Password login is disabled. Please sign in with your SSO provider.' }, 403);
      }
      const login = username.toLowerCase().trim();
      // The same per-account budget as auth.login: a guess here counts against the web sign-in too.
      const attempt = consumeLoginAttempt(deps.auth.limiter, login, ip);
      if (attempt.limited) return tooMany(c, attempt.resetMs, { error: TOO_MANY });
      const user = await deps.db
        .selectFrom('users')
        .select([...USER_COLUMNS, 'password_hash', 'recovery_email', sessionEpochSql.as('session_epoch')])
        .where('username', '=', login)
        .executeTakeFirst();
      const fail = () => {
        void logAuthEvent(deps.db, deps.log, 'login_fail', {
          username: user?.username ?? login,
          userId: user?.id,
          ip,
          success: false,
        });
        return c.json({ error: 'Invalid credentials' }, 401);
      };
      if (!user?.password_hash) {
        await equalizeTiming(password);
        return fail();
      }
      if (!(await verifyPassword(password, user.password_hash))) return fail();
      attempt.succeeded();

      const pending = { name, platform: platform as DevicePlatform, epoch: user.session_epoch };
      const policy = await readSettings(deps.db, ['mfa_enforcement']);
      const required = (policy.mfa_enforcement ?? 'off') === 'required';
      // No trusted-device skip: a device token outlives any browser trust, so the second factor is always asked.
      const challenge = async (method: Challenge['method'], ttlMs: number) => {
        const value = randomBytes(32).toString('base64url');
        const expiresAt = deps.auth.now() + ttlMs;
        const data: Challenge = { userId: user.id, method, ...pending, expiresAt };
        await deps.sessions.create(challengeKey(value), { deviceChallenge: data }, new Date(expiresAt));
        return { challenge: value, expiresIn: Math.round(ttlMs / 1000) };
      };
      if (user.totp_enabled) {
        budget.release();
        return c.json({ requiresTOTP: true as const, ...(await challenge('totp', SECOND_FACTOR_MS)) }, 200);
      }
      if (required) {
        budget.release();
        if (user.recovery_email) {
          try {
            await sendEmailCode(c, user.id, user.recovery_email);
            return c.json(
              {
                requiresEmailOTP: true as const,
                emailHint: maskEmail(user.recovery_email),
                ...(await challenge('email', EMAIL_CODE_MS)),
              },
              200,
            );
          } catch (err) {
            deps.log.warn({ err }, 'device sign-in code not sent');
          }
        }
        // Enrolling a second factor needs the QR code screen of the web app: the device signs in after it.
        return c.json({ requiresMFAEnrollment: true as const }, 200);
      }
      budget.release();
      return await signInDevice(c, user, pending);
    } catch (err) {
      if (err instanceof BcryptBusyError) throw err;
      deps.log.error({ err }, 'device login failed');
      return c.json({ error: 'Login failed' }, 500);
    }
  });

  api.route(R['auth.listDevices'], async (c) => {
    const current = c.get('session').deviceId;
    const rows = await listActiveDevices(deps.db, c.get('userId'), deps.auth.now(), lifetimes());
    const devices = rows.map((d) => deviceView(d, current));
    devices.sort((a, b) => Number(b.current) - Number(a.current));
    return c.json({ devices }, 200);
  });

  api.route(R['auth.deviceRefresh'], async (c) => {
    const session = c.get('session');
    const deviceId = session.deviceId;
    // The token is the request's own (auth/bearer.ts checked it): the current one, or the one it replaced
    // while that one's grace lasts.
    const token = deviceId ? bearerToken(c.req.header('authorization')) : null;
    if (!deviceId || !token) {
      return c.json(
        { error: 'Only a device token can be refreshed', code: 'device_token_required' as const },
        400,
      );
    }
    const { max, windowMs } = DEVICE_REFRESH_LIMIT;
    const hit = deps.auth.limiter.consume(`device-refresh:${deviceId}`, max, windowMs);
    if (hit.limited) return tooMany(c, hit.resetMs, { error: 'Too many refreshes. Please wait.' });
    const rotated = await rotateDeviceToken(deps.db, {
      deviceId,
      token,
      now: deps.auth.now(),
      lifetimes: lifetimes(),
    });
    if (!rotated) {
      c.header('WWW-Authenticate', 'Bearer error="invalid_token"');
      return c.json({ error: 'Not authenticated', code: 'invalid_token' as const }, 401);
    }
    return c.json(
      {
        token: rotated.token,
        expiresAt: new Date(rotated.expiresAt).toISOString(),
        device: deviceView(rotated.device, deviceId),
      },
      200,
    );
  });

  api.route(R['auth.revokeDevice'], async (c, { params }) => {
    const id = params.id.toLowerCase();
    // Only the user's own devices are searched: another user's id is "not found" (INV-24).
    if (!UUID_RE.test(id) || !(await revokeDevice(deps.db, c.get('userId'), id))) {
      return c.json({ error: 'Device not found' }, 404);
    }
    deps.hub.closeSession(deviceSessionId(id), 'Unauthorized');
    void logAuthEvent(deps.db, deps.log, 'device_revoked', {
      userId: c.get('userId'),
      username: c.get('session').data.username ?? null,
      ip: clientIp(c),
      success: true,
    });
    return c.json({ ok: true as const }, 200);
  });
}
