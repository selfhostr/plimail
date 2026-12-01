// The access token an OAuth account sends with (specs/api/mail-send.md, "SMTP transport"), and what a
// send route answers when it cannot have one.
import { type OAuthTokenSource, SendError } from '@plimail/smtp';

const REAUTH_TEXT = {
  oauth_reauth: 'The sign-in of this account has expired or was revoked. Please reconnect your account.',
  oauth_app_config:
    'The mail provider rejected this server’s OAuth app. An administrator has to check its OAuth settings.',
} as const;

/**
 * A fresh access token, or: a SendError 502 with `code` (and `accountErrorCode`, which pauses a scheduled
 * send as `needs_reauth`) when the refresh failed for good; the refresh error itself when it may be
 * transient (a send route answers 500, a scheduled send retries).
 */
export async function sendAccessToken(
  tokens: OAuthTokenSource,
  accountId: string,
  forceRefresh = false,
): Promise<string> {
  try {
    return await tokens.getAccessToken(accountId, { forceRefresh });
  } catch (err) {
    const code = (err as { accountErrorCode?: unknown } | null)?.accountErrorCode;
    if (code === 'oauth_reauth' || code === 'oauth_app_config') {
      throw Object.assign(new SendError(502, REAUTH_TEXT[code], code), { accountErrorCode: code });
    }
    throw err;
  }
}
