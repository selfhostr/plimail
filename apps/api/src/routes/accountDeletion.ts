// A user's own account deletion (specs/api/auth.md#account-deletion): asked for with the password and the second
// factor, pending for a grace period during which it can be cancelled, then run by the tick of
// auth/accountDeletion.ts.
import { authRoutes } from '@plimail/contract';
import { smtpDisabled } from '@plimail/smtp';
import { sql } from 'kysely';
import { ACCOUNT_DELETION_GRACE_MS, otherAdminRemains } from '../auth/accountDeletion.ts';
import { logAuthEvent } from '../auth/events.ts';
import { clientIp, tooMany } from '../auth/http.ts';
import { SECOND_FACTOR_LIMIT } from '../auth/limits.ts';
import { SystemEmailNotConfigured } from '../auth/mailer.ts';
import { normalizeRecoveryCode, useRecoveryCode } from '../auth/recoveryCodes.ts';
import { decryptTotpSecret, normalizeCode, useTotpCode } from '../auth/totp.ts';
import type { Api } from '../route.ts';
import { requireReauth } from './auth.ts';
import { byId, type Ctx, loose } from './helpers.ts';

/** The word the user types to confirm (the web app asks for it in French). */
export const DELETION_WORD = 'supprimer';

const LAST_ADMIN =
  'You are the last administrator of this instance. Make another user an administrator before you delete your account.';

export function registerAccountDeletionRoutes(api: Api): void {
  const R = byId(authRoutes);
  const { deps } = api;

  const pendingDeletion = async (userId: string): Promise<Date | null> => {
    const { rows } = await sql<{ scheduled_for: Date }>`
      SELECT scheduled_for FROM account_deletions WHERE user_id = ${userId}::uuid`.execute(deps.db);
    return rows[0] ? new Date(rows[0].scheduled_for) : null;
  };

  const refusedAttempt = (c: Ctx, username: string) =>
    void logAuthEvent(deps.db, deps.log, 'account_deletion_fail', {
      username,
      userId: c.get('userId'),
      ip: clientIp(c),
      success: false,
    });

  /** A notice to the recovery address, when there is one and the system email works; never fails the request. */
  const notify = (to: string | null, username: string, when: Date) => {
    if (!to || smtpDisabled()) return;
    void deps.auth.mailer
      .send({
        to,
        subject: 'Your Plimail account will be deleted',
        text: `The Plimail account "${username}" will be deleted on ${when.toISOString().slice(0, 10)}, with its settings, rules, signatures, mail cache, calendars and contacts kept by Plimail. Until then it works as before, and the deletion can be cancelled in Settings, Data.\n\nYour mailboxes at your mail provider are not touched.\n\nIf you did not ask for this, sign in, cancel the deletion and change your password.`,
      })
      .catch((err) => {
        if (!(err instanceof SystemEmailNotConfigured))
          deps.log.warn({ err }, 'account deletion notice not sent');
      });
  };

  api.route(R['auth.deletionStatus'], async (c) => {
    const when = await pendingDeletion(c.get('userId'));
    return c.json({ scheduledFor: when ? when.toISOString() : null });
  });

  api.route(loose(R['auth.scheduleDeletion']), async (c, { body }) => {
    const userId = c.get('userId');
    const { password, confirmation, code } = body;
    if (typeof password !== 'string' || password === '' || password.length > 1024) {
      return c.json({ error: 'password is required', code: 'password_required' }, 400);
    }
    if (confirmation !== DELETION_WORD) {
      return c.json({ error: `Type "${DELETION_WORD}" to confirm`, code: 'confirmation_required' }, 400);
    }
    const user = await deps.db
      .selectFrom('users')
      .select(['username', 'password_hash', 'is_admin', 'totp_enabled', 'totp_secret', 'recovery_email'])
      .where('id', '=', userId)
      .executeTakeFirst();
    if (!user) return c.json({ error: 'Not authenticated' }, 401);
    if (user.is_admin && !(await otherAdminRemains(deps.db, userId))) {
      return c.json({ error: LAST_ADMIN, code: 'last_admin' }, 409);
    }
    // The password every time: a recent sign-in does not stand in for it here (a non-empty value is always checked).
    const refused = await requireReauth(c, { username: user.username, hash: user.password_hash }, password, {
      field: 'password',
      what: 'delete your account',
    });
    if (refused) {
      if (refused.status === 403) refusedAttempt(c, user.username);
      return refused;
    }
    if (user.totp_enabled) {
      // Fails closed: two-factor that cannot be checked is not skipped.
      const secret = decryptTotpSecret(user.totp_secret, deps.config.encryptionKey, deps.log);
      if (!secret) throw new Error('two-factor secret unreadable: account deletion refused');
      if (typeof code !== 'string' || code.trim() === '') {
        return c.json({ error: 'Code required', code: 'code_required' }, 400);
      }
      // The sign-in's second factor budget: a stolen session gets no extra guesses here.
      const { max, windowMs } = SECOND_FACTOR_LIMIT;
      const hit = deps.auth.limiter.consume(`totp:${userId}`, max, windowMs);
      if (hit.limited) {
        return tooMany(c, hit.resetMs, {
          error: 'Too many attempts. Try again later.',
          code: 'rate_limited',
        });
      }
      const totp = normalizeCode(code);
      const recovery = /^\d{6}$/.test(totp) ? null : normalizeRecoveryCode(code);
      const valid = recovery
        ? await useRecoveryCode(deps.db, deps.config.encryptionKey, deps.log, userId, secret, recovery)
        : await useTotpCode(deps.db, userId, secret, totp, deps.auth.now());
      if (!valid) {
        refusedAttempt(c, user.username);
        return c.json({ error: 'Invalid code', code: 'wrong_code' }, 403);
      }
      deps.auth.limiter.reset(`totp:${userId}`);
    }
    const due = new Date(deps.auth.now() + ACCOUNT_DELETION_GRACE_MS);
    // A deletion already pending keeps its date: asking again never moves it.
    const created = await sql<{ scheduled_for: Date }>`
      INSERT INTO account_deletions (user_id, scheduled_for) VALUES (${userId}::uuid, ${due})
      ON CONFLICT (user_id) DO NOTHING
      RETURNING scheduled_for`.execute(deps.db);
    const when = created.rows[0] ? new Date(created.rows[0].scheduled_for) : await pendingDeletion(userId);
    if (!when) throw new Error('account deletion neither stored nor found');
    if (created.rows.length > 0) {
      void logAuthEvent(deps.db, deps.log, 'account_deletion_scheduled', {
        username: user.username,
        userId,
        ip: clientIp(c),
        success: true,
      });
      notify(user.recovery_email, user.username, when);
    }
    return c.json({ scheduledFor: when.toISOString() });
  });

  api.route(R['auth.cancelDeletion'], async (c) => {
    const userId = c.get('userId');
    const { rows } = await sql<{ username: string }>`
      DELETE FROM account_deletions d USING users u
       WHERE d.user_id = ${userId}::uuid AND u.id = d.user_id
       RETURNING u.username`.execute(deps.db);
    if (rows[0]) {
      void logAuthEvent(deps.db, deps.log, 'account_deletion_cancelled', {
        username: rows[0].username,
        userId,
        ip: clientIp(c),
        success: true,
      });
    }
    return c.json({ ok: true as const });
  });
}
