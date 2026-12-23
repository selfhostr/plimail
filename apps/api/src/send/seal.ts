// The seal of a mail this instance sends (specs/api/mail-sender-verified.md): what the receiving side recomputes from
// the headers of the copy it gets, plus the hashed envelope recipients (To, Cc and Bcc), so that only an account that
// was really sent the mail can ever use it.
import { addressHash, parseAddresses, sealDigest, sealMessageId } from '@plimail/mime';
import type { BuiltMessage } from '@plimail/smtp';

const emails = (value: unknown): string[] => {
  const text = typeof value === 'string' ? value : Array.isArray(value) ? value.map(String).join(', ') : '';
  return parseAddresses(text).map((a) => a.email);
};

export function sealOf(built: BuiltMessage): { messageId: string; digest: string; recipients: string[] } {
  const { mail } = built;
  const from = typeof mail.from === 'string' ? (emails(mail.from)[0] ?? '') : (mail.from?.address ?? '');
  const digest = sealDigest({
    messageId: built.messageId,
    from,
    to: emails(mail.to),
    cc: emails(mail.cc),
    date: built.date,
    subject: typeof mail.subject === 'string' ? mail.subject : '',
  });
  return {
    messageId: sealMessageId(built.messageId),
    digest,
    recipients: [...new Set(built.envelope.to.map(addressHash))],
  };
}
