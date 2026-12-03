// Error text extraction and classification (SPEC.md rules 22-25, 77, 79).

import { scrubEmails } from '@plimail/core';
import type { AccountErrorCode } from '../events/events.ts';

export type { AccountErrorCode };

/** The pool is full and stayed full for the acquire timeout: busy, not a failure (routes answer 503). */
export class PoolExhaustedError extends Error {
  readonly poolExhausted = true;
  constructor() {
    super('IMAP connections busy, please retry');
    this.name = 'PoolExhaustedError';
  }
}

/** A cooldown is armed: fail fast instead of paying a login the provider will refuse. */
export class ProviderRefusingError extends Error {
  readonly providerRefusing = true;
  readonly until: number;
  constructor(until: number) {
    super('IMAP provider is refusing connections, retry later');
    this.until = until;
    this.name = 'ProviderRefusingError';
  }
}

/**
 * The IMAP server could not be reached: a connect, greeting, TLS or socket failure, as opposed to a refusal
 * (ProviderRefusingError) or a server answer. Raised on the on-demand paths (pool lease, fresh login) so a caller
 * tells "unreachable" from the other failures by this flag, not by parsing imapflow's text. `cause` is the original
 * error, `code` its code when it had one, and `message` the same text extractImapError gave it.
 */
export class ServerUnreachableError extends Error {
  readonly unreachable = true;
  readonly code: string | undefined;
  constructor(cause: unknown) {
    super(extractImapError(cause), { cause });
    this.name = 'ServerUnreachableError';
    this.code = errorCodes(cause)[0];
  }
}

const UNREACHABLE_CODES = new Set([
  // network and DNS
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  // imapflow: socket, connect, greeting and TLS upgrade deadlines, a close right after connecting, before the greeting or during the TLS handshake
  'ETIMEOUT',
  'CONNECT_TIMEOUT',
  'GREETING_TIMEOUT',
  'UPGRADE_TIMEOUT',
  'ClosedAfterConnectTLS',
  'ClosedAfterConnectText',
  // TLS
  'EPROTO',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);
const UNREACHABLE_CODE_PREFIX = /^(ERR_SSL_|ERR_TLS_)/;

/** The `code` of an error and of the errors it wraps (`cause`, AggregateError members), outermost first. */
function errorCodes(err: unknown, depth = 0): string[] {
  if (!err || typeof err !== 'object' || depth > 4) return [];
  const e = err as { code?: unknown; cause?: unknown; errors?: unknown };
  const own = typeof e.code === 'string' ? [e.code] : [];
  const inner = Array.isArray(e.errors) ? e.errors.flatMap((x) => errorCodes(x, depth + 1)) : [];
  return [...own, ...errorCodes(e.cause, depth + 1), ...inner];
}

/** True for an error that says the server could not be reached (already typed, or by its code). */
export function isServerUnreachable(err: unknown): boolean {
  if (err instanceof ServerUnreachableError) return true;
  return errorCodes(err).some((c) => UNREACHABLE_CODES.has(c) || UNREACHABLE_CODE_PREFIX.test(c));
}

/** The error as a ServerUnreachableError when it is one, else untouched. Never wraps twice. */
export function normalizeUnreachable<E>(err: E): E | ServerUnreachableError {
  if (err instanceof ServerUnreachableError || !isServerUnreachable(err)) return err;
  return new ServerUnreachableError(err);
}

/** A leased connection received nothing for the stall timeout; it was force-closed. */
export class StallError extends Error {
  constructor(ms: number) {
    super(`IMAP command timed out: nothing received for ${Math.round(ms / 1000)}s`);
    this.name = 'StallError';
  }
}

export class TimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TimeoutError';
  }
}

type ErrLike = {
  message?: unknown;
  response?: unknown;
  responseText?: unknown;
  serverResponseCode?: unknown;
  authenticationFailed?: unknown;
  serverResponse?: unknown;
  code?: unknown;
  errors?: unknown;
};

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);

function responseText(response: unknown): string | undefined {
  if (!response || typeof response !== 'object') return undefined;
  const attrs = (response as { attributes?: unknown }).attributes;
  if (!Array.isArray(attrs)) return undefined;
  for (const a of attrs) {
    if (a && typeof a === 'object' && (a as { type?: unknown }).type === 'TEXT') {
      const v = str((a as { value?: unknown }).value);
      if (v) return v;
    }
  }
  return undefined;
}

/**
 * imapflow throws "Command failed" for every server refusal; the useful part is the server's own
 * text. Every classifier below runs on this string, never on `err.message`.
 */
