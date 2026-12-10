// The request chain of specs/api/auth.md#request-chain: CORS, security headers, session, body size,
// CSRF header, screen lock; plus the JSON error and 404 answers.

import type { Logger } from '@plimail/core';
import type { Context, ErrorHandler, MiddlewareHandler, NotFoundHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { BcryptBusyError } from './auth/bcryptPool.ts';
import type { AppEnv } from './env.ts';

export const MB = 1024 * 1024;

/** True when the browser reached us over HTTPS, as the proxy says (Express `req.secure` with trust proxy). */
export function requestIsSecure(c: Context, trustProxy: boolean): boolean {
  if (trustProxy) {
    const fwd = c.req.header('x-forwarded-proto');
    if (fwd) return fwd.split(',')[0]?.trim().toLowerCase() === 'https';
  }
  return new URL(c.req.url).protocol === 'https:';
}

export function corsMiddleware(origin: string): MiddlewareHandler<AppEnv> {
  const handler = cors({ origin, credentials: true });
  // Not for /carddav, whose own OPTIONS answer tells contact apps what it serves.
  return (c, next) => (/^\/carddav(?:\/|$)/.test(c.req.path) ? next() : handler(c, next));
}

/** The WebSocket origin of APP_URL (`wss://host` or `ws://host`), or null without a usable APP_URL. */
export function socketOrigin(appUrl: string | null): string | null {
  if (!appUrl) return null;
  try {
    const u = new URL(appUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return `${u.protocol === 'https:' ? 'wss' : 'ws'}://${u.host}`;
  } catch {
    return null;
  }
}

function contentSecurityPolicy(secure: boolean, socket: string | null): string {
  return `${[
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    // https: stays for the images people write or keep in Écrire and in signatures, shown as written.
    "img-src 'self' data: https: blob:",
    // The app's own /ws only (the WebSocket accepts no other origin); any ws host only without APP_URL (development).
    `connect-src 'self' ${socket ?? `wss:${secure ? '' : ' ws:'}`}`,
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ')};`;
}

/** On every response. A route that sets its own Content-Security-Policy keeps it. */
export function securityHeaders(
  trustProxy: boolean,
  appUrl: string | null = null,
): MiddlewareHandler<AppEnv> {
  const socket = socketOrigin(appUrl);
  return async (c, next) => {
    await next();
    const secure = requestIsSecure(c, trustProxy);
    const headers: Array<[string, string]> = [
      ['X-Content-Type-Options', 'nosniff'],
      ['X-Frame-Options', 'DENY'],
      ['Referrer-Policy', 'same-origin'],
      ['Permissions-Policy', 'camera=(), microphone=(), geolocation=()'],
      ['Content-Security-Policy', contentSecurityPolicy(secure, socket)],
    ];
    // Only behind a proxy that says HTTPS: over plain HTTP it would lock a LAN install out.
    const viaProxy = trustProxy && secure && new URL(c.req.url).protocol !== 'https:';
    if (viaProxy) headers.push(['Strict-Transport-Security', 'max-age=63072000']);
    for (const [k, v] of headers) if (!c.res.headers.has(k)) c.res.headers.set(k, v);
  };
}

export const TOO_LARGE = 'Request too large. Total attachment size must not exceed 25 MB.';

/** Paths whose JSON may carry attachments (25 MB once decoded, about 34 MB of base64). */
const LARGE_BODY = /^\/api\/mail\/(?:send|draft|scheduled)(?:\/|$)/;
export const LARGE_BODY_BYTES = 35 * MB;
/** An attachment upload (`mailSend.uploadAttachment`) is a raw file of at most 25 MB (its route answers its own 413). */
const ATTACHMENT_UPLOAD = /^\/api\/mail\/attachments\/?$/;
export const ATTACHMENT_UPLOAD_BYTES = 26_214_400;
/** The signature image upload is a raw image body of at most 5 MB (its route answers its own 413). */
const IMAGE_UPLOAD = /^\/api\/signature-images\/?$/;
export const IMAGE_UPLOAD_BYTES = 5 * MB;
export const DEFAULT_BODY_BYTES = 1 * MB;
/** A .vcf import (`addressBooks.importContacts`) carries a whole address book, photos included. */
const VCF_IMPORT = /^\/api\/address-books\/[^/]+\/import\/?$/;
export const VCF_IMPORT_BYTES = 6 * MB;
/** A .ics import (`calendar.importIcs`): 5 000 000 characters of iCalendar, as JSON (escaped line ends). */
const ICS_IMPORT = /^\/api\/calendar\/calendars\/[^/]+\/import\/?$/;
export const ICS_IMPORT_BYTES = 12 * MB;
/**
 * Removed upload routes (specs/api/v1-1-empty.md) answer `not_available` without reading the body, so
 * no limit applies: a large import file reads that answer, not a misleading 413 about attachments.
 */
/** A backup restore reads its own upload with its own limit (`BACKUP_MAX_BYTES`, routes/adminBackup.ts). */
const BACKUP_UPLOAD = /^\/api\/admin\/backup\/restore\/?$/;
const UNREAD_UPLOAD = /^\/api\/(?:secure-messages|s\/[^/]+\/reply)\/?$/;
/**
 * A batch of `mailTransfer.import`: base64 messages in JSON. As much as a send, so one message of 25 MB
 * (about 34 MB of base64) fits alone; the web cuts its batches at 4 MB otherwise.
 */
const MAIL_IMPORT = /^\/api\/mail-transfer\/import\/?$/;
export const MAIL_IMPORT_BYTES = LARGE_BODY_BYTES;

/**
 * 1 MB everywhere, 35 MB on send, draft, scheduled and an mbox import batch, 6 MB on a .vcf import, 12 MB on a .ics import. Those answer 401 to a signed-out
 * request before reading its body, so nobody can make the server buffer 35 MB without signing in.
 */
export function bodyLimits(): MiddlewareHandler<AppEnv> {
  const onError = (c: Context) => c.json({ error: TOO_LARGE }, 413);
  const small = bodyLimit({ maxSize: DEFAULT_BODY_BYTES, onError });
  const large = bodyLimit({ maxSize: LARGE_BODY_BYTES, onError });
  const image = bodyLimit({
    maxSize: IMAGE_UPLOAD_BYTES,
    onError: (c) => c.json({ error: 'The image may be at most 5 MB' }, 413),
  });
  const attachment = bodyLimit({
    maxSize: ATTACHMENT_UPLOAD_BYTES,
    onError: (c) => c.json({ error: 'Attachment too large', maxBytes: ATTACHMENT_UPLOAD_BYTES }, 413),
  });
  const vcf = bodyLimit({
    maxSize: VCF_IMPORT_BYTES,
    onError: (c) => c.json({ error: 'The file may be at most 5 MB' }, 413),
  });
  const mailImport = bodyLimit({
    maxSize: MAIL_IMPORT_BYTES,
    onError: (c) => c.json({ error: 'The batch may be at most 35 MB: send fewer or smaller messages' }, 413),
  });
  const icsImport = bodyLimit({
    maxSize: ICS_IMPORT_BYTES,
    onError: (c) => c.json({ error: 'The file may be at most 5 MB' }, 413),
  });
  return async (c, next) => {
    if (!c.req.path.startsWith('/api/')) return next();
    if (ICS_IMPORT.test(c.req.path) && c.req.method === 'POST') {
      if (!c.get('session').userId) return c.json({ error: 'Not authenticated' }, 401);
      return icsImport(c, next);
    }
    if (MAIL_IMPORT.test(c.req.path) && c.req.method === 'POST') {
      if (!c.get('session').userId) return c.json({ error: 'Not authenticated' }, 401);
      return mailImport(c, next);
    }
    if (VCF_IMPORT.test(c.req.path) && c.req.method === 'POST') {
      if (!c.get('session').userId) return c.json({ error: 'Not authenticated' }, 401);
      return vcf(c, next);
    }
    if (LARGE_BODY.test(c.req.path)) {
      if (!c.get('session').userId) return c.json({ error: 'Not authenticated' }, 401);
      return large(c, next);
    }
    if (ATTACHMENT_UPLOAD.test(c.req.path) && c.req.method === 'POST') {
      if (!c.get('session').userId) return c.json({ error: 'Not authenticated' }, 401);
      return attachment(c, next);
    }
    if (IMAGE_UPLOAD.test(c.req.path) && c.req.method === 'POST') return image(c, next);
    if (UNREAD_UPLOAD.test(c.req.path) && c.req.method === 'POST') return next();
    if (BACKUP_UPLOAD.test(c.req.path) && c.req.method === 'POST') {
      if (!c.get('session').userId) return c.json({ error: 'Not authenticated' }, 401);
      return next();
    }
    return small(c, next);
  };
}

const CSRF_SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * `auth.deviceLogin` and its enrollment steps set no cookie, read none, and their answers are readable by the
 * caller only: no CSRF header needed.
 */
const DEVICE_LOGIN = /^\/api\/auth\/device-login(?:\/enrollment\/(?:setup|enable))?\/?$/;

/**
 * A mutating /api request must carry X-Requested-With (any value), which a cross-site form cannot set. Not
 * needed with a device or API token: a browser never attaches `Authorization: Bearer` on its own (a cross-site
 * page would need a CORS preflight the server refuses), so the header proves the caller holds the token.
 */
export const csrfGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (CSRF_SAFE.has(c.req.method) || c.req.header('x-requested-with')) return next();
  const session = c.get('session');
  if (session.deviceId || session.apiToken || DEVICE_LOGIN.test(c.req.path)) return next();
  return c.json({ error: 'Missing required X-Requested-With header' }, 403);
};

/**
 * Sent by the web app with the id of the user its page shows. When another user's session is now the active
 * one of the browser (switched in another tab), the request is refused instead of acting for that user.
 */
export const EXPECTED_USER_HEADER = 'x-plimail-user';
export const USER_SWITCHED = 'user_switched';

export const USER_REQUIRED = 'user_required';

/** Sign-in steps and the browser-session routes act for nobody yet (or for the browser): no header needed. */
const NO_EXPECTED_USER =
  /^\/api\/(?:auth\/(?:register|login|2fa\/[a-z-]+(?:\/[a-z-]+)?|forgot-password|reset-password|browser-sessions(?:\/.*)?)|passkeys\/login\/(?:options|verify))\/?$/;

export const expectedUserGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  const expected = c.req.header(EXPECTED_USER_HEADER);
  const session = c.get('session');
  // A device or API token names its own user; the header is for browsers.
  const userId = session.deviceId || session.apiToken ? undefined : session.userId;
  if (expected && userId && expected !== userId) {
    return c.json({ error: 'Another user is active in this browser', code: USER_SWITCHED }, 409);
  }
  // A browser with several users (bundle cookie): a change must say which user it is for. Legacy browsers never
  // get the bundle, so they are not asked.
  if (
    !expected &&
    userId &&
    session.retained.size > 0 &&
    !CSRF_SAFE.has(c.req.method) &&
    !NO_EXPECTED_USER.test(c.req.path)
  ) {
    return c.json({ error: 'Missing required X-Plimail-User header', code: USER_REQUIRED }, 428);
  }
  return next();
};

