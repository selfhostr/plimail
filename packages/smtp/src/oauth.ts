import type Mail from 'nodemailer/lib/mailer/index.js';
import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';
import { isSmtpAuthDisabled } from './errors.ts';
import { type FailoverOptions, type StagedError, sendWithRetry } from './transport.ts';

// Sending from an OAuth account (Gmail, Microsoft 365) with SASL XOAUTH2 (specs/api/mail-send.md, "SMTP
// transport"). This package never talks to Google or Microsoft: apps/api hands in the access token,
// fresh, from the same TokenProvider the IMAP engine uses. The connection itself still goes through
// guard.ts (`sendWithRetry` then `createSmtpTransport`), so SMTP_DISABLED refuses it before anything.

/** Same shape as the IMAP engine's TokenProvider (packages/imap, conn/oauth.ts), declared here on purpose. */
export type OAuthTokenSource = {
  getAccessToken(accountId: string, opts: { forceRefresh: boolean }): Promise<string>;
};

export const isOAuthProvider = (provider: string | null | undefined): provider is 'google' | 'microsoft' =>
  provider === 'google' || provider === 'microsoft';

/**
 * The server refused the bearer token at AUTH, before MAIL FROM: an expired or revoked access token
 * (Gmail `535 5.7.8`, Microsoft `535 5.7.3`). Microsoft's "SMTP AUTH is disabled for this mailbox" is a
 * 535 too, but a new token cannot fix it, so it is not one.
 */
export function isSmtpTokenRejection(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as StagedError;
  if (e.smtpStage?.mailFromSent) return false;
  if (isSmtpAuthDisabled(err)) return false;
  const code = Number(e.responseCode) || 0;
  return e.code === 'EAUTH' && (code === 0 || code === 334 || code === 530 || code === 534 || code === 535);
}

/**
 * `sendWithRetry` for an OAuth account: when the server rejects the token at AUTH (nothing can have
 * been delivered), asks `freshToken` for a refreshed one and sends once more. Never a third attempt.
 * A refresh that fails leaves the message unsent: its error goes up with `smtpStage` saying so.
 */
export async function sendWithOAuthRetry(
  mail: Mail.Options,
  opts: FailoverOptions,
  freshToken: () => Promise<string>,
): Promise<SMTPTransport.SentMessageInfo> {
  try {
    return await sendWithRetry(mail, opts);
  } catch (err) {
    if (!isSmtpTokenRejection(err)) throw err;
  }
  let accessToken: string;
  try {
    accessToken = await freshToken();
  } catch (err) {
    const e = err instanceof Error ? err : new Error(String(err));
    throw Object.assign(e, { smtpStage: { mailFromSent: false, bodyStarted: false } });
  }
  const auth = opts.options.auth as SMTPTransport.Options['auth'] & object;
  return sendWithRetry(mail, { ...opts, options: { ...opts.options, auth: { ...auth, accessToken } } });
}