export function extractImapError(err: unknown): string {
  if (err == null) return 'Unknown error';
  if (typeof err !== 'object') return String(err);
  const e = err as ErrLike;
  if (err instanceof AggregateError || Array.isArray(e.errors)) {
    const reasons = (Array.isArray(e.errors) ? e.errors : []).map((r) => extractImapError(r)).filter(Boolean);
    if (reasons.length > 0) return reasons.join('; ');
    if (str(e.code)) return e.code as string;
  }
  const text = responseText(e.response) ?? str(e.responseText);
  const code = str(e.serverResponseCode);
  if (text) {
    const withCode = code ? `[${code}] ${text}` : text;
    if (e.authenticationFailed && typeof e.response === 'string' && e.response !== text) {
      return `${withCode} (${e.response})`;
    }
    return withCode;
  }
  if (e.authenticationFailed && str(e.response)) {
    const r = e.response as string;
    return code ? `[${code}] ${r}` : r;
  }
  return str(e.serverResponse) ?? str(e.message) ?? String(err);
}

/**
 * `extractImapError` for a log line: the server's auth answer often repeats the login address, so
 * addresses are masked. Stored and user-facing errors keep the unmasked text (the user's own account).
 */
export function imapErrorForLog(err: unknown): string {
  return scrubEmails(extractImapError(err));
}

const REFUSAL =
  /\[LIMIT\]|connection not available|too many|maximum number|number of connections|rate limit|temporarily|try again|connection limit|over quota|throttl/i;
const AUTH =
  /\[AUTHENTICATIONFAILED\]|authentication failed|invalid credentials|invalid (user|login|password)|login failed|password incorrect|\[AUTHORIZATIONFAILED\]/i;
const SERVER_LIMIT =
  /\[LIMIT\]|\[UNAVAILABLE\]|throttl|rate limit|too many|maximum number|connection limit|over quota|bandwidth|temporar|try again/i;

/**
 * A provider saying "not now". A timeout is deliberately not one, at connect or mid-operation: a slow
 * server has not refused, and a refusal blocks every login of the account (ProviderRefusingError) for a while.
 */
export const isConnectionRefusal = (text: string): boolean => REFUSAL.test(text);
/** Kept narrow on purpose: a false positive locks the account out for 5 minutes or more. */
export const isAuthFailure = (text: string): boolean => AUTH.test(text);
export const isServerLimitFailure = (text: string): boolean => isAuthFailure(text) || SERVER_LIMIT.test(text);
export const isThrottled = (text: string): boolean => /throttl/i.test(text);

const OAUTH_REAUTH_AADSTS = [50076, 50079, 50133, 50173, 65001, 70000, 70008, 70043, 700082];
const OAUTH_APP_AADSTS = [50011, 50194, 70002, 500011, 700016, 7000112, 7000215, 7000222, 7000218];

function aadsts(text: string): number | null {
  const m = /AADSTS(\d+)/.exec(text);
  return m ? Number(m[1]) : null;
}

/** A token refresh failure: terminal (the user or the admin must act) or null for transient. */
export function classifyTokenRefreshError(text: string): 'oauth_reauth' | 'oauth_app_config' | null {
  const code = aadsts(text);
  if (code !== null && OAUTH_REAUTH_AADSTS.includes(code)) return 'oauth_reauth';
  if (code !== null && OAUTH_APP_AADSTS.includes(code)) return 'oauth_app_config';
  if (/\b(invalid_grant|interaction_required|consent_required|login_required)\b/.test(text))
    return 'oauth_reauth';
  if (/\b(invalid_client|unauthorized_client)\b/.test(text)) return 'oauth_app_config';
  return null;
}

const PERSONAL_MS_DOMAIN = /@(outlook|hotmail|live|msn|passport|windowslive)\.[a-z.]+$/i;

export type AccountErrorContext = {
  oauthProvider?: string | null;
  /** Microsoft tenant of the OAuth grant (`consumers` for personal accounts). */
  oauthTenant?: string | null;
  email?: string | null;
  /** A remembered terminal token-refresh failure. */
  terminalRefresh?: { code: AccountErrorCode; text: string } | null;
  /** A token was refreshed within the last 15 minutes. */
  freshToken?: boolean;
};

/** SPEC rule 77, in this order. */
export function classifyAccountError(
  text: string,
  ctx: AccountErrorContext = {},
): { code: AccountErrorCode; text: string } {
  const oauth = ctx.oauthProvider === 'google' || ctx.oauthProvider === 'microsoft';
  if (ctx.oauthProvider === 'microsoft' && /User is authenticated but not connected/i.test(text)) {
    const personal = ctx.oauthTenant === 'consumers' || PERSONAL_MS_DOMAIN.test(ctx.email ?? '');
    return { code: personal ? 'ms_imap_disabled_personal' : 'ms_imap_disabled_work', text };
  }
  if (oauth && (isAuthFailure(text) || /AUTHENTICATE failed/i.test(text))) {
    if (ctx.terminalRefresh) return ctx.terminalRefresh;
    // signing in again right after a refresh would loop
    return { code: ctx.freshToken ? 'connection' : 'oauth_reauth', text };
  }
  if (!oauth && isAuthFailure(text)) return { code: 'auth_failed', text };
  return { code: 'connection', text };
}

/** Connect-level failure classes that drive the ladders. */
export function failureClass(text: string): 'auth' | 'refusal' | 'other' {
  if (isAuthFailure(text)) return 'auth';
  if (isConnectionRefusal(text)) return 'refusal';
  return 'other';
}
