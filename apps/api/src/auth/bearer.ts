// `Authorization: Bearer <device token>` on `/api` (specs/api/auth.md#device-tokens): the native apps'
// alternative to the session cookie. Only a bearer value starting `plmd_` is ours (others, such as the
// monitoring token of /api/health, go the cookie way untouched). Precedence: a request with a device token is
// authenticated by the token alone. It must not also carry the session cookie (400 `ambiguous_credentials`): one request, one identity.
// A bad token answers 401 `invalid_token` on every path, so the app knows to sign in again. The session the
// routes see is built from the token and never stored: no cookie is ever sent on such a request.
// A bearer value starting `plm_` is a personal API token (specs/api/api-tokens.md), with the same precedence and
// the same 401 when it is bad; the routes then answer it only through auth/apiTokenAllowlist.ts.
import type { Context, MiddlewareHandler, Next } from 'hono';
import type { AppEnv } from '../env.ts';
import { NOT_AUTHENTICATED } from '../guards.ts';
import { readCookie, SESSION_COOKIE, Session } from '../session.ts';
import { isApiTokenHeader, verifyApiToken } from './apiTokens.ts';
import {
  bearerToken,
  DEFAULT_DEVICE_LIFETIMES,
  deviceReuseHandler,
  deviceSessionId,
  isBearerHeader,
  moveDeviceEpoch,
  revokeDevice,
  verifyDeviceToken,
} from './deviceTokens.ts';
import { clientIp, tooMany } from './http.ts';
import { rateLimitAddress } from './limits.ts';
import { sessionEpochOf } from './sessionEpoch.ts';

export const AMBIGUOUS_CREDENTIALS = 'ambiguous_credentials';
export const INVALID_TOKEN = 'invalid_token';
export const BEARER_NOT_ALLOWED = 'bearer_not_allowed';
export const INVALID_API_TOKEN = 'Invalid or expired API token';

/** Bad API tokens one address may send per window before it gets 429 (a good one hands its hit back). */
export const API_TOKEN_FAILURE_LIMIT = { max: 30, windowMs: 15 * 60 * 1000 };
/** Requests one API token may make per window. */
export const API_TOKEN_RATE_LIMIT = { max: 300, windowMs: 60 * 1000 };

/** The cookie sign-in steps (QR sign-in completion included): they start a browser session, which a device-token request never holds. */
const COOKIE_SIGN_IN =
  /^\/api\/(?:auth\/(?:register|login|device-login(?:\/enrollment\/(?:setup|enable))?|2fa\/[a-z-]+(?:\/[a-z-]+)?|qr\/logins\/[^/]+\/poll)|passkeys\/login\/(?:options|verify))\/?$/;

/**
 * The session step of the request chain: a bearer request is authenticated by its device token, anything else
 * goes to the cookie session middleware.
 */
export function sessionOrBearer(
  cookieSession: MiddlewareHandler<{ Variables: { session: Session } }>,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const header = c.req.header('authorization');
    if (isApiTokenHeader(header)) return apiTokenSession(c, next, header);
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
          onReuse: (reused) =>
            deviceReuseHandler(
              () => deps.db,
              deps.log,
              (id) => deps.hub.closeSession(id, 'Unauthorized'),
            )(reused, ip),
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
    session.deviceTokenHash = device.tokenHash;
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

/**
 * A request with `Authorization: Bearer plm_...`: the session the routes see is built from the API token, never
 * stored, and carries `apiToken`, which the route gate reads. No CSRF header is needed (a browser never sends
 * the header on its own) and there is no screen lock to honour (nothing is stored).
 */
async function apiTokenSession(c: Context<AppEnv>, next: Next, header: string | undefined) {
  const deps = c.get('deps');
  if (readCookie(c.req.header('cookie'), SESSION_COOKIE) !== null) {
    return c.json(
      { error: 'Send either the session cookie or a bearer token, not both', code: AMBIGUOUS_CREDENTIALS },
      400,
    );
  }
  const ip = clientIp(c);
  const failures = `api-token-fail:${rateLimitAddress(ip)}`;
  const { limiter } = deps.auth;
  const attempt = limiter.consume(failures, API_TOKEN_FAILURE_LIMIT.max, API_TOKEN_FAILURE_LIMIT.windowMs);
  if (attempt.limited) {
    return tooMany(c, attempt.resetMs, {
      error: 'Too many attempts. Try again later.',
      code: 'rate_limited',
    });
  }
  const token = bearerToken(header);
  const auth = token ? await verifyApiToken(deps.db, token, { now: deps.auth.now(), ip }) : null;
  if (!auth) {
    c.header('WWW-Authenticate', 'Bearer error="invalid_token"');
    return c.json({ error: INVALID_API_TOKEN, code: INVALID_TOKEN }, 401);
  }
  limiter.release(failures);
  const rate = limiter.consume(
    `api-token:${auth.id}`,
    API_TOKEN_RATE_LIMIT.max,
    API_TOKEN_RATE_LIMIT.windowMs,
  );
  if (rate.limited) {
    return tooMany(c, rate.resetMs, { error: 'Too many requests with this API token', code: 'rate_limited' });
  }
  // Never an admin: a token reaches no admin route, and the routes it reaches show it nothing an admin sees more.
  const session = new Session(`api-token:${auth.id}`, {
    userId: auth.userId,
    username: auth.username,
    isAdmin: false,
    sessionEpoch: auth.epoch,
  });
  session.apiToken = auth;
  c.set('session', session);
  await next();
}
