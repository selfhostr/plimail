// InviteMailer on packages/smtp: an iTIP message goes out through the user's own mail account.
import type { InviteMailer } from '@plimail/calendar';
import { decrypt } from '@plimail/core';
import {
  accountTransportOptions,
  isSmtpDisabledError,
  SmtpDisabledError,
  sendWithRetry,
  smtpDisabled,
  userSmtpMessage,
} from '@plimail/smtp';
import type { AccountStore } from '../accounts/store.ts';

type Policy = { get(): Promise<{ allowInsecureTls: boolean }> };
type Log = { warn(obj: object, msg: string): void };

export function smtpInviteMailer(opts: {
  store: Pick<AccountStore, 'find'>;
  policy: Policy;
  encryptionKey: string;
  log: Log;
  resolveHost: (host: string) => Promise<string[]>;
}): InviteMailer {
  return {
    async sendItip(mail) {
      // Thrown as is: its code (smtp_disabled) reaches the answer as `inviteErrorCode`.
      if (smtpDisabled()) throw new SmtpDisabledError();
      const account = await opts.store.find(mail.userId, mail.accountId);
      if (!account) throw new Error('The mail account is gone');
      const { allowInsecureTls } = await opts.policy.get();
      const options = accountTransportOptions(
        { ...account, oauth_access_token: null, imap_skip_tls_verify: account.imap_skip_tls_verify },
        { allowInsecureTls },
        (v) => decrypt(v, opts.encryptionKey, opts.log as never),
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
        const info = await sendWithRetry(message, { addresses, host, options: { ...options, host } });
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
