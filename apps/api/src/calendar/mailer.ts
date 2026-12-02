// InviteMailer on packages/smtp: an iTIP message goes out through the user's own mail account.
import type { InviteMailer } from '@plimail/calendar';
import { decrypt, type KeyInput } from '@plimail/core';
import {
  accountTransportOptions,
  isOAuthProvider,
  isSmtpDisabledError,
  type OAuthTokenSource,
  SmtpDisabledError,
  sendWithOAuthRetry,
  sendWithRetry,
  smtpDisabled,
  userSmtpMessage,
} from '@plimail/smtp';
import type { AccountStore } from '../accounts/store.ts';
import { sendAccessToken } from '../oauth/sendToken.ts';

type Policy = { get(): Promise<{ allowInsecureTls: boolean }> };
type Log = { warn(obj: object, msg: string): void };

export function smtpInviteMailer(opts: {
  store: Pick<AccountStore, 'find'>;
  policy: Policy;
  encryptionKey: KeyInput;
  log: Log;
  resolveHost: (host: string) => Promise<string[]>;
  /** Access tokens of OAuth accounts (oauth/tokens.ts); without it an OAuth account cannot send invitations. */
  tokens?: OAuthTokenSource;
}): InviteMailer {
  return {
    async sendItip(mail) {
      // Thrown as is: its code (smtp_disabled) reaches the answer as `inviteErrorCode`.
      if (smtpDisabled()) throw new SmtpDisabledError();
      const account = await opts.store.find(mail.userId, mail.accountId);
      if (!account) throw new Error('The mail account is gone');
      const { allowInsecureTls } = await opts.policy.get();
      const tokens = isOAuthProvider(account.oauth_provider) ? opts.tokens : undefined;
      const accessToken = tokens ? await sendAccessToken(tokens, account.id) : undefined;
      const options = accountTransportOptions(
        { ...account, oauth_access_token: null, imap_skip_tls_verify: account.imap_skip_tls_verify },
        { allowInsecureTls },
        (v) => decrypt(v, opts.encryptionKey, opts.log as never),
        {},
        undefined,
        accessToken,
      );
      const host = account.smtp_host ?? '';
      const addresses = await opts.resolveHost(host).catch(() => []);
      const from = mail.from.name ? { name: mail.from.name, address: mail.from.address } : mail.from.address;
      const message = {
        from,
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
        messageId: mail.messageId,
        icalEvent: { method: mail.icalEvent.method, content: mail.icalEvent.content },
        attachments: [
          {
            filename: mail.icalEvent.filename,
            content: mail.icalEvent.content,
            contentType: `text/calendar; method=${mail.icalEvent.method}`,
          },
        ],
        envelope: { from: mail.from.address, to: mail.to },
      };
      try {
        const failover = { addresses, host, options: { ...options, host } };
        const info = tokens
          ? await sendWithOAuthRetry(message, failover, () => sendAccessToken(tokens, account.id, true))
          : await sendWithRetry(message, failover);
        return {
          rejected: (info.rejected ?? []).map((r) =>
            String(typeof r === 'string' ? r : (r as { address: string }).address),
          ),
        };
      } catch (err) {
        if (isSmtpDisabledError(err)) throw err;
        throw new Error(userSmtpMessage(err));
      }
    },
  };
}
