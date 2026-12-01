// Authentication guards (specs/api/auth.md#authentication-guards).
import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from './env.ts';

export const NOT_AUTHENTICATED = 'Not authenticated';

/** Signed in, and the user row still exists; else the session ends and the answer is 401. */
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const session = c.get('session');
  const userId = session.userId;
  if (!userId) return c.json({ error: NOT_AUTHENTICATED }, 401);
  const { users } = c.get('deps');
  if (!(await users.find(userId))) {
    session.destroy();
    return c.json({ error: NOT_AUTHENTICATED }, 401);
  }
  users.touchLastSeen(userId);
  c.set('userId', userId);
  return next();
};

/** Admin rights are re-read from the database on every request, so a revoked admin is stopped at once. */
export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const userId = c.get('session').userId;
  if (!userId) return c.json({ error: NOT_AUTHENTICATED }, 401);
  const { users } = c.get('deps');
  const user = await users.find(userId);
  if (!user?.isAdmin) return c.json({ error: 'Admin access required' }, 403);
  users.touchLastSeen(userId);
  c.set('userId', userId);
  return next();
};
