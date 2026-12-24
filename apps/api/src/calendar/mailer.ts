// InviteMailer on packages/smtp: an iTIP message goes out through the user's own mail account, over the
// same connector as any other send (send/sending.ts `smtpConnector`): the admin port and private-host
// policy, the TLS rules, and a connection pinned to the addresses that were checked.
import type { InviteMailer } from '@plimail/calendar';
import { isSmtpDisabledError, SmtpDisabledError, smtpDisabled, userSmtpMessage } from '@plimail/smtp';
import type { AccountStore } from '../accounts/store.ts';
import type { SmtpConnectorAccount, smtpConnector } from '../send/sending.ts';

/** Exactly one address: no list, no display name, nothing nodemailer would split into several recipients. */
const ONE_ADDRESS = /^[^\s@<>",;:()[\]\\]+@[^\s@<>",;:()[\]\\]+\.[^\s@<>",;:()[\]\\]+$/;
/** As many as the event form takes: a longer list was written by someone else, or is not one meeting. */
export const MAX_RECIPIENTS = 200;

export function smtpInviteMailer(opts: {
  store: Pick<AccountStore, 'find'>;
  /** The send side's connector (OAuth tokens included when it was given them). */
  smtp: ReturnType<typeof smtpConnector>;
}): InviteMailer {
  return {
    async sendItip(mail) {
      // Thrown as is: its code (smtp_disabled) reaches the answer as `inviteErrorCode`.
      if (smtpDisabled()) throw new SmtpDisabledError();
      // The addresses come from an object anyone may have written: one that is not an address is refused, not read.
      const to = mail.to.filter((a) => a.length <= 254 && ONE_ADDRESS.test(a));
      const refused = mail.to.filter((a) => !to.includes(a));
      if (to.length > MAX_RECIPIENTS)
        throw new Error(`An event is mailed to ${MAX_RECIPIENTS} guests at most`);
      if (to.length === 0) return { rejected: refused };
      const account = await opts.store.find(mail.userId, mail.accountId);
      if (!account) throw new Error('The mail account is gone');
      const from = mail.from.name ? { name: mail.from.name, address: mail.from.address } : mail.from.address;
      const message = {
        from,
        to: to.map((address) => ({ name: '', address })),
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
        envelope: { from: mail.from.address, to },
      };
      // Outside the try, as before: a refusal of the connector (port or private-host policy, plain-text
      // SMTP, a credential that does not decrypt, an OAuth sign-in to renew) reaches the caller as it is.
      // The accounts side never hands the stored OAuth token out: the connector asks the TokenProvider.
      const row: SmtpConnectorAccount = { ...account, oauth_access_token: null };
      const send = await opts.smtp(row);
      try {
        const info = await send(message);
        return {
          rejected: [
            ...refused,
            ...(info.rejected ?? []).map((r) =>
              String(typeof r === 'string' ? r : (r as { address: string }).address),
            ),
          ],
        };
      } catch (err) {
        if (isSmtpDisabledError(err)) throw err;
        throw new Error(userSmtpMessage(err));
      }
    },
  };
}
