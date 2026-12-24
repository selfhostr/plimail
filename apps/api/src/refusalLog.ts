// Warn lines for refused requests (the CSRF guard, the QR sign-in and device login routes), see
// specs/api/auth.md#request-chain. They name the route, never a secret: the path is the route template
// (`/api/s/:token/reply`), or, with no route, the path with every token-like segment masked.

import type { Logger } from '@plimail/core';
import type { Context, MiddlewareHandler } from 'hono';
import { matchedRoutes } from 'hono/route';
import { clientAddress } from './clientAddress.ts';
import type { AppEnv } from './env.ts';

/** QR sign-in, device login and its enrollment steps: every 4xx and 5xx answer is logged. */
export const AUTH_REFUSALS_LOGGED = /^\/api\/auth\/(?:qr\/|device-login(?:\/|$))/;

const UA_MAX = 256;
const CODE_MAX = 64;
/** A path that matched no route is as long as the caller wants. */
const PATH_MAX = 200;
/** Per client address and minute, this many lines; the rest are counted and summed up in one line. */
export const REFUSALS_PER_MINUTE = 20;
const WINDOW_MS = 60_000;
/** Past this many addresses in the table, the oldest windows are summed up early. */
const MAX_ADDRESSES = 10_000;

/** A segment that may be a secret: 12 characters or more, or any segment with a digit and 8 or more. */
const TOKEN_LIKE = /^(?:[^/]{12,}|(?=[^/]*\d)[^/]{8,})$/;

/** The route template the request matched (`/api/auth/invite/:token`), or null when none did. */
function routeTemplate(c: Context): string | null {
  let found: string | null = null;
  for (const r of matchedRoutes(c)) {
    if (r.method !== 'ALL' && !r.path.includes('*')) found = r.path;
  }
  return found;
}

/** The path as logged: the route template, else the path with token-like segments masked. Never the query. */
export function loggedPath(c: Context): string {
  return (
    routeTemplate(c) ??
    c.req.path
      .split('/')
      .map((seg) => (TOKEN_LIKE.test(seg) ? ':redacted' : seg))
      .join('/')
      .slice(0, PATH_MAX)
  );
}

/** The `code` of a JSON error answer, read from a copy (the answer itself is untouched). */
async function errorCode(res: Response): Promise<string | undefined> {
  if (!res.headers.get('content-type')?.includes('application/json')) return undefined;
  try {
    const body: unknown = await res.clone().json();
    const code = body && typeof body === 'object' ? (body as { code?: unknown }).code : undefined;
    return typeof code === 'string' && /^[a-z0-9_]+$/i.test(code) ? code.slice(0, CODE_MAX) : undefined;
  } catch {
    return undefined;
  }
}

export type RefusalLog = {
  warn(
    c: Context<AppEnv>,
    status: number,
    code: string | undefined,
    msg: string,
    extra?: Record<string, unknown>,
  ): void;
};

/**
 * Logs refusals at warn: method, path (see `loggedPath`), status, error code, user agent. Never a header
 * value other than the user agent, a cookie, a token or a body. At most `REFUSALS_PER_MINUTE` lines per
 * client address and minute; past that, one `refusal logs dropped` line with the count when the minute ends.
 */
export function refusalLog(log: Logger, now: () => number = Date.now): RefusalLog {
  const windows = new Map<string, { start: number; count: number; dropped: number }>();
  const close = (ip: string, w: { dropped: number }) => {
    if (w.dropped > 0) log.warn({ ip, dropped: w.dropped }, 'refusal logs dropped');
    windows.delete(ip);
  };
  const sweep = (t: number) => {
    for (const [ip, w] of windows) {
      if (t - w.start >= WINDOW_MS || windows.size > MAX_ADDRESSES) close(ip, w);
    }
  };
  let lastSweep = 0;
  return {
    warn(c, status, code, msg, extra) {
      const t = now();
      if (t - lastSweep >= 1000 || windows.size > MAX_ADDRESSES) {
        lastSweep = t;
        sweep(t);
      }
      let ip = '';
      try {
        ip = clientAddress(c);
      } catch {}
      let w = windows.get(ip);
      if (w && t - w.start >= WINDOW_MS) {
        close(ip, w);
        w = undefined;
      }
      if (!w) {
        w = { start: t, count: 0, dropped: 0 };
        windows.set(ip, w);
      }
      if (w.count >= REFUSALS_PER_MINUTE) {
        w.dropped++;
        return;
      }
      w.count++;
      const fields: Record<string, unknown> = { method: c.req.method, path: loggedPath(c), status, ...extra };
      if (code) fields.code = code;
      fields.userAgent = c.req.header('user-agent')?.slice(0, UA_MAX) ?? null;
      log.warn(fields, msg);
    },
  };
}

/**
 * Logs every answer on the native push registrations: a phone that is refused anywhere in the chain never gets a
 * push and shows nothing. A refusal of someone not signed in, which anyone can cause, counts in `refusals`.
 */
export function logPushRoutes(log: Logger, refusals: RefusalLog): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    await next();
    const status = c.res.status;
    const bearer = !!c.req.header('authorization');
    // Unset when the chain stopped before the session.
    const session = c.get('session') as AppEnv['Variables']['session'] | undefined;
    if (!session?.userId) return refusals.warn(c, status, undefined, 'push route', { bearer });
    log[status >= 400 ? 'warn' : 'info'](
      { method: c.req.method, path: loggedPath(c), status, bearer },
      'push route',
    );
  };
}

/**
 * Logs every 4xx and 5xx answer of the QR sign-in and device login routes, wherever in the chain it was
 * decided (session, body limit, CSRF, the route). A phone or a browser refused there otherwise shows a bare
 * error and the server keeps nothing.
 */
export function logAuthRefusals(refusals: RefusalLog): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    await next();
    if (c.res.status < 400 || !AUTH_REFUSALS_LOGGED.test(c.req.path)) return;
    refusals.warn(c, c.res.status, await errorCode(c.res), 'auth route refused');
  };
}
