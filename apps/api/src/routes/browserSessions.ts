// Several Plimail users signed in on one browser (specs/api/auth.md#browser-sessions). `connect.sid` stays the
// one session every request, and the WebSocket, acts for; the bundle cookie (`plimail.sessions`) lists the
// other signed-in sessions of this browser, so the user can switch between them without signing in again.
// Each bundle entry is a signed session id checked against the store and the user's session epoch on every
// read; nothing here trusts the cookie beyond its HMAC. A session id never leaves the server, only its handle.
import { authRoutes } from '@plimail/contract';
import { logAuthEvent } from '../auth/events.ts';
import { authUser, clearDeviceCookie, clientIp, forgetDevice, USER_COLUMNS } from '../auth/http.ts';
import { sessionEpochOf } from '../auth/sessionEpoch.ts';
import { requestIsSecure } from '../middleware.ts';
import type { Api } from '../route.ts';
import {
  bundleIdsFromCookieHeader,
  clearSessionCookie,
  SESSION_IDLE_MS,
  type SessionData,
  serializeBundleCookie,
} from '../session.ts';
import { sessionHandle } from './authSessions.ts';
import { byId, type Ctx } from './helpers.ts';

/** How many users may be signed in on one browser through `auth.addBrowserSession`. */
export const MAX_BROWSER_SESSIONS = 5;
const HANDLE_RE = /^[0-9a-f]{32}$/;
const NOT_FOUND = 'Session not found';

/** The 403 for a request authenticated by a device token: browser sessions belong to browsers only. */
export function deviceRefusal(c: Ctx): Response | null {
  return c.get('session').deviceId
    ? c.json({ error: 'Browser sessions are for browsers', code: 'device_session' }, 403)
    : null;
}

/** A signed-in session of this browser, checked: unexpired, user row present, epoch current. */
export type BrowserEntry = { id: string; data: SessionData; userId: string; active: boolean };

/**
 * The signed-in sessions of this browser: the active one first (when signed in), then the bundle's, in
 * order. Dead entries are skipped; a second session of a user already listed is ended (a sign-in again
 * over a bundled session of the same user leaves one behind).
 */
export async function browserEntries(c: Ctx): Promise<BrowserEntry[]> {
  const { config, sessions, users } = c.get('deps');
  const session = c.get('session');
  const bundle = bundleIdsFromCookieHeader(c.req.header('cookie'), config.sessionSecret);
  const activeId = session.id && session.userId ? session.id : null;
  const ids = activeId ? [activeId, ...bundle.filter((id) => id !== activeId)] : bundle;
  const out: BrowserEntry[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const data = id === activeId ? session.data : (await sessions.get(id))?.data;
    const userId = data?.userId;
    if (!data || !userId) continue;
    const user = await users.find(userId);
    if (!user || user.sessionEpoch !== sessionEpochOf(data)) continue;
    if (seen.has(userId)) {
      // Never the active one: it comes first.
      await sessions.destroy(id);
      continue;
    }
    seen.add(userId);
    out.push({ id, data, userId, active: id === activeId });
  }
  // The cap holds however the users got here (a plain sign-in over a bundled session adds one): the last ones
  // of the bundle go, ended on the server, never just left out of the cookie while still alive.
  while (out.length > MAX_BROWSER_SESSIONS) {
    const last = out[out.length - 1];
    if (!last || last.active) break;
    out.pop();
    await sessions.destroy(last.id);
    c.get('deps').hub.closeSession(last.id, 'Unauthorized');
  }
  return out;
}

/**
 * A session leaving the active place (parked by `add`, or switched away from) loses its recent
 * re-authentication: the 10-minute grace of `requireReauth` means "who is at this keyboard signed in as this
 * user moments ago", which a switch makes untrue. The stored row is rewritten without `reauthAt`.
 */
export async function forgetReauth(c: Ctx, id: string, data: SessionData): Promise<void> {
  if (data.reauthAt === undefined) return;
  const { sessions } = c.get('deps');
  const copy = { ...data };
  delete copy.reauthAt;
  await sessions.update(id, copy, new Date(Date.now() + SESSION_IDLE_MS));
}

/**
 * `auth.lock` locks the whole browser: every signed-in session of the bundle is marked locked too (and its
 * sockets closed), so neither a sign-out on the lock screen nor a switch gets past it. Each one then needs
 * its own user's PIN (or a sign-in again).
 */
