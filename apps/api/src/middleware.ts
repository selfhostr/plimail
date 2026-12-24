// The request chain of specs/api/auth.md#request-chain: CORS, security headers, session, body size,
// CSRF header, screen lock; plus the JSON error and 404 answers.

import { type Logger, ServerBusyError } from '@plimail/core';
import type { Context, ErrorHandler, MiddlewareHandler, NotFoundHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { BcryptBusyError } from './auth/bcryptPool.ts';
import type { AppEnv } from './env.ts';
import { serverBusy } from './guards.ts';
import { AUTH_REFUSALS_LOGGED, loggedPath, type RefusalLog } from './refusalLog.ts';

export const MB = 1024 * 1024;

/** True when the browser reached us over HTTPS, as the proxy says (Express `req.secure` with trust proxy). */
export function requestIsSecure(c: Context, trustProxy: boolean): boolean {
  if (trustProxy) {
    const fwd = c.req.header('x-forwarded-proto');
    if (fwd) return fwd.split(',')[0]?.trim().toLowerCase() === 'https';
  }
  return new URL(c.req.url).protocol === 'https:';
}

const originOf = (url: string | undefined): URL | null => {
  try {
    return url ? new URL(url) : null;
  } catch {
    return null;
  }
};

/**
 * The address of our page that sent the request, as the browser itself writes it (`Origin`, else `Referer`, which our
 * Referrer-Policy keeps for our own pages): its scheme is right even when the proxy says nothing. Null when the page
 * is not ours or nothing tells.
 */
export function browserPage(c: Context, appUrl: string | null): URL | null {
  const page = originOf(c.req.header('origin')) ?? originOf(c.req.header('referer'));
  if (!page) return null;
  const ours = page.origin === appUrl || page.host === c.req.header('host');
  if (page.protocol === 'https:') return ours ? page : null;
  // A proxy may hide the name the browser used. A request sent over HTTPS carries Sec-Fetch-Site; over HTTP it does not.
  if (page.protocol === 'http:' && (ours || !c.req.header('sec-fetch-site'))) return page;
  return null;
}

type SchemeConfig = { trustProxy: boolean; appUrl: string | null };

/**
 * Whether a cookie may carry `Secure`. The proxy says so, or the browser does. Never because APP_URL is https alone:
 * a browser on plain HTTP drops a `Secure` cookie, and whoever opens Plimail that way on their own network could not
 * sign in any more. Null when nothing tells, on a site that is https: a cookie sent then could undo a `Secure` one.
 */
export function cookieIsSecure(c: Context, config: SchemeConfig): boolean | null {
  if (requestIsSecure(c, config.trustProxy)) return true;
  const page = browserPage(c, config.appUrl);
  if (page) return page.protocol === 'https:';
  return config.appUrl?.startsWith('https:') ? null : false;
}

/**
 * The bots' own API (specs/api/chat-bots.md): a program with a bearer token, no browser. It reads no cookie and no
 * session, needs no X-Requested-With, and answers no CORS (a web page may not call it).
 */
export const BOT_API = /^\/api\/bot(?:\/|$)/;

export function corsMiddleware(origin: string): MiddlewareHandler<AppEnv> {
  const handler = cors({ origin, credentials: true });
  // Not for /carddav, whose own OPTIONS answer tells contact apps what it serves. Not for /api/bot: no CORS.
  return (c, next) =>
    /^\/carddav(?:\/|$)/.test(c.req.path) || BOT_API.test(c.req.path) ? next() : handler(c, next);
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

/**
 * What `connect-src` adds for the LiveKit server of the voice rooms (`LIVEKIT_PUBLIC_URL`, a `ws(s)://` origin):
 * livekit-client opens a WebSocket on it and calls it over HTTP. Nothing without one.
 */
export function mediaSources(publicUrl: string | null): string {
  if (!publicUrl) return '';
  try {
    const u = new URL(publicUrl);
    if (u.protocol === 'wss:' || u.protocol === 'https:') return ` wss://${u.host} https://${u.host}`;
    if (u.protocol === 'ws:' || u.protocol === 'http:') return ` ws://${u.host} http://${u.host}`;
  } catch {
    // an address that does not parse adds nothing
  }
  return '';
}

function contentSecurityPolicy(secure: boolean, socket: string | null, media: string): string {
  return `${[
    "default-src 'self'",
    // The voice rooms run their noise reduction as WebAssembly; this allows no JavaScript eval.
    `script-src 'self'${media && " 'wasm-unsafe-eval'"}`,
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    // https: stays for the images people write or keep in Écrire and in signatures, shown as written.
    "img-src 'self' data: https: blob:",
    // The app's own /ws only (the WebSocket accepts no other origin); any ws host only without APP_URL (development).
    `connect-src 'self' ${socket ?? `wss:${secure ? '' : ' ws:'}`}${media}`,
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
  livekitPublicUrl: string | null = null,
): MiddlewareHandler<AppEnv> {
  const socket = socketOrigin(appUrl);
  const media = mediaSources(livekitPublicUrl);
  return async (c, next) => {
    await next();
    const secure = requestIsSecure(c, trustProxy);
    const headers: Array<[string, string]> = [
      ['X-Content-Type-Options', 'nosniff'],
      ['X-Frame-Options', 'DENY'],
      ['Referrer-Policy', 'same-origin'],
      // The microphone for the voice notes and the voice rooms, the camera and the screen for the rooms.
      ['Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self), geolocation=()'],
      ['Content-Security-Policy', contentSecurityPolicy(secure, socket, media)],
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
/** An attachment upload (`mailSend.uploadAttachment`, and `ai.uploadFile`) is a raw file of at most 25 MB (its route answers its own 413). */
const ATTACHMENT_UPLOAD = /^\/api\/(?:mail\/attachments|ai\/files)\/?$/;
export const ATTACHMENT_UPLOAD_BYTES = 26_214_400;
/** The signature image upload is a raw image body of at most 5 MB (its route answers its own 413). */
const IMAGE_UPLOAD = /^\/api\/signature-images\/?$/;
export const IMAGE_UPLOAD_BYTES = 5 * MB;
export const DEFAULT_BODY_BYTES = 1 * MB;
/** A chat photo (`chat.uploadPhoto`) is a raw image of at most 5 MB (its route answers its own 413 too). */
const CHAT_PHOTO_UPLOAD = /^\/api\/chat\/profile\/photo\/?$/;
export const CHAT_PHOTO_BYTES = 5 * MB;
/** A chat webhook posts one short message (specs/api/chat.md#chatwebhookingress). */
export const CHAT_WEBHOOK_BODY_BYTES = 64 * 1024;
/** Every request of a bot (`/api/bot/*`), read before its token is checked. */
export const BOT_BODY_BYTES = 128 * 1024;
/** The webhook of LiveKit (specs/api/chat-rooms.md#livekit-webhook): a short JSON event, checked by its token. */
export const CHAT_ROOMS_WEBHOOK = /^\/api\/chat\/rooms\/livekit-webhook$/;
export const CHAT_ROOMS_WEBHOOK_BYTES = 64 * 1024;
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
/** A chat file upload (`chat.uploadAttachment`): a raw file of at most CHAT_ATTACHMENT_MAX_BYTES. */
const CHAT_UPLOAD = /^\/api\/chat\/conversations\/[^/]+\/attachments\/?$/;

export function bodyLimits(chatAttachmentBytes = 26_214_400): MiddlewareHandler<AppEnv> {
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
  const chatHook = bodyLimit({
    maxSize: CHAT_WEBHOOK_BODY_BYTES,
    onError: (c) => c.json({ error: 'Request too large' }, 413),
  });
  const bot = bodyLimit({
    maxSize: BOT_BODY_BYTES,
    onError: (c) => c.json({ error: 'Request too large' }, 413),
  });
  const roomsHook = bodyLimit({
    maxSize: CHAT_ROOMS_WEBHOOK_BYTES,
    onError: (c) => c.json({ error: 'Request too large' }, 413),
  });
  const chatPhoto = bodyLimit({
    maxSize: CHAT_PHOTO_BYTES,
    onError: (c) => c.json({ error: 'The photo may be at most 5 MB', maxBytes: CHAT_PHOTO_BYTES }, 413),
  });
  const chatUpload = bodyLimit({
    maxSize: chatAttachmentBytes,
    onError: (c) =>
      c.json(
        { error: 'File too large', code: 'chat_attachment_too_large', maxBytes: chatAttachmentBytes },
        413,
      ),
  });
  const icsImport = bodyLimit({
    maxSize: ICS_IMPORT_BYTES,
    onError: (c) => c.json({ error: 'The file may be at most 5 MB' }, 413),
  });
  const limited: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (!c.req.path.startsWith('/api/')) return next();
    if (BOT_API.test(c.req.path)) return bot(c, next);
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
    if (CHAT_UPLOAD.test(c.req.path) && c.req.method === 'POST') {
      if (!c.get('session').userId) return c.json({ error: 'Not authenticated' }, 401);
      // Without a declared length the route reads it itself, once it is the person's turn and never past the limit
      // (chat/fileTransfer.ts `readUpload`): `bodyLimit` would first hold it whole.
      return c.req.raw.headers.has('content-length') ? chatUpload(c, next) : next();
    }
    if (ATTACHMENT_UPLOAD.test(c.req.path) && c.req.method === 'POST') {
      if (!c.get('session').userId) return c.json({ error: 'Not authenticated' }, 401);
      return attachment(c, next);
    }
    if (IMAGE_UPLOAD.test(c.req.path) && c.req.method === 'POST') return image(c, next);
    if (CHAT_PHOTO_UPLOAD.test(c.req.path) && c.req.method === 'PUT') {
      if (!c.get('session').userId) return c.json({ error: 'Not authenticated' }, 401);
      return chatPhoto(c, next);
    }
    if (UNREAD_UPLOAD.test(c.req.path) && c.req.method === 'POST') return next();
    if (BACKUP_UPLOAD.test(c.req.path) && c.req.method === 'POST') {
      if (!c.get('session').userId) return c.json({ error: 'Not authenticated' }, 401);
      return next();
    }
    if (CHAT_WEBHOOK_INGRESS.test(c.req.path) && c.req.method === 'POST') return chatHook(c, next);
    if (CHAT_ROOMS_WEBHOOK.test(c.req.path) && c.req.method === 'POST') return roomsHook(c, next);
    return small(c, next);
  };
  return async (c, next) => {
    const out = await limited(c, next);
    // An over-size answer is sent before the body is read: the server then drops that connection, so a client
    // that kept it for its next request would fail with "other side closed" (chat.photo, over 5 MB).
    const res = out ?? c.res;
    if (res.status === 413) res.headers.set('Connection', 'close');
    return out;
  };
}

const CSRF_SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * `auth.deviceLogin` and its enrollment steps set no cookie, read none, and their answers are readable by the
 * caller only: no CSRF header needed.
 */
const DEVICE_LOGIN = /^\/api\/auth\/device-login(?:\/enrollment\/(?:setup|enable))?\/?$/;

/**
 * `chat.webhookIngress` (specs/api/chat.md#chatwebhookingress) is called by monitoring tools, not by a browser
 * page: the secret token in its URL is the credential, and it reads no session, so a forged cross-site POST
 * gains nothing it could not do with the URL itself.
 */
export const CHAT_WEBHOOK_INGRESS = /^\/api\/chat\/hooks\/[^/]+$/;

/**
 * A mutating /api request must carry X-Requested-With (any value), which a cross-site form cannot set. Not
 * needed with a device or API token: a browser never attaches `Authorization: Bearer` on its own (a cross-site
 * page would need a CORS preflight the server refuses), so the header proves the caller holds the token.
 */
export function csrfGuard(refusals: RefusalLog): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (CSRF_SAFE.has(c.req.method) || c.req.header('x-requested-with')) return next();
    // The bots' API reads no cookie: only its bearer token (a browser never attaches one on its own) opens it.
    if (BOT_API.test(c.req.path)) return next();
    const session = c.get('session');
    if (session.deviceId || session.apiToken || DEVICE_LOGIN.test(c.req.path)) return next();
    if (CHAT_WEBHOOK_INGRESS.test(c.req.path) && c.req.method === 'POST') return next();
    // LiveKit's server is no browser: its token, bound to the body, is the credential (chat/livekit.ts readWebhook).
    if (CHAT_ROOMS_WEBHOOK.test(c.req.path) && c.req.method === 'POST') return next();
    // A refusal otherwise leaves no trace. The auth routes of `logAuthRefusals` log their own (once).
    if (!AUTH_REFUSALS_LOGGED.test(c.req.path)) refusals.warn(c, 403, undefined, 'csrf header missing');
    return c.json({ error: 'Missing required X-Requested-With header' }, 403);
  };
}

/** What a locked session may still reach: the lock screen, unlock, sign out. Compared without the query. */
export const LOCK_ALLOWED = new Set([
  '/api/auth/unlock',
  '/api/auth/logout',
  '/api/auth/me',
  '/api/health',
  '/api/version',
]);

/** The recipient side of a secure message acts for someone with no account here and reads no session. */
const SESSIONLESS = /^\/api\/s\/[^/]+\/(?:meta|open|reply)$/;

export const screenLockGate: MiddlewareHandler<AppEnv> = async (c, next) => {
  const path = c.req.path;
  if (
    c.get('session').data.locked &&
    !LOCK_ALLOWED.has(path) &&
    !SESSIONLESS.test(path) &&
    !CHAT_WEBHOOK_INGRESS.test(path)
  ) {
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
      log.warn({ method: c.req.method, path: loggedPath(c) }, 'password hashing is saturated');
      c.header('Retry-After', '5');
      return c.json({ error: 'Too many requests, try again shortly' }, 429);
    }
    // logged by the guard that ran the request for its user
    if (err instanceof ServerBusyError) return serverBusy(c);
    log.error({ err, method: c.req.method, path: loggedPath(c) }, 'unhandled route error');
    return c.json({ error: 'Internal server error' }, 500);
  };
}
