// The stable code stored next to `sync_error` (specs/api/accounts.md#error-codes). The front maps the code,
// never the text, to what it tells the user.
import type { AccountErrorCode } from '@plimail/contract';

export type ErrorCode = AccountErrorCode;

export type ClassifiableAccount = {
  oauth_provider: string | null;
  oauth_tenant_id?: string | null;
  email_address: string;
};

export type OauthState = {
  /** Code recorded by the last terminal token-refresh failure, if any. */
  refreshFailure?: 'oauth_reauth' | 'oauth_app_config' | null;
  /** This process got a new access token for the account in the last 15 minutes. */
  freshToken?: boolean;
};

const PERSONAL_MS_DOMAIN = /@(?:outlook|hotmail|live|msn|passport|windowslive)\.[a-z]{2,3}(?:\.[a-z]{2})?$/i;

/** First match wins: Microsoft IMAP off, OAuth, password rejected, else a plain connection error. */
export function classifyAccountError(
  account: ClassifiableAccount,
  detail: string,
  opts: { authFailure?: boolean; oauth?: OauthState } = {},
): ErrorCode {
  const microsoft = account.oauth_provider === 'microsoft';
  if (microsoft && /User is authenticated but not connected/i.test(detail)) {
    const personal =
      account.oauth_tenant_id === 'consumers' || PERSONAL_MS_DOMAIN.test(account.email_address);
    return personal ? 'ms_imap_disabled_personal' : 'ms_imap_disabled_work';
  }
  if (account.oauth_provider) {
    if (opts.authFailure || /AUTHENTICATE failed/i.test(detail)) {
      if (opts.oauth?.refreshFailure) return opts.oauth.refreshFailure;
      // A fresh token the server still rejects is not a sign-in problem: "sign in again" would loop.
      return opts.oauth?.freshToken ? 'connection' : 'oauth_reauth';
    }
    return 'connection';
  }
  return opts.authFailure ? 'auth_failed' : 'connection';
}
