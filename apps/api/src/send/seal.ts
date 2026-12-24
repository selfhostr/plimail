// The seal of a mail this instance sends (specs/api/mail-sender-verified.md): what the receiving side recomputes from
// the headers of the copy it gets, plus the hashed envelope recipients (To, Cc and Bcc), so that only an account that
// was really sent the mail can ever use it.
import { addressHash, parseAddresses, sealDigest, sealMessageId } from '@plimail/mime';
import type { BuiltMessage } from '@plimail/smtp';

export type Seal = {
  messageId: string;
  digest: string;
  recipients: string[];
  /** The From address: the seal is kept only when the sending user has proved it is theirs. */
  from: string;
};

const emails = (value: unknown): string[] => {
  const text = typeof value === 'string' ? value : Array.isArray(value) ? value.map(String).join(', ') : '';
  return parseAddresses(text).map((a) => a.email);
};

export function sealOf(built: BuiltMessage): Seal {
  const { mail } = built;
  const f = mail.from;
  const from = typeof f === 'string' ? (emails(f)[0] ?? '') : Array.isArray(f) ? '' : (f?.address ?? '');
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
    from,
    recipients: [...new Set(built.envelope.to.map(addressHash))],
  };
}
