// `Authorization: Bearer <device token>` on `/api` (specs/api/auth.md#device-tokens): the native apps'
// alternative to the session cookie. Only a bearer value starting `plmd_` is ours (others, such as the
// monitoring token of /api/health, go the cookie way untouched). Precedence: a request with a device token is
// authenticated by the token alone. It must not also carry the session cookie (400 `ambiguous_credentials`): one request, one identity.
// A bad token answers 401 `invalid_token` on every path, so the app knows to sign in again. The session the
// routes see is built from the token and never stored: no cookie is ever sent on such a request.
import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../env.ts';
import { NOT_AUTHENTICATED } from '../guards.ts';
import { readCookie, SESSION_COOKIE, Session } from '../session.ts';
import {
  bearerToken,
  DEFAULT_DEVICE_LIFETIMES,
  deviceSessionId,
  isBearerHeader,
  moveDeviceEpoch,
  revokeDevice,
  verifyDeviceToken,
} from './deviceTokens.ts';
import { logAuthEvent } from './events.ts';
import { clientIp } from './http.ts';
import { sessionEpochOf } from './sessionEpoch.ts';

export const AMBIGUOUS_CREDENTIALS = 'ambiguous_credentials';
export const INVALID_TOKEN = 'invalid_token';
export const BEARER_NOT_ALLOWED = 'bearer_not_allowed';

/** The cookie sign-in steps: they start a browser session, which a device-token request never holds. */
const COOKIE_SIGN_IN =
  /^\/api\/(?:auth\/(?:register|login|device-login|2fa\/[a-z-]+(?:\/[a-z-]+)?)|passkeys\/login\/(?:options|verify))\/?$/;

/**
 * The session step of the request chain: a bearer request is authenticated by its device token, anything else
 * goes to the cookie session middleware.
 */
export function sessionOrBearer(
  cookieSession: MiddlewareHandler<{ Variables: { session: Session } }>,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const header = c.req.header('authorization');
    if (!isBearerHeader(header)) return cookieSession(c as never, next);
    const deps = c.get('deps');
    if (readCookie(c.req.header('cookie'), SESSION_COOKIE) !== null) {
      return c.json(
        { error: 'Send either the session cookie or a bearer token, not both', code: AMBIGUOUS_CREDENTIALS },
        400,
      );
    }
    if (COOKIE_SIGN_IN.test(c.req.path)) {
      return c.json({ error: 'Already signed in with a device token', code: BEARER_NOT_ALLOWED }, 400);
    }
    const token = bearerToken(header);
    const ip = clientIp(c);
    const device = token
      ? await verifyDeviceToken(deps.db, token, {
          now: deps.auth.now(),
          ip,
          lifetimes: deps.config.deviceLifetimes ?? DEFAULT_DEVICE_LIFETIMES,
          // A replaced token used after its grace: it was copied, so the device was revoked. Its sockets close.
          onReuse: (reused) => {
            deps.hub.closeSession(deviceSessionId(reused.id), 'Unauthorized');
            void logAuthEvent(deps.db, deps.log, 'device_token_reuse', {
              userId: reused.userId,
              ip,
              success: false,
            });
          },
        })
      : null;
    const user = device
      ? await deps.db
          .selectFrom('users')
          .select(['username', 'is_admin'])
          .where('id', '=', device.userId)
          .executeTakeFirst()
      : undefined;
    if (!device || !user) {
      c.header('WWW-Authenticate', 'Bearer error="invalid_token"');
      return c.json({ error: NOT_AUTHENTICATED, code: INVALID_TOKEN }, 401);
    }
    const sessionId = deviceSessionId(device.id);
    const session = new Session(sessionId, {
      userId: device.userId,
      username: user.username,
      isAdmin: user.is_admin,
      sessionEpoch: device.epoch,
    });
    session.deviceId = device.id;
    c.set('session', session);
    await next();

    try {
      if (session.destroyed) {
        // A sign out (auth.logout, the PIN failure that signs out) says so explicitly: the token ends with it,
        // whatever happened to the epoch meanwhile. A guard that destroyed the session because the epoch moved
        // is not a sign out: the token is already dead by its epoch, unless its own password change moved it.
        if (session.signedOut) await revokeDevice(deps.db, device.userId, device.id);
        deps.hub.closeSession(sessionId, 'Unauthorized');
      } else if (session.data.userId === device.userId && sessionEpochOf(session.data) > device.epoch) {
        // This request changed the user's own password: the device stays signed in, as a cookie session does.
        await moveDeviceEpoch(deps.db, device.id, sessionEpochOf(session.data));
      }
    } finally {
      for (const hook of session.afterSave) hook();
    }
  };
}
