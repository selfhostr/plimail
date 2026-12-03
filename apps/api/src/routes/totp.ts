// Two-factor settings of a signed-in user (specs/api/auth.md#totpsetup to #totprecoverycodes).
import { authRoutes } from '@plimail/contract';
import { logAuthEvent } from '../auth/events.ts';
import { clientIp, tooMany } from '../auth/http.ts';
import { TOTP_SETTINGS_LIMIT, TOTP_SETUP_LIMIT } from '../auth/limits.ts';
import {
  deleteRecoveryCodes,
  normalizeRecoveryCode,
  recoveryCodesStatus,
  recoveryKey,
  replaceRecoveryCodes,
  useRecoveryCode,
} from '../auth/recoveryCodes.ts';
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

type FactorUser = {
  id: string;
  username: string;
  password_hash: string | null;
  totp_enabled: boolean | null;
  totp_secret: string | null;
};

/**
 * What every change to the second factor takes (turning it on, replacing it, turning it off, a new set of
 * recovery codes, specs/api/auth.md#second-factor-changes): the current password, never a recent sign-in
 * alone, and while TOTP is on, a current code of the authenticator or one of the recovery codes. An
 * account without a password falls back to a sign-in of the last 10 minutes for the first part. Null when
 * it passes. The caller counts the TOTP settings budget first.
 */
async function confirmFactorChange(
  c: Ctx,
  user: FactorUser,
  body: { password?: unknown; currentCode?: unknown },
  what: string,
): Promise<Response | null> {
  const deps = c.get('deps');
  const given = body.password;
  if (user.password_hash && (given === undefined || given === null || given === '')) {
    return c.json({ error: `Enter your current password to ${what}.`, code: 'reauth_required' }, 403);
  }
  const refused = await requireReauth(
    c,
    { username: user.username, hash: user.password_hash },
    user.password_hash ? given : undefined,
    { field: 'password', what },
  );
  if (refused) return refused;
  if (!user.totp_enabled) return null;
  const secret = decryptTotpSecret(user.totp_secret, deps.config.encryptionKey, deps.log);
  if (!secret) {
    return c.json(
      {
        error: 'The current two-factor settings cannot be read. Contact an administrator.',
        code: 'totp_unreadable',
      },
      409,
    );
  }
  const typed = typeof body.currentCode === 'string' && body.currentCode.length <= 64 ? body.currentCode : '';
  if (!typed.trim()) {
    return c.json(
      {
        error: `Enter a code from your authenticator app, or a recovery code, to ${what}.`,
        code: 'code_required',
      },
      403,
    );
  }
  const ip = clientIp(c);
  const code = normalizeCode(typed);
  if (/^\d{6}$/.test(code)) {
    if (await useTotpCode(deps.db, user.id, secret, code, deps.auth.now())) return null;
  } else {
    const recovery = normalizeRecoveryCode(typed);
    if (
      recovery &&
      (await useRecoveryCode(deps.db, deps.config.encryptionKey, deps.log, user.id, secret, recovery))
    ) {
      void logAuthEvent(deps.db, deps.log, 'recovery_code_used', {
        username: user.username,
        userId: user.id,
        ip,
        success: true,
      });
      return null;
    }
  }
  void logAuthEvent(deps.db, deps.log, 'totp_fail', {
    username: user.username,
    userId: user.id,
    ip,
    success: false,
  });
  return c.json({ error: 'Invalid code', code: 'wrong_code' }, 403);
}

