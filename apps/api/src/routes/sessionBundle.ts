// The bundle cookie (`plimail.sessions`) of a browser that once held several users. Nothing creates it any
// more, but one may still arrive: `auth.lock`, a failed unlock and `auth.logout` clean up the sessions it lists.
import { requestIsSecure } from '../middleware.ts';
import { bundleIdsFromCookieHeader, serializeBundleCookie } from '../session.ts';
import type { Ctx } from './helpers.ts';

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
    // As auth.lock does for its own: whoever unlocks has typed the PIN, neither signed in nor confirmed who they are.
    const { reauthAt: _, backupConfirmation: __, ...data } = stored.data;
    await sessions.update(id, { ...data, locked: true }, stored.expiresAt);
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