export async function lockBundle(c: Ctx): Promise<void> {
  if (c.get('session').deviceId) return;
  const { config, sessions, hub } = c.get('deps');
  const current = c.get('session').id;
  for (const id of bundleIdsFromCookieHeader(c.req.header('cookie'), config.sessionSecret)) {
    if (id === current) continue;
    const stored = await sessions.get(id);
    if (!stored?.data.userId || stored.data.locked === true) continue;
    await sessions.update(id, { ...stored.data, locked: true }, stored.expiresAt);
    hub.closeSession(id, 'Locked');
  }
}

/** Ends every session of the bundle but the request's own, and clears the bundle cookie (failed unlock). */
export async function endBundle(c: Ctx): Promise<void> {
  const { config, sessions, hub } = c.get('deps');
  const current = c.get('session').id;
  const ids = bundleIdsFromCookieHeader(c.req.header('cookie'), config.sessionSecret);
  for (const id of ids) {
    if (id === current) continue;
    await sessions.destroy(id);
    hub.closeSession(id, 'Unauthorized');
  }
  if (ids.length) writeBundle(c, [], null);
}

/**
 * Sends the bundle cookie for `ids`. A bundle holding nothing but the active session is cleared: one user
 * on the browser is the plain single-session case.
 */
function writeBundle(c: Ctx, ids: readonly string[], activeId: string | null): void {
  const { config } = c.get('deps');
  const keep = ids.length === 1 && ids[0] === activeId ? [] : ids;
  const hadCookie = bundleIdsFromCookieHeader(c.req.header('cookie'), config.sessionSecret).length > 0;
  if (!keep.length && !hadCookie) return;
  const secure = requestIsSecure(c, config.trustProxy);
  c.header('Set-Cookie', serializeBundleCookie(keep, config.sessionSecret, secure, Date.now()), {
    append: true,
  });
}

/** After `auth.logout`: the ended session leaves the bundle cookie, the other users stay signed in. */
export function dropFromBundle(c: Ctx, sessionId: string): void {
  const { config } = c.get('deps');
  const bundle = bundleIdsFromCookieHeader(c.req.header('cookie'), config.sessionSecret);
  if (!bundle.includes(sessionId)) return;
  writeBundle(
    c,
    bundle.filter((id) => id !== sessionId),
    null,
  );
}

