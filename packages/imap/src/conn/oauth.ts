// OAuth accounts (Gmail, Microsoft 365) log in with SASL XOAUTH2. The engine never talks to Google or
// Microsoft: whoever wires it hands in a TokenProvider that owns the refresh token and the refresh.
import { type Logger, scrubEmails } from '@plimail/core';
import { classifyTokenRefreshError, extractImapError, isConnectionRefusal } from './errors.ts';
import type { TokenGate } from './tokenGate.ts';
import type { ImapCredentials } from './types.ts';

export type TokenProvider = {
  /**
   * A usable access token for the account. With `forceRefresh: false` a cached token is fine (refresh
   * it when it expires within a few minutes); with `true` the server just rejected the current one, so
   * refresh now, store the result and return it. Called on every OAuth login (pool sessions included),
   * so it should be cheap when nothing is due. Throw with the provider's error text (`invalid_grant`,
   * `AADSTS70008`, ...) when the refresh fails: terminal errors are told apart from transient ones by it.
   */
  getAccessToken(accountId: string, opts: { forceRefresh: boolean }): Promise<string>;
};

export type OAuthFailureCode = 'oauth_reauth' | 'oauth_app_config';

/**
 * The OAuth login cannot succeed until someone acts: the token was rejected again right after a refresh,
 * the refresh itself failed for good, or the server offers no OAuth mechanism. The message starts with
 * `[AUTHENTICATIONFAILED]` so the connection layer treats it as an auth failure: shown at once and
 * retried only on the auth backoff ladder, never in a loop.
 */
export class OAuthAuthError extends Error {
  readonly code: OAuthFailureCode;
  /**
   * The code is settled (a refresh that failed for good, no OAuth mechanism) and overrides rule 77's
   * classification. A token rejected right after a refresh is not: rule 77 decides it from the text.
   */
  readonly terminal: boolean;
  constructor(code: OAuthFailureCode, detail: string, terminal = true) {
    super(`[AUTHENTICATIONFAILED] ${detail}`);
    this.name = 'OAuthAuthError';
    this.code = code;
    this.terminal = terminal;
  }
}

/** A refresh that cannot succeed until someone acts: the provider's own code first, else its text. */
function refreshFailureCode(err: unknown, text: string): OAuthFailureCode | null {
  const code = (err as { accountErrorCode?: unknown } | null)?.accountErrorCode;
  if (code === 'oauth_reauth' || code === 'oauth_app_config') return code;
  return classifyTokenRefreshError(text);
}

export const isOAuthAccount = (creds: Pick<ImapCredentials, 'oauthProvider'>): boolean =>
  creds.oauthProvider === 'google' || creds.oauthProvider === 'microsoft';

type AuthErrLike = { authenticationFailed?: unknown; response?: unknown; oauthError?: unknown };

/**
 * The server refused the bearer token. imapflow marks a tagged NO/BAD to AUTHENTICATE with
 * `authenticationFailed` and the server text in `response`; Gmail also sends a base64 JSON challenge
 * (`{"status":"401",...}`, kept as `oauthError`), Microsoft only says `AUTHENTICATE failed.`. A
 * throttle phrased as a refusal is not an expired token: refreshing would not help.
 */
export function isTokenRejection(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as AuthErrLike;
  if (e.authenticationFailed !== true) return false;
  if (!e.oauthError && !(typeof e.response === 'string' && e.response.length > 0)) return false;
  return !isConnectionRefusal(extractImapError(err));
}

/**
 * imapflow's own "nothing to log in with": the server advertised neither XOAUTH2 nor OAUTHBEARER, and
 * with no password to offer it gives up before sending anything.
 */
function noOAuthMechanism(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const e = err as AuthErrLike;
  if (e.response || e.oauthError) return false;
  return /Unsupported authentication mechanism|No password configured/.test(err.message);
}

export type OAuthLoginDeps = {
  tokens: TokenGate | undefined;
  accountId: string | undefined;
  log: Logger | undefined;
};

/**
 * Runs `login` with an access token: the provider's, else the one stored with the account. When the
 * server rejects it, refreshes once and retries once; a second rejection throws OAuthAuthError. Never
 * a password: `login` receives a token or is not called.
 */
export async function oauthLogin<T>(
  creds: ImapCredentials,
  deps: OAuthLoginDeps,
  login: (accessToken: string) => Promise<T>,
): Promise<T> {
  const { tokens, accountId, log } = deps;
  const canRefresh = Boolean(tokens && accountId);

  let token: string | undefined;
  if (tokens && accountId) {
    try {
      token = await tokens.get(accountId);
    } catch (err) {
      const text = extractImapError(err);
      const terminal = refreshFailureCode(err, text);
      if (terminal) throw new OAuthAuthError(terminal, `OAuth token refresh failed: ${text}`);
      // transient: the stored token may still be valid
      if (!creds.accessToken) throw err;
      log?.warn({ accountId, err: scrubEmails(text) }, 'OAuth token refresh failed, trying the stored token');
      token = creds.accessToken;
    }
  } else token = creds.accessToken;
  if (!token) throw new OAuthAuthError('oauth_reauth', 'OAuth account has no access token');

  try {
    return await login(token);
  } catch (err) {
    if (noOAuthMechanism(err)) {
      throw new OAuthAuthError(
        'oauth_app_config',
        'The IMAP server offers no OAuth login (XOAUTH2/OAUTHBEARER)',
      );
    }
    if (!isTokenRejection(err)) throw err;
    const text = extractImapError(err);
    if (!canRefresh) throw new OAuthAuthError('oauth_reauth', `OAuth token rejected: ${text}`);
    log?.info({ accountId, err: scrubEmails(text) }, 'OAuth token rejected, refreshing once');
  }

  let fresh: string;
  try {
    fresh = await (tokens as TokenGate).refresh(accountId as string, token);
  } catch (err) {
    const text = extractImapError(err);
    const terminal = refreshFailureCode(err, text);
    if (terminal) throw new OAuthAuthError(terminal, `OAuth token refresh failed: ${text}`);
    throw err;
  }
  try {
    return await login(fresh);
  } catch (err) {
    if (!isTokenRejection(err)) throw err;
    const text = extractImapError(err);
    log?.error({ accountId, err: scrubEmails(text) }, 'OAuth token rejected again right after a refresh');
    throw new OAuthAuthError('oauth_reauth', `OAuth token rejected after a refresh: ${text}`, false);
  }
}

/** The settled code an OAuthAuthError carries, for the classifier's `terminalRefresh`. */
export function oauthTerminal(err: unknown): { code: OAuthFailureCode; text: string } | null {
  return err instanceof OAuthAuthError && err.terminal ? { code: err.code, text: err.message } : null;
}