export function registerTotpRoutes(api: Api): void {
  const R = byId(authRoutes);
  const { deps } = api;

  /** 5 enable or disable attempts per 15 minutes per user. */
  const settingsHit = (c: Ctx) => {
    const { max, windowMs } = TOTP_SETTINGS_LIMIT;
    const r = deps.auth.limiter.consume(`totp-settings:${c.get('userId')}`, max, windowMs);
    return r.limited ? tooMany(c, r.resetMs, { error: 'Too many attempts. Try again later.' }) : null;
  };

  const factorUser = (userId: string) =>
    deps.db
      .selectFrom('users')
      .select(['id', 'username', 'password_hash', 'totp_enabled', 'totp_secret'])
      .where('id', '=', userId)
      .executeTakeFirst();

  const clearPending = (c: Ctx) => {
    const d = c.get('session').data;
    delete d.pendingTOTPSecret;
    delete d.pendingTOTPExpiry;
  };

  api.route(R['totp.setup'], async (c) => {
    const { max, windowMs } = TOTP_SETUP_LIMIT;
    const limit = deps.auth.limiter.consume(`totp-setup:${c.get('userId')}`, max, windowMs);
    if (limit.limited) return tooMany(c, limit.resetMs, { error: 'Too many attempts. Try again later.' });
    const row = await deps.db
      .selectFrom('users')
      .select('username')
      .where('id', '=', c.get('userId'))
      .executeTakeFirst();
    const setup = await totpSetup(row?.username ?? 'user');
    const d = c.get('session').data;
    d.pendingTOTPSecret = setup.secret;
    d.pendingTOTPExpiry = deps.auth.now() + SETUP_MS;
    return c.json(setup);
  });

  api.route(loose(R['totp.enable']), async (c, { body }) => {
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
    const user = await factorUser(c.get('userId'));
    if (!user) return c.json({ error: 'User not found' }, 401);
    // Turning TOTP on, or replacing the authenticator, takes the password and, for a replacement, a code
    // of the current one: the session alone never changes the second factor.
    const verb = user.totp_enabled ? 'replace your authenticator' : 'turn on two-factor authentication';
    const refused = await confirmFactorChange(c, user, body, verb);
    if (refused) return refused;
    // Made on the first generation of the instance, outside the user's transaction.
    const hmacKey = await recoveryKey(deps.db, deps.config.encryptionKey, deps.log, { create: true });
    if (!hmacKey) throw new Error('TOTP recovery code key missing after creation');
    const recoveryCodes = await deps.db.transaction().execute(async (trx) => {
      await trx
        .updateTable('users')
        .set({ totp_secret: encryptTotpSecret(secret, deps.config.encryptionKey), totp_enabled: true })
        .where('id', '=', c.get('userId'))
        .execute();
      // The code just typed cannot sign in again.
      await setTotpLastStep(trx, c.get('userId'), step);
      // Codes of an earlier secret would no longer match anyway; they are replaced by the new set, which
      // the answer shows this once.
      return replaceRecoveryCodes(trx, hmacKey, c.get('userId'), secret);
    });
    clearPending(c);
    return c.json({ ok: true as const, recoveryCodes });
  });

  api.route(R['totp.cancel'], (c) => {
    clearPending(c);
    return c.json({ ok: true as const });
  });

  api.route(loose(R['totp.disable']), async (c, { body }) => {
    const limited = settingsHit(c);
    if (limited) return limited;
    const userId = c.get('userId');
    const user = await factorUser(userId);
    if (!user) return c.json({ error: 'User not found' }, 401);
    if (!user.password_hash) {
      return c.json(
        {
          error: 'Your account uses SSO login and has no password. Contact an administrator to disable 2FA.',
          code: 'no_password',
        },
        400,
      );
    }
    // As the old backend answered (the password always came first here).
    if (body.password === undefined || body.password === null || body.password === '') {
      return c.json({ error: 'Password required' }, 400);
    }
    // The Settings dialog sends the current code as `code`.
    const currentCode = body.currentCode ?? body.code;
    const refused = await confirmFactorChange(
      c,
      user,
      { password: body.password, currentCode },
      'turn off two-factor authentication',
    );
    if (refused) return refused;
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
    });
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
    const user = await factorUser(userId);
    if (!user) return c.json({ error: 'User not found' }, 401);
    // The re-authentication first: TOTP off is answered below, once it passed.
    const refused = await confirmFactorChange(c, user, body, 'generate recovery codes');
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
