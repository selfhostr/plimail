// Authentication guards (specs/api/auth.md#authentication-guards).
import { asUser, ServerBusyError } from '@plimail/core';
import { NOT_SENT } from '@plimail/smtp';
import type { Context, MiddlewareHandler, Next } from 'hono';
import { sessionEpochOf } from './auth/sessionEpoch.ts';
import type { AppEnv, UserDirectory, UserRecord } from './env.ts';
import { loggedPath } from './refusalLog.ts';
import type { Session } from './session.ts';

export const NOT_AUTHENTICATED = 'Not authenticated';

/** `503 server_busy` (contract ServerBusyBody): no database connection came free for the request in time. */
export function serverBusy(c: Context): Response {
  c.header('Retry-After', String(ServerBusyError.retryAfter));
  return c.json({ error: 'The server is busy, try again in a moment', code: 'server_busy' as const }, 503);
}

/**
 * The failure this route is about to answer has a reason of its own (the mail server refused the message): it is told as it
 * is, even when a query of the same request also found no connection.
 */
export function keepsItsWords(c: Context): void {
  c.set('saysWhy', true);
}

/**
 * A failure that says nothing: a 500 with `error` alone (or `not_sent` beside it), or no JSON at all. Any other answer means something the reader
 * acts on, and stays as it is: `check_sent` (a 500: the message may already have gone, "try again" would send it
 * twice), a 502, 503 or 504 (the mail server's part), any key beside `error`.
 */
async function saysNothing(res: Response): Promise<boolean> {
  if (res.status !== 500) return false;
  const body: unknown = await res
    .clone()
    .json()
    .catch(() => null);
  if (typeof body !== 'object' || body === null) return true;
  return Object.entries(body).every(([k, v]) => k === 'error' || (k === 'code' && v === NOT_SENT));
}

/**
 * The rest of the request for this user (asUser). When one of its queries found no connection in time and its route
 * could only say that something failed, the answer is `503 server_busy`; logged once, here.
 */
export async function runForUser(c: Context, userId: string, next: Next): Promise<void> {
  let busy = false;
  await asUser(userId, next, () => {
    busy = true;
  });
  if (!busy) return;
  const failed = c.res.status >= 500;
  if (!c.get('saysWhy') && (await saysNothing(c.res))) c.res = serverBusy(c);
  c.get('deps').log.warn(
    { userId, method: c.req.method, path: loggedPath(c), failed },
    'no free database connection for a request: too many slow ones at once',
  );
}

/**
 * The signed-in user of a session, or null: no `userId`, the user row is gone, or the session was
 * signed in before its user's sessions were last revoked (auth/sessionEpoch.ts).
 */
export async function sessionUser(users: UserDirectory, session: Session): Promise<UserRecord | null> {
  const userId = session.userId;
  if (!userId) return null;
  const user = await users.find(userId);
  if (!user || user.sessionEpoch !== sessionEpochOf(session.data)) return null;
  return user;
}

/** Signed in, and the session still valid for the user row; else the session ends and the answer is 401. */
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const session = c.get('session');
  if (!session.userId) return c.json({ error: NOT_AUTHENTICATED }, 401);
  const { users } = c.get('deps');
  const user = await sessionUser(users, session);
  if (!user) {
    session.destroy();
    return c.json({ error: NOT_AUTHENTICATED }, 401);
  }
  users.touchLastSeen(user.id);
  c.set('userId', user.id);
  await runForUser(c, user.id, next);
};

/** Admin rights are re-read from the database on every request, so a revoked admin is stopped at once. */
export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const session = c.get('session');
  const userId = session.userId;
  if (!userId) return c.json({ error: NOT_AUTHENTICATED }, 401);
  const { users } = c.get('deps');
  const user = await users.find(userId);
  if (!user?.isAdmin) return c.json({ error: 'Admin access required' }, 403);
  // A revoked session (password changed or reset since it signed in) is signed out, as in requireAuth.
  if (user.sessionEpoch !== sessionEpochOf(session.data)) {
    session.destroy();
    return c.json({ error: NOT_AUTHENTICATED }, 401);
  }
  users.touchLastSeen(userId);
  c.set('userId', userId);
  await runForUser(c, userId, next);
};
