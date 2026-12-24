// Authentication guards (specs/api/auth.md#authentication-guards).
import { asUser } from '@plimail/core';
import type { MiddlewareHandler } from 'hono';
import { sessionEpochOf } from './auth/sessionEpoch.ts';
import type { AppEnv, UserDirectory, UserRecord } from './env.ts';
import type { Session } from './session.ts';

export const NOT_AUTHENTICATED = 'Not authenticated';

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
  return asUser(user.id, next);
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
  return asUser(userId, next);
};