/** What a locked session may still reach: the lock screen, unlock, sign out. Compared without the query. */
export const LOCK_ALLOWED = new Set([
  '/api/auth/unlock',
  '/api/auth/logout',
  '/api/auth/browser-sessions/logout-all',
  '/api/auth/me',
  '/api/health',
  '/api/version',
]);

/** The recipient side of a secure message acts for someone with no account here and reads no session. */
const SESSIONLESS = /^\/api\/s\/[^/]+\/(?:meta|open|reply)$/;

export const screenLockGate: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get('session').data.locked && !LOCK_ALLOWED.has(c.req.path) && !SESSIONLESS.test(c.req.path)) {
    return c.json({ error: 'Locked', locked: true }, 423);
  }
  return next();
};

export const notFound: NotFoundHandler<AppEnv> = (c) => c.json({ error: 'Not found' }, 404);

export function errorHandler(log: Logger): ErrorHandler<AppEnv> {
  return (err, c) => {
    if (err instanceof HTTPException && err.status < 500) {
      return c.json({ error: err.message || 'Bad request' }, err.status);
    }
    if (err instanceof BcryptBusyError) {
      log.warn({ method: c.req.method, path: c.req.path }, 'password hashing is saturated');
      c.header('Retry-After', '5');
      return c.json({ error: 'Too many requests, try again shortly' }, 429);
    }
    log.error({ err, method: c.req.method, path: c.req.path }, 'unhandled route error');
    return c.json({ error: 'Internal server error' }, 500);
  };
}
