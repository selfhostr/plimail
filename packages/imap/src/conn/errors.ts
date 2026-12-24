// Error text extraction and classification (SPEC.md rules 22-25, 77, 79).

import type { SyncErrorReason } from '@plimail/contract';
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

/**
 * imapflow's refusal to go on without STARTTLS, in words that say what to do; any other error as it is. The
 * account's error shows this text: an account that worked in clear must not just stop.
 */
export function startTlsMissing(err: unknown, host: string): unknown {
  const e = err as { tlsFailed?: unknown; message?: unknown } | null;
  if (
    e?.tlsFailed !== true ||
    !/^(Server does not support STARTTLS|STARTTLS is not possible)/.test(String(e.message))
  )
    return err;
  return Object.assign(new Error(startTlsMissingText(host), { cause: err }), { tlsFailed: true });
}

export const startTlsMissingText = (host: string): string =>
  `${host} offers no encryption (STARTTLS), so the password was not sent. Use its TLS port (993), or, if the ` +
  'server is yours, ask the administrator to accept mail servers without encryption, then turn on ' +
  '"Don\'t verify the server certificate" for this account.';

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

const TLS_FAILURE =
  /certificate|self[- ]signed|\b(?:START)?TLS\b|\bSSL\b|ERR_SSL|ERR_TLS|wrong version number|EPROTO|altnames|handshake|CERT_|UNABLE_TO_(GET|VERIFY)/i;
const TIMEOUT = /ETIMEDOUT|ESOCKETTIMEDOUT|timed out|timeout/i;
const UNREACHABLE =
  /ENOTFOUND|EAI_AGAIN|EAI_NONAME|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EHOSTDOWN|getaddrinfo/i;
const CONNECTION_LOST =
  /ECONNRESET|EPIPE|ECONNABORTED|socket hang up|connection (closed|reset|lost)|unexpected close|closed unexpectedly/i;

/**
 * The account's error as one of the fixed `SyncErrorReason` codes the accounts contract shows, from its
 * stored code and the error text, first match wins: the code's own reason (sign-in problems), a login the
 * server refused, then TLS, a timeout, an unreachable host, a dropped connection, a busy server.
 */
export function syncErrorReason(code: string | null | undefined, text: string): SyncErrorReason {
  if (code === 'ms_imap_disabled_personal' || code === 'ms_imap_disabled_work') return 'imap_disabled';
  if (code === 'oauth_reauth') return 'oauth_sign_in';
  if (code === 'oauth_app_config') return 'oauth_app';
  if (code === 'auth_failed' || isAuthFailure(text)) return 'auth_refused';
  if (TLS_FAILURE.test(text)) return 'tls';
  if (TIMEOUT.test(text)) return 'timeout';
  if (UNREACHABLE.test(text)) return 'unreachable';
  if (CONNECTION_LOST.test(text)) return 'connection_lost';
  if (isConnectionRefusal(text)) return 'server_busy';
  return 'unknown';
}

/** Connect-level failure classes that drive the ladders. */
export function failureClass(text: string): 'auth' | 'refusal' | 'other' {
  if (isAuthFailure(text)) return 'auth';
  if (isConnectionRefusal(text)) return 'refusal';
  return 'other';
}

/** What an IMAP server said (imapflow's errors), as opposed to the database, SMTP or anything else. */
export function fromImapServer(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as Record<string, unknown>;
  // nodemailer's SMTP errors carry a numeric responseCode; imapflow's never do
  if (typeof e.responseCode === 'number') return false;
  return (
    e.authenticationFailed === true ||
    typeof e.responseText === 'string' ||
    typeof e.serverResponseCode === 'string' ||
    typeof e.responseStatus === 'string'
  );
}

/** Not a verdict on the password: the server is busy, down, or has the mailbox locked. */
const LOGIN_TRANSIENT =
  /\[(INUSE|SERVERBUG|UNAVAILABLE)\]|unavailable|internal error|server error|timed? ?out/i;

/**
 * What a failed login says about the password. `refused`: the server said so in words `isAuthFailure` knows.
 * `unclear`: it refused the login in other words (an expired password, a disabled mailbox): one alone may be
 * anything, a second in a row counts as refused. Null: nothing about the password. Only for deciding whether an
 * open session may stay; the lockout ladder keeps to the narrow `isAuthFailure`.
 */
export function loginVerdict(err: unknown): 'refused' | 'unclear' | null {
  if (!fromImapServer(err)) return null;
  const text = extractImapError(err);
  if (isAuthFailure(text)) return 'refused';
  if ((err as ErrLike).authenticationFailed !== true) return null;
  return isConnectionRefusal(text) || SERVER_LIMIT.test(text) || LOGIN_TRANSIENT.test(text)
    ? null
    : 'unclear';
}

/**
 * A failure of the session itself: it no longer works, or the IMAP server refused a login or the
 * connection. Anything else (a timeout of one account's work, a pool that had no session free, an
 * auth-looking text from another protocol) is that account's own.
 */
export function sessionFailure(err: unknown, client: { usable: boolean }): boolean {
  if (!client.usable) return true;
  return fromImapServer(err) && failureClass(extractImapError(err)) !== 'other';
}
