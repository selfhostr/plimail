// Two-factor settings of a signed-in user (specs/api/auth.md#totpsetup to #totprecoverycodes).
import { authRoutes } from '@plimail/contract';
import { logAuthEvent } from '../auth/events.ts';
import { clientIp, forgetTrustedDevices, tooMany } from '../auth/http.ts';
import { TOTP_SETTINGS_LIMIT, TOTP_SETUP_LIMIT } from '../auth/limits.ts';
import { logMeansSet } from '../auth/newMeans.ts';
import { verifyPassword } from '../auth/password.ts';
import {
  deleteRecoveryCodes,
  normalizeRecoveryCode,
  recoveryCodesStatus,
  recoveryKey,
  replaceRecoveryCodes,
  useRecoveryCode,
} from '../auth/recoveryCodes.ts';
import { securityNotice } from '../auth/securityNotice.ts';
import {
  decryptTotpSecret,
  encryptTotpSecret,
  normalizeCode,
  setTotpLastStep,
  totpSetup,
  totpStep,
  useTotpCode,
} from '../auth/totp.ts';
import type { Api } from '../route.ts';
import { requireReauth } from './auth.ts';
import { byId, type Ctx, loose } from './helpers.ts';

const SETUP_MS = 10 * 60 * 1000;

/** An authenticator is replaced by turning the present one off first, which takes the password and a code. */
const TOTP_ON = {
  error: 'Two-factor authentication is already on. Turn it off first to use another authenticator.',
  code: 'totp_on',
} as const;

const DEVICE_SESSION_TEXT = 'Set up two-step sign-in from the web app; it cannot be set up from a device.';

