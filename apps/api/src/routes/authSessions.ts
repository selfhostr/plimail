// The user's own sessions and security log (specs/api/auth.md#authsessions to #authevents): list the
// signed-in sessions, end one or all the others, read one's own `auth_events`. Every row is looked up
// among the session user's own (INV-24); a session id never leaves the server, only a hash of it.
import { createHash } from 'node:crypto';
import { authRoutes } from '@plimail/contract';
import { sql } from 'kysely';
import { revokeOtherDevices } from '../auth/deviceTokens.ts';
import { logAuthEvent } from '../auth/events.ts';
import { clientIp, forgetOtherDevices } from '../auth/http.ts';
import { stillActing } from '../auth/securityNotice.ts';
import type { Api } from '../route.ts';
import { SESSION_IDLE_MS, type UserSession } from '../session.ts';
import { byId, type Ctx } from './helpers.ts';

export const EVENTS_DEFAULT_LIMIT = 50;
export const EVENTS_MAX_LIMIT = 100;
const HANDLE_RE = /^[0-9a-f]{32}$/;

/** The public handle of a session: 128 bits of SHA-256 of its id. The id itself is a bearer secret. */
export function sessionHandle(sessionId: string): string {
  return createHash('sha256').update(sessionId).digest('hex').slice(0, 32);
}

const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

function view(s: UserSession, currentId: string | null) {
  // The rolling expiry is moved at most once a minute (pgSessionStore TOUCH_SLACK_MS): close enough.
  const lastSeen = Math.max(s.createdAt.getTime(), s.expiresAt.getTime() - SESSION_IDLE_MS);
  return {
    id: sessionHandle(s.id),
    current: s.id === currentId,
    createdAt: s.createdAt.toISOString(),
    lastSeenAt: new Date(lastSeen).toISOString(),
    ip: text(s.data.signInIp),
    userAgent: text(s.data.signInUserAgent),
  };
}

export function registerAuthSessionRoutes(api: Api): void {
  const R = byId(authRoutes);
  const { deps } = api;

  const logEvent = (c: Ctx, type: string) =>
    logAuthEvent(deps.db, deps.log, type, {
      userId: c.get('userId'),
      username: c.get('session').data.username ?? null,
      ip: clientIp(c),
      success: true,
    });

  api.route(R['auth.sessions'], async (c) => {
    const current = c.get('session').id;
    const rows = (await deps.sessions.listUser(c.get('userId'))).map((s) => view(s, current));
    rows.sort(
      (a, b) =>
        Number(b.current) - Number(a.current) ||
        b.lastSeenAt.localeCompare(a.lastSeenAt) ||
        a.id.localeCompare(b.id),
    );
    return c.json({ sessions: rows }, 200);
  });

  api.route(R['auth.revokeOtherSessions'], async (c) => {
    const userId = c.get('userId');
    const keep = c.get('session').id ?? undefined;
    // First: a browser signed out below must not come back with the password alone.
    await forgetOtherDevices(c, userId);
    const removed = await deps.sessions.destroyUser(userId, keep);
    // The native apps' device tokens too, but the one of this request (specs/api/auth.md#device-tokens).
    const devices = await revokeOtherDevices(deps.db, userId, c.get('session').deviceId ?? undefined);
    deps.hub.closeUser(userId, keep);
    const revoked = removed.length + devices.length;
    if (revoked) void logEvent(c, 'sessions_revoked');
    return c.json({ ok: true as const, revoked }, 200);
  });

  api.route(R['auth.revokeSession'], async (c, { params }) => {
    const handle = params.id.toLowerCase();
    const notFound = () => c.json({ error: 'Session not found' }, 404);
    if (!HANDLE_RE.test(handle)) return notFound();
    // Only the user's own sessions are searched: another user's handle is "not found" (INV-24).
    const target = (await deps.sessions.listUser(c.get('userId'))).find(
      (s) => sessionHandle(s.id) === handle,
    );
    if (!target) return notFound();
    if (target.id === c.get('session').id) {
      return c.json({ error: 'This is the current session: sign out instead' }, 400);
    }
    await deps.sessions.destroy(target.id);
    deps.hub.closeSession(target.id, 'Unauthorized');
    void logEvent(c, 'session_revoked');
    return c.json({ ok: true as const }, 200);
  });

  api.route(R['auth.stillActing'], async (c) =>
    c.json({ items: await stillActing(deps.db, c.get('userId')) }, 200),
  );

  api.route(R['auth.events'], async (c, { query }) => {
    let limit = EVENTS_DEFAULT_LIMIT;
    if (query.limit !== undefined) {
      const n = Number(query.limit);
      if (!Number.isInteger(n) || n < 1) return c.json({ error: 'limit must be a positive integer' }, 400);
      limit = Math.min(n, EVENTS_MAX_LIMIT);
    }
    let before: Date | null = null;
    if (query.before !== undefined) {
      before = new Date(query.before);
      if (!query.before || Number.isNaN(before.getTime())) {
        return c.json({ error: 'before must be an ISO 8601 date' }, 400);
      }
    }
    let q = deps.db
      .selectFrom('auth_events')
      .select(['id', 'event_type', 'ip', 'success', 'created_at'])
      .where('user_id', '=', c.get('userId'));
    if (before) q = q.where('created_at', '<', sql<Date>`${before.toISOString()}::timestamptz`);
    const rows = await q.orderBy('created_at', 'desc').orderBy('id', 'desc').limit(limit).execute();
    return c.json(
      {
        events: rows.map((r) => ({
          id: String(r.id),
          type: r.event_type,
          at: new Date(r.created_at).toISOString(),
          ip: r.ip ?? null,
          // auth_events has no user agent column (old schema, shared with the old backend).
          userAgent: null,
          success: r.success,
        })),
      },
      200,
    );
  });
}