export function registerBrowserSessionRoutes(api: Api): void {
  const R = byId(authRoutes);
  const { deps } = api;

  const profiles = async (entries: BrowserEntry[]) => {
    if (!entries.length) return new Map<string, ReturnType<typeof authUser>>();
    const rows = await deps.db
      .selectFrom('users')
      .select([...USER_COLUMNS])
      .where(
        'id',
        'in',
        entries.map((e) => e.userId),
      )
      .execute();
    return new Map(rows.map((r) => [r.id, authUser(r)]));
  };

  /** On the user of `subject`; `actor` is the user who was active in the browser, when one was. */
  const logEvent = (c: Ctx, type: string, subject: SessionData, actor: SessionData | null) =>
    logAuthEvent(deps.db, deps.log, type, {
      userId: subject.userId ?? null,
      username: subject.username ?? null,
      actorUsername: typeof actor?.username === 'string' ? actor.username : null,
      ip: clientIp(c),
      success: true,
    });

  const find = (entries: BrowserEntry[], handle: string) =>
    HANDLE_RE.test(handle) ? entries.find((e) => sessionHandle(e.id) === handle) : undefined;

  /** What `auth.logout` does to a user's traces in this browser, for a session that is not the request's. */
  const endUser = async (c: Ctx, userId: string, pushEndpoint: unknown) => {
    await forgetDevice(c, userId);
    if (typeof pushEndpoint === 'string' && pushEndpoint) {
      await deps.db
        .deleteFrom('push_subscriptions')
        .where('user_id', '=', userId)
        .where('endpoint', '=', pushEndpoint)
        .execute()
        .catch((err) => deps.log.error({ err }, 'removing the push subscription at logout failed'));
    }
    void deps.auth.mail.disconnectUser(userId);
  };

  const endStored = async (id: string) => {
    await deps.sessions.destroy(id);
    deps.hub.closeSession(id, 'Unauthorized');
  };

  const endActive = (c: Ctx) => {
    const session = c.get('session');
    const id = session.id;
    session.destroy();
    if (id) session.afterSave.push(() => deps.hub.closeSession(id, 'Unauthorized'));
    c.header('Set-Cookie', clearSessionCookie(requestIsSecure(c, deps.config.trustProxy)), { append: true });
  };

  api.route(R['auth.browserSessions'], async (c) => {
    const entries = await browserEntries(c);
    const users = await profiles(entries);
    const sessions = entries.flatMap((e) => {
      const user = users.get(e.userId);
      return user
        ? [{ id: sessionHandle(e.id), active: e.active, locked: e.data.locked === true, user }]
        : [];
    });
    writeBundle(
      c,
      entries.map((e) => e.id),
      c.get('session').id,
    );
    return c.json({ sessions, max: MAX_BROWSER_SESSIONS }, 200);
  });

  api.route(R['auth.addBrowserSession'], async (c) => {
    const refused = deviceRefusal(c);
    if (refused) return refused;
    const session = c.get('session');
    const entries = await browserEntries(c);
    if (entries.length >= MAX_BROWSER_SESSIONS) {
      return c.json({ error: 'Too many users signed in on this browser' }, 409);
    }
    const id = session.id;
    if (!id || !entries.some((e) => e.id === id)) return c.json({ error: 'Not authenticated' }, 401);
    // The current user stays signed in, in the bundle; the browser has no active session until the next
    // sign-in (or a switch back).
    await forgetReauth(c, id, session.data);
    void logEvent(c, 'session_parked', session.data, null);
    session.retain(id);
    session.detach();
    writeBundle(
      c,
      entries.map((e) => e.id),
      null,
    );
    c.header('Set-Cookie', clearSessionCookie(requestIsSecure(c, deps.config.trustProxy)), { append: true });
    return c.json({ ok: true as const }, 200);
  });

  api.route(R['auth.switchBrowserSession'], async (c, { params }) => {
    const refused = deviceRefusal(c);
    if (refused) return refused;
    const session = c.get('session');
    const entries = await browserEntries(c);
    const target = find(entries, params.id.toLowerCase());
    if (!target) return c.json({ error: NOT_FOUND }, 404);
    const user = (await profiles([target])).get(target.userId);
    if (!user) return c.json({ error: NOT_FOUND }, 404);
    if (!target.active) {
      // The signed-in session it leaves stays signed in; a pending one (a sign-in stopped at the second
      // factor) is ended, as a new sign-in would.
      const current = entries.find((e) => e.active);
      if (current) {
        session.retain(current.id);
        await forgetReauth(c, current.id, current.data);
      }
      session.adopt(target.id, target.data);
      // No re-authentication carried over: a sensitive change right after a switch asks for the password.
      delete session.data.reauthAt;
      void logEvent(c, 'session_switch', target.data, current?.data ?? null);
      writeBundle(
        c,
        entries.map((e) => e.id),
        target.id,
      );
    }
    return c.json({ user, locked: target.data.locked === true }, 200);
  });

  api.route(R['auth.logoutBrowserSession'], async (c, { params, body }) => {
    const refused = deviceRefusal(c);
    if (refused) return refused;
    const entries = await browserEntries(c);
    const target = find(entries, params.id.toLowerCase());
    if (!target) return c.json({ error: NOT_FOUND }, 404);
    await endUser(c, target.userId, body?.pushEndpoint);
    if (target.active) {
      endActive(c);
      clearDeviceCookie(c);
    } else {
      await endStored(target.id);
      void logEvent(c, 'session_logout_other', target.data, c.get('session').data);
    }
    writeBundle(
      c,
      entries.filter((e) => e !== target).map((e) => e.id),
      null,
    );
    return c.json({ ok: true as const, wasActive: target.active }, 200);
  });

  api.route(R['auth.logoutAllBrowserSessions'], async (c, { body }) => {
    const refused = deviceRefusal(c);
    if (refused) return refused;
    const session = c.get('session');
    const entries = await browserEntries(c);
    for (const e of entries) await endUser(c, e.userId, body?.pushEndpoint);
    // Every id the browser holds, checked or not: nothing of this browser stays signed in.
    const bundle = bundleIdsFromCookieHeader(c.req.header('cookie'), deps.config.sessionSecret);
    for (const id of bundle) if (id !== session.id) await endStored(id);
    endActive(c);
    clearDeviceCookie(c);
    writeBundle(c, [], null);
    return c.json({ ok: true as const, count: entries.length }, 200);
  });
}
