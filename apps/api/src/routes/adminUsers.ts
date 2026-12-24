// User administration and the security log (specs/api/admin.md, users part). Every route is behind
// the admin guard, which re-reads `users.is_admin`.
import { adminRoutes } from '@plimail/contract';
import { sql } from 'kysely';
import { notifyAccessEnded, removePasskeys } from '../auth/accessEnded.ts';
import { deleteUserAccount, stillAdmin } from '../auth/accountDeletion.ts';
import { logAdminChange as logChange } from '../auth/adminAudit.ts';
import { unconfirmedAdmin } from '../auth/adminConfirmation.ts';
import { authEvents, authEventsCsv, authEventsJson, countAuthEvents, streamOf } from '../auth/eventsFile.ts';
import { clientIp, tooMany } from '../auth/http.ts';
import { logMeansSet } from '../auth/newMeans.ts';
import { hashPassword, looksLikeEmail, normalizeUsername, passwordProblem } from '../auth/password.ts';
import { deleteRecoveryCodes } from '../auth/recoveryCodes.ts';
import { dropPendingRecoveryEmail } from '../auth/recoveryEmail.ts';
import { reviewNotice } from '../auth/securityNotice.ts';
import { bumpSessionEpoch } from '../auth/sessionEpoch.ts';
import type { Api, RouteOptions } from '../route.ts';
import {
  applyRecoveryEmail,
  notifyRecoveryEmailChange,
  RECOVERY_EMAIL_TAKEN,
  type RecoveryEmailChange,
} from './auth.ts';

class RecoveryEmailTaken extends Error {}
class NoLongerAdmin extends Error {}

const NOT_ADMIN = { error: 'Admin access required' };

import { byId, type Ctx, loose, UUID_RE } from './helpers.ts';