export function registerTotpRoutes(api: Api): void {
  const R = byId(authRoutes);
  const { deps } = api;

  /** 5 enable or disable attempts per 15 minutes per user. */
  const settingsHit = (c: Ctx) => {
    const { max, windowMs } = TOTP_SETTINGS_LIMIT;
    const r = deps.auth.limiter.consume(`totp-settings:${c.get('userId')}`, max, windowMs);
    return r.limited ? tooMany(c, r.resetMs, { error: 'Too many attempts. Try again later.' }) : null;
  };

  /**
   * The pending secret lives in the session, and a device-token session is never stored: a native app
   * could set up but never enable. It is told so up front (specs/api/auth.md#totpsetup).
   */
  const deviceSession = (c: Ctx) =>
    c.get('session').deviceId ? c.json({ error: DEVICE_SESSION_TEXT, code: 'device_session' }, 400) : null;

  const clearPending = (c: Ctx) => {
    const d = c.get('session').data;
    delete d.pendingTOTPSecret;
    delete d.pendingTOTPExpiry;
  };

  api.route(R['totp.setup'], async (c) => {
    const device = deviceSession(c);
    if (device) return device;
    const { max, windowMs } = TOTP_SETUP_LIMIT;
    const limit = deps.auth.limiter.consume(`totp-setup:${c.get('userId')}`, max, windowMs);
    if (limit.limited) return tooMany(c, limit.resetMs, { error: 'Too many attempts. Try again later.' });
    const row = await deps.db
      .selectFrom('users')
      .select(['username', 'totp_enabled'])
      .where('id', '=', c.get('userId'))
      .executeTakeFirst();
    if (row?.totp_enabled) return c.json(TOTP_ON, 409);
    const setup = await totpSetup(row?.username ?? 'user');
    const d = c.get('session').data;
    d.pendingTOTPSecret = setup.secret;
    d.pendingTOTPExpiry = deps.auth.now() + SETUP_MS;
    return c.json(setup);
  });

  api.route(loose(R['totp.enable']), async (c, { body }) => {
    const device = deviceSession(c);
    if (device) return device;
    const limited = settingsHit(c);
    if (limited) return limited;
    if (!body.code) return c.json({ error: 'Code required' }, 400);
    const d = c.get('session').data;
    const secret = d.pendingTOTPSecret;
    if (typeof secret !== 'string') return c.json({ error: 'No pending setup found. Start over.' }, 400);
    if (deps.auth.now() > Number(d.pendingTOTPExpiry ?? 0)) {
      clearPending(c);
      return c.json({ error: 'Setup session expired. Start over.' }, 400);
    }
    const step = await totpStep(secret, normalizeCode(body.code), deps.auth.now());
    if (step === null) {
      return c.json({ error: 'Invalid code, check your device clock and try again.' }, 400);
    }
    const userId = c.get('userId');
    const user = await deps.db
      .selectFrom('users')
      .select(['username', 'password_hash', 'totp_enabled'])
      .where('id', '=', userId)
      .executeTakeFirst();
    if (!user) return c.json({ error: 'User not found' }, 401);
    if (user.totp_enabled) return c.json(TOTP_ON, 409);
    // From here on the codes of this authenticator confirm sensitive actions: a session alone, even a recent
    // one, does not choose it.
    const refused = await requireReauth(
      c,
      { username: user.username, hash: user.password_hash },
      body.password,
      { field: 'password', what: 'turn on two-factor authentication', recentSignIn: false },
    );
    if (refused) return refused;
    // Made on the first generation of the instance, outside the user's transaction.
    const hmacKey = await recoveryKey(deps.db, deps.config.encryptionKey, deps.log, { create: true });
    if (!hmacKey) throw new Error('TOTP recovery code key missing after creation');
    const recoveryCodes = await deps.db.transaction().execute(async (trx) => {
      // Locked: of two activations at once, the second finds the first one's authenticator and leaves it.
      const row = await trx
        .selectFrom('users')
        .select('totp_enabled')
        .where('id', '=', userId)
        .forUpdate()
        .executeTakeFirst();
      if (!row || row.totp_enabled) return null;
      await trx
        .updateTable('users')
        .set({ totp_secret: encryptTotpSecret(secret, deps.config.encryptionKey), totp_enabled: true })
        .where('id', '=', userId)
        .execute();
      // The code just typed cannot sign in again.
      await setTotpLastStep(trx, userId, step);
      await logMeansSet(trx, 'totp_enabled', { id: userId, username: user.username, ip: clientIp(c) });
      await forgetTrustedDevices(trx, userId);
      // Codes of an earlier secret would no longer match anyway; they are replaced by the new set, which
      // the answer shows this once.
      return replaceRecoveryCodes(trx, hmacKey, userId, secret);
    });
    clearPending(c);
    if (!recoveryCodes) return c.json(TOTP_ON, 409);
    securityNotice(c, userId, 'totp_enabled');
    return c.json({ ok: true as const, recoveryCodes });
  });

  api.route(R['totp.cancel'], (c) => {
    clearPending(c);
    return c.json({ ok: true as const });
  });

  api.route(loose(R['totp.disable']), async (c, { body }) => {
    const limited = settingsHit(c);
    if (limited) return limited;
    const { password } = body;
    if (!password) return c.json({ error: 'Password required' }, 400);
    const userId = c.get('userId');
    const user = await deps.db
      .selectFrom('users')
      .select(['username', 'password_hash', 'totp_enabled', 'totp_secret'])
      .where('id', '=', userId)
      .executeTakeFirst();
    if (!user) return c.json({ error: 'User not found' }, 401);
    if (!user.password_hash) {
      return c.json(
        {
          error: 'Your account uses SSO login and has no password. Contact an administrator to disable 2FA.',
        },
        400,
      );
    }
    // 403, not 401: the frontend takes a 401 outside /auth/ for an expired session.
    if (!(await verifyPassword(String(password), user.password_hash))) {
      return c.json({ error: 'Incorrect password' }, 403);
    }
    // The password is not enough: someone at an unlocked screen must also hold the authenticator (or one
    // recovery code, which is used up).
    const secret = user.totp_enabled
      ? decryptTotpSecret(user.totp_secret, deps.config.encryptionKey, deps.log)
      : null;
    if (secret) {
      if (!body.code) return c.json({ error: 'Code required' }, 400);
      const code = normalizeCode(body.code);
      const recovery = /^\d{6}$/.test(code) ? null : normalizeRecoveryCode(body.code);
      const valid = recovery
        ? await useRecoveryCode(deps.db, deps.config.encryptionKey, deps.log, userId, secret, recovery)
        : await useTotpCode(deps.db, userId, secret, code, deps.auth.now());
      if (!valid) return c.json({ error: 'Invalid code' }, 403);
    }
    await deps.db.transaction().execute(async (trx) => {
      await trx
        .updateTable('users')
        .set({ totp_secret: null, totp_enabled: false })
        .where('id', '=', userId)
        .execute();
      // API tokens confirmed with this authenticator go with it (V1.1 table, harmless when empty).
      await trx
        .deleteFrom('api_tokens')
        .where('user_id', '=', userId)
        .where('confirmed_with', '=', 'totp')
        .execute();
      await deleteRecoveryCodes(trx, userId);
      await forgetTrustedDevices(trx, userId);
    });
    if (user.totp_enabled) {
      void logAuthEvent(deps.db, deps.log, 'totp_disabled', {
        username: user.username,
        userId,
        ip: clientIp(c),
        success: true,
      });
      securityNotice(c, userId, 'totp_disabled');
    }
    return c.json({ ok: true as const });
  });

  api.route(R['totp.recoveryCodesStatus'], async (c) => {
    const user = await deps.db
      .selectFrom('users')
      .select(['totp_enabled', 'totp_secret'])
      .where('id', '=', c.get('userId'))
      .executeTakeFirst();
    const secret = user?.totp_enabled
      ? decryptTotpSecret(user.totp_secret, deps.config.encryptionKey, deps.log)
      : null;
    const status = await recoveryCodesStatus(
      deps.db,
      deps.config.encryptionKey,
      deps.log,
      c.get('userId'),
      secret,
    );
    return c.json({ ...status, generatedAt: status.generatedAt?.toISOString() ?? null });
  });

  api.route(loose(R['totp.recoveryCodes']), async (c, { body }) => {
    const limited = settingsHit(c);
    if (limited) return limited;
    const userId = c.get('userId');
    const user = await deps.db
      .selectFrom('users')
      .select(['username', 'password_hash', 'totp_enabled', 'totp_secret'])
      .where('id', '=', userId)
      .executeTakeFirst();
    if (!user) return c.json({ error: 'User not found' }, 401);
    const refused = await requireReauth(
      c,
      { username: user.username, hash: user.password_hash },
      body.password,
      { field: 'password', what: 'generate recovery codes' },
    );
    if (refused) return refused;
    const key = deps.config.encryptionKey;
    // Made on the first generation of the instance, outside the user's transaction.
    const hmacKey = await recoveryKey(deps.db, key, deps.log, { create: true });
    if (!hmacKey) throw new Error('TOTP recovery code key missing after creation');
    const codes = await deps.db.transaction().execute(async (trx) => {
      // Locks the user row: two requests at once leave one set, not a mix of both.
      const row = await trx
        .selectFrom('users')
        .select(['totp_enabled', 'totp_secret'])
        .where('id', '=', userId)
        .forUpdate()
        .executeTakeFirst();
      const secret = row?.totp_enabled ? decryptTotpSecret(row.totp_secret, key, deps.log) : null;
      return secret ? replaceRecoveryCodes(trx, hmacKey, userId, secret) : null;
    });
    if (!codes) {
      return c.json({ error: 'Turn on two-factor authentication first.', code: 'totp_disabled' }, 400);
    }
    void logAuthEvent(deps.db, deps.log, 'recovery_codes_generated', {
      username: user.username,
      userId,
      ip: clientIp(c),
      success: true,
    });
    return c.json({ codes });
  });
}