const ADMIN: RouteOptions = { guard: 'admin' };
/** Downloads of the security log an admin may start in ten minutes. */
const EXPORTS_PER_WINDOW = 20;
const WINDOW_MS = 10 * 60 * 1000;
const AVATAR_RE = /^data:image\/(?:jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/;

/** `parseInt(v) || fallback`, as the old backend read paging numbers. */
function pageNumber(v: unknown, fallback: number): number {
  const n = Number.parseInt(String(v ?? ''), 10);
  return Number.isNaN(n) || n === 0 ? fallback : n;
}

function paging(query: { limit?: unknown; offset?: unknown }, max: number) {
  return {
    limit: Math.max(Math.min(pageNumber(query.limit, 100), max), 1),
    offset: Math.max(pageNumber(query.offset, 0), 0),
  };
}

/** What the administration reads of a person, and shows of them (`AdminUser`). */
export const ADMIN_USER_COLUMNS = [
  'id',
  'username',
  'created_at',
  'avatar',
  'avatar_color',
  'is_admin',
  'totp_enabled',
  'last_seen_at',
  'recovery_email',
  'ai_enabled',
  sql<boolean>`password_hash IS NOT NULL`.as('has_password'),
] as const;

export const adminUser = (u: {
  id: string;
  username: string;
  created_at: Date | null;
  avatar: string | null;
  avatar_color: number | null;
  is_admin: boolean;
  totp_enabled: boolean;
  last_seen_at: Date | null;
  recovery_email: string | null;
  ai_enabled: boolean;
  has_password: boolean;
}) => ({
  id: u.id,
  username: u.username,
  created_at: u.created_at ? u.created_at.toISOString() : '',
  avatar: typeof u.avatar === 'string' && AVATAR_RE.test(u.avatar) ? u.avatar : null,
  ...(u.avatar_color === null ? {} : { avatarColor: u.avatar_color }),
  isAdmin: u.is_admin,
  totpEnabled: u.totp_enabled,
  lastSeenAt: u.last_seen_at ? u.last_seen_at.toISOString() : null,
  recoveryEmail: u.recovery_email,
  hasPassword: u.has_password,
  aiEnabled: u.ai_enabled,
});

export function registerAdminUserRoutes(api: Api): void {
  const R = byId(adminRoutes);
  const { deps } = api;

  const logAdminChange = (
    c: Ctx,
    type: string,
    target: { id: string | null; username: string },
    detail?: string,
  ) => logChange(deps, c, type, target, { detail });

  /** After the commit that moved the epoch: the session rows, the sockets, and a place in a voice room. */
  const endSessions = async (id: string) => {
    const gone = await deps.sessions.destroyUser(id);
    deps.hub.closeUser(id);
    void deps.rooms?.evictUser(id).catch((err) => deps.log.warn({ err }, 'voice rooms not left'));
    return gone;
  };

  const badId = (c: Ctx, params: Record<string, string>) => {
    if (!UUID_RE.test(params.id ?? '')) return c.json({ error: 'Invalid id' }, 400);
    if (params.identityId !== undefined && !UUID_RE.test(params.identityId)) {
      return c.json({ error: 'Invalid identityId' }, 400);
    }
    return null;
  };

  const target = (id: string) =>
    deps.db
      .selectFrom('users')
      .select(['username', 'recovery_email', 'password_hash', 'is_admin'])
      .where('id', '=', id)
      .executeTakeFirst();

  api.route(
    R['admin.listUsers'],
    async (c, { query }) => {
      const { limit, offset } = paging(query, 200);
      const [rows, total] = await Promise.all([
        deps.db
          .selectFrom('users')
          .select(ADMIN_USER_COLUMNS)
          .orderBy('created_at', 'asc')
          .limit(limit)
          .offset(offset)
          .execute(),
        deps.db
          .selectFrom('users')
          .select((eb) => eb.fn.countAll<string>().as('n'))
          .executeTakeFirstOrThrow(),
      ]);
      return c.json({
        users: rows.map(adminUser),
        total: Number(total.n),
      });
    },
    ADMIN,
  );

  api.route(
    loose(R['admin.updateUser']),
    async (c, { params, body }) => {
      const invalid = badId(c, params);
      if (invalid) return invalid;
      const { id } = params;
      const { isAdmin, aiEnabled, username, recoveryEmail } = body;
      if (id === c.get('userId') && isAdmin === false) {
        return c.json({ error: 'Cannot remove your own admin status' }, 400);
      }
      const set: { is_admin?: boolean; ai_enabled?: boolean; username?: string } = {};
      if (isAdmin !== undefined) {
        if (typeof isAdmin !== 'boolean') return c.json({ error: 'isAdmin must be true or false' }, 400);
        set.is_admin = isAdmin;
      }
      if (aiEnabled !== undefined) {
        if (typeof aiEnabled !== 'boolean') return c.json({ error: 'aiEnabled must be true or false' }, 400);
        set.ai_enabled = aiEnabled;
      }
      if (username !== undefined) {
        if (typeof username !== 'string') return c.json({ error: 'Username required' }, 400);
        const n = normalizeUsername(username);
        if ('error' in n) return c.json({ error: n.error }, 400);
        set.username = n.username;
      }
      let email: string | null | undefined;
      if (recoveryEmail !== undefined) {
        email = recoveryEmail ? String(recoveryEmail).trim().toLowerCase() || null : null;
        if (email && !looksLikeEmail(email)) return c.json({ error: 'Invalid email address' }, 400);
      }
      if (Object.keys(set).length === 0 && email === undefined)
        return c.json({ error: 'Nothing to change' }, 400);
      const before = await target(id);
      if (!before) return c.json({ error: 'User not found' }, 404);
      // Who administers, and where someone's reset links go: a session alone does not decide it.
      if (isAdmin !== undefined || email !== undefined) {
        const unconfirmed = unconfirmedAdmin(c);
        if (unconfirmed) return unconfirmed;
      }
      let change: RecoveryEmailChange | undefined;
      try {
        await deps.db.transaction().execute(async (trx) => {
          // Two administrators taking the role from each other: the second is no longer one.
          if (set.is_admin === false && !(await stillAdmin(trx, c.get('userId')))) throw new NoLongerAdmin();
          if (Object.keys(set).length > 0)
            await trx.updateTable('users').set(set).where('id', '=', id).execute();
          if (email !== undefined) {
            const applied = await applyRecoveryEmail(trx, id, email);
            // Thrown to roll back the other columns too: the change is all or nothing.
            if (applied === 'taken') throw new RecoveryEmailTaken();
            change = applied;
          }
        });
      } catch (err) {
        if (err instanceof NoLongerAdmin) return c.json(NOT_ADMIN, 403);
        if (err instanceof RecoveryEmailTaken) return c.json({ error: RECOVERY_EMAIL_TAKEN }, 409);
        if ((err as { code?: string }).code === '23505')
          return c.json({ error: 'Username already taken' }, 409);
        throw err;
      }
      if (change) notifyRecoveryEmailChange(c, change);
      const finalName = set.username ?? before.username;
      if (id === c.get('userId')) c.get('session').data.username = finalName;
      const changes = [
        set.is_admin !== undefined &&
          set.is_admin !== before.is_admin &&
          `administrator: ${set.is_admin ? 'yes' : 'no'}`,
        finalName !== before.username && `username: ${before.username} → ${finalName}`,
        change &&
          change.previous !== change.email &&
          `recovery address ${change.email ? 'changed' : 'removed'}`,
        set.ai_enabled !== undefined && `assistant: ${set.ai_enabled ? 'on' : 'off'}`,
      ];
      await logAdminChange(
        c,
        'admin_user_update',
        { id, username: finalName },
        changes.filter(Boolean).join(', '),
      );
      return c.json({ ok: true as const });
    },
    ADMIN,
  );

  api.route(
    R['admin.deleteUser'],
    async (c, { params }) => {
      const invalid = badId(c, params);
      if (invalid) return invalid;
      const { id } = params;
      if (id === c.get('userId')) return c.json({ error: 'Cannot delete your own account' }, 400);
      const before = await target(id);
      if (!before) return c.json({ error: 'User not found' }, 404);
      const unconfirmed = unconfirmedAdmin(c);
      if (unconfirmed) return unconfirmed;
      const done = await deleteUserAccount(deps, id, { by: c.get('userId') });
      if (done.outcome === 'not_admin') return c.json(NOT_ADMIN, 403);
      if (done.outcome !== 'deleted') return c.json({ error: 'User not found' }, 404);
      await logAdminChange(c, 'admin_user_delete', { id: null, username: done.username });
      return c.json({ ok: true as const });
    },
    ADMIN,
  );

  api.route(
    R['admin.disableUserTotp'],
    async (c, { params }) => {
      const invalid = badId(c, params);
      if (invalid) return invalid;
      const { id } = params;
      if (id === c.get('userId')) {
        return c.json({ error: 'Use your account settings to manage your own 2FA.' }, 400);
      }
      const before = await target(id);
      if (!before) return c.json({ error: 'User not found' }, 404);
      const unconfirmed = unconfirmedAdmin(c);
      if (unconfirmed) return unconfirmed;
      await deps.db.transaction().execute(async (trx) => {
        await trx
          .updateTable('users')
          .set({ totp_secret: null, totp_enabled: false })
          .where('id', '=', id)
          .execute();
        await trx.deleteFrom('api_tokens').where('user_id', '=', id).execute();
        await deleteRecoveryCodes(trx, id);
        // Whoever turned it on may still be signed in: every sign-in ends, as in admin.revokeUserSessions.
        await trx.deleteFrom('trusted_devices').where('user_id', '=', id).execute();
        await bumpSessionEpoch(trx, id);
      });
      await endSessions(id);
      await logAdminChange(c, 'admin_totp_disable', { id, username: before.username });
      return c.json({ ok: true as const });
    },
    ADMIN,
  );

  api.route(
    loose(R['admin.setUserPassword']),
    async (c, { params, body }) => {
      const invalid = badId(c, params);
      if (invalid) return invalid;
      const { id } = params;
      const self = id === c.get('userId');
      if (body.pgpKeys !== undefined && !self) {
        return c.json({ error: 'Only your own keys can be re-encrypted' }, 400);
      }
      const problem = passwordProblem(body.password);
      if (problem) return c.json({ error: problem }, 400);
      const before = await target(id);
      if (!before) return c.json({ error: 'User not found' }, 404);
      // Anyone's, one's own included: the new password would then confirm its holder everywhere else.
      // Except one's own first password: after a restore without secrets nobody has one, nothing could confirm them,
      // and this route is their only way to keep the instance.
      const unconfirmed = self && !before.password_hash ? null : unconfirmedAdmin(c);
      if (unconfirmed) return unconfirmed;
      const hash = await hashPassword(body.password as string);
      // pgpKeys: V1.1, accepted and ignored (specs/api/auth.md, open question 4).
      const changed = await deps.db.transaction().execute(async (trx) => {
        await trx.selectFrom('users').select('id').where('id', '=', id).forUpdate().execute();
        await trx.updateTable('users').set({ password_hash: hash }).where('id', '=', id).execute();
        await trx.deleteFrom('trusted_devices').where('user_id', '=', id).execute();
        await trx.deleteFrom('password_reset_tokens').where('user_id', '=', id).execute();
        await trx.deleteFrom('email_otp_tokens').where('user_id', '=', id).execute();
        const gone = await trx
          .deleteFrom('user_identities')
          .where('user_id', '=', id)
          .returning('id')
          .execute();
        await trx.deleteFrom('api_tokens').where('user_id', '=', id).execute();
        // A recovery address still waiting for its link may be an intruder's (as in auth.changePassword).
        await dropPendingRecoveryEmail(trx, id);
        // One's own password is an ordinary change: the passkeys stay, as in auth.changePassword.
        const passkeys = self ? 0 : await removePasskeys(trx, id);
        const actor = await trx
          .selectFrom('users')
          .select('username')
          .where('id', '=', c.get('userId'))
          .executeTakeFirst();
        await logMeansSet(trx, 'admin_password_set', {
          id,
          username: before.username,
          ip: clientIp(c),
          actor: actor?.username ?? null,
        });
        return { gone: gone.length, passkeys, epoch: await bumpSessionEpoch(trx, id) };
      });
      // The admin's own session, when they target themselves, moves to the new epoch and stays.
      if (self) c.get('session').data.sessionEpoch = changed.epoch;
      const unlinked = changed.gone;
      const keep = self ? (c.get('session').id ?? undefined) : undefined;
      await deps.sessions.destroyUser(id, keep);
      deps.hub.closeUser(id, keep);
      reviewNotice(c, id);
      if (!self) {
        notifyAccessEnded(c, {
          id,
          username: before.username,
          recoveryEmail: before.recovery_email,
          passkeys: changed.passkeys,
          why: 'password',
        });
      }
      for (let i = 0; i < unlinked; i++)
        await logAdminChange(c, 'identity_unlinked', { id, username: before.username });
      return c.json({ ok: true as const });
    },
    ADMIN,
  );

  // The admin sees what listUsers lists, for the account just made.
  api.route(
    R['admin.createUser'],
    async (c, { body }) => {
      const { username, password, isAdmin } = body;
      if (typeof username !== 'string' || !username || typeof password !== 'string' || !password) {
        return c.json({ error: 'Username and password required' }, 400);
      }
      if (isAdmin !== undefined && typeof isAdmin !== 'boolean') {
        return c.json({ error: 'isAdmin must be true or false' }, 400);
      }
      const problem = passwordProblem(password);
      if (problem) return c.json({ error: problem }, 400);
      const normalized = normalizeUsername(username);
      if ('error' in normalized) return c.json({ error: normalized.error }, 400);
      // A second administrator could confirm anything with the password given here.
      if (isAdmin === true) {
        const unconfirmed = unconfirmedAdmin(c);
        if (unconfirmed) return unconfirmed;
      }
      const hash = await hashPassword(password);
      try {
        const created = await deps.db
          .insertInto('users')
          .values({
            username: normalized.username,
            password_hash: hash,
            is_admin: isAdmin === true,
            ai_enabled: true,
          })
          .returning([
            'id',
            'username',
            'created_at',
            'avatar',
            'avatar_color',
            'is_admin',
            'totp_enabled',
            'last_seen_at',
            'recovery_email',
            'ai_enabled',
          ])
          .executeTakeFirstOrThrow();
        await logAdminChange(
          c,
          'admin_user_create',
          { id: created.id, username: created.username },
          created.is_admin ? 'administrator: yes' : undefined,
        );
        return c.json({
          ok: true as const,
          user: {
            id: created.id,
            username: created.username,
            created_at: created.created_at ? created.created_at.toISOString() : '',
            avatar: null,
            ...(created.avatar_color === null ? {} : { avatarColor: created.avatar_color }),
            isAdmin: created.is_admin,
            totpEnabled: created.totp_enabled,
            lastSeenAt: null,
            recoveryEmail: created.recovery_email,
            hasPassword: true,
            aiEnabled: created.ai_enabled,
          },
        });
      } catch (err) {
        if ((err as { code?: string }).code === '23505')
          return c.json({ error: 'Username already taken' }, 409);
        throw err;
      }
    },
    ADMIN,
  );

  api.route(
    R['admin.revokeUserSessions'],
    async (c, { params }) => {
      const invalid = badId(c, params);
      if (invalid) return invalid;
      const { id } = params;
      if (id === c.get('userId')) {
        return c.json({ error: 'Use your account settings to end your own sessions.' }, 400);
      }
      const before = await target(id);
      if (!before) return c.json({ error: 'User not found' }, 404);
      const unconfirmed = unconfirmedAdmin(c);
      if (unconfirmed) return unconfirmed;
      // The epoch makes a session that is loading right now fail its next check; destroyUser removes the rows.
      // The trusted devices go too: otherwise a stolen browser would sign in again without the second factor.
      // So do the API tokens (specs/api/api-tokens.md): they do not follow the epoch, they are checked by hash.
      // And the passkeys: one added by whoever was in the account would open it again, with no password.
      const passkeys = await deps.db.transaction().execute(async (trx) => {
        await trx.selectFrom('users').select('id').where('id', '=', id).forUpdate().execute();
        await bumpSessionEpoch(trx, id);
        await trx.deleteFrom('trusted_devices').where('user_id', '=', id).execute();
        await trx.deleteFrom('api_tokens').where('user_id', '=', id).execute();
        // Nor what would let them in again from a mail already on its way.
        await trx.deleteFrom('password_reset_tokens').where('user_id', '=', id).execute();
        await trx.deleteFrom('email_otp_tokens').where('user_id', '=', id).execute();
        await dropPendingRecoveryEmail(trx, id);
        return removePasskeys(trx, id);
      });
      const gone = await endSessions(id);
      reviewNotice(c, id);
      await logAdminChange(c, 'admin_sessions_revoke', { id, username: before.username });
      notifyAccessEnded(c, {
        id,
        username: before.username,
        recoveryEmail: before.recovery_email,
        passkeys,
        why: 'revoked',
      });
      return c.json({ ok: true as const, revoked: gone.length });
    },
    ADMIN,
  );

  api.route(
    R['admin.listUserIdentities'],
    async (c, { params }) => {
      const invalid = badId(c, params);
      if (invalid) return invalid;
      if (!(await target(params.id))) return c.json({ error: 'User not found' }, 404);
      return c.json({ identities: [] });
    },
    ADMIN,
  );

  api.route(
    R['admin.unlinkUserIdentity'],
    async (c, { params }) => {
      const invalid = badId(c, params);
      if (invalid) return invalid;
      if (!(await target(params.id))) return c.json({ error: 'User not found' }, 404);
      return c.json({ error: 'Identity not found' }, 404);
    },
    ADMIN,
  );

  // ── The security log ────────────────────────────────────────────────────

  api.route(
    R['admin.getAuthEvents'],
    async (c, { query }) => {
      const { limit, offset } = paging(query, 500);
      const [rows, total] = await Promise.all([
        authEvents(deps.db, query).limit(limit).offset(offset).execute(),
        countAuthEvents(deps.db, query),
      ]);
      return c.json({
        events: rows.map((e) => ({ ...e, created_at: e.created_at.toISOString() })),
        total,
      });
    },
    ADMIN,
  );

  api.route(
    R['admin.exportAuthEvents'],
    async (c, { query }) => {
      const r = deps.auth.limiter.consume(`audit-export:${c.get('userId')}`, EXPORTS_PER_WINDOW, WINDOW_MS);
      if (r.limited) return tooMany(c, r.resetMs, { error: 'Too many downloads. Try again later.' });
      const format = query.format ?? 'csv';
      const at = new Date(deps.auth.now());
      // Written before the file is read, and awaited: a download is always in the log, and in its own file.
      await logAdminChange(c, 'admin_audit_export', { id: null, username: '' });
      const lines =
        format === 'csv'
          ? authEventsCsv(deps.db, query, query.separator === 'semicolon' ? ';' : ',')
          : authEventsJson(deps.db, query);
      return c.body(streamOf(lines, deps.log), 200, {
        'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="plimail-audit-${at.toISOString().slice(0, 10)}.${format}"`,
        'Cache-Control': 'no-store',
      });
    },
    ADMIN,
  );
}
