// The two messages the API builds whose structure nodemailer has no option for: an emoji reaction
// (RFC 9078 plus Gmail's JSON part) and a read receipt (RFC 8098). nodemailer writes and encodes the
// headers; the structure below replaces its Content-Type and body.
import { randomBytes } from 'node:crypto';
import { boundHeaderBlock } from '@plimail/mime';
import { type BuiltMessage, newMessageId, renderRaw, type SmtpSend } from '@plimail/smtp';
import { MAILER } from './sending.ts';
import type { MessageRow, StoredAddress } from './store.ts';

type MailOptions = Parameters<SmtpSend>[0];

const cleanLine = (v: unknown) =>
  String(v ?? '')
    .replace(/[\r\n\0]+/g, ' ')
    .trim();
const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
const boundary = (tag: string) => `----=_${tag}_${randomBytes(12).toString('hex')}`;

/** `mail` rendered by nodemailer, with its Content-Type and body replaced (CRLF). */
async function withStructure(mail: MailOptions, contentType: string, body: string): Promise<Buffer> {
  const rendered = (await renderRaw({ ...mail, text: '' })).toString('latin1');
  const end = rendered.indexOf('\r\n\r\n');
  if (end < 0) throw new Error('could not render the headers');
  const kept = rendered
    .slice(0, end)
    .split(/\r\n(?![ \t])/)
    .filter((f) => !/^(content-type|content-transfer-encoding|mime-version):/i.test(f));
  return Buffer.from(`${[...kept, 'MIME-Version: 1.0', contentType].join('\r\n')}\r\n\r\n${body}`, 'latin1');
}

/** A raw message as `@plimail/smtp` delivers and copies it. */
function rawBuilt(
  raw: Buffer,
  messageId: string,
  date: Date,
  envelope: BuiltMessage['envelope'],
): BuiltMessage {
  return { mail: { raw, envelope }, messageId, date, envelope };
}

// ── Reactions ───────────────────────────────────────────────────────────────

export const MAX_REACTION_RECIPIENTS = 20;
export const MAX_REACTIONS = 20;

// biome-ignore lint/complexity/useRegexLiterals: the `v` flag is newer than the TypeScript target
const EMOJI_RE = new RegExp('^\\p{RGI_Emoji}$', 'v');

export function isEmoji(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 64 && EMOJI_RE.test(value);
}

const emailOf = (a: StoredAddress | null | undefined) =>
  String(a?.email ?? a?.address ?? '')
    .trim()
    .toLowerCase();

const formatAddress = (a: StoredAddress) => {
  const name = String(a.name ?? '')
    .replace(/["\\\r\n\0<>]/g, '')
    .trim();
  return name ? `"${name}" <${emailOf(a)}>` : emailOf(a);
};

export type ReactionBlocker =
  | 'draft'
  | 'no_message_id'
  | 'is_reaction'
  | 'mailing_list'
  | 'too_many_recipients'
  | 'not_a_recipient';

/** Why a message cannot be reacted to (Gmail's rules), or null. `own`: the account's addresses. */
export function reactionBlocker(m: MessageRow, own: Set<string>): ReactionBlocker | null {
  if (m.is_draft) return 'draft';
  if (!m.message_id) return 'no_message_id';
  if (m.reaction_emoji) return 'is_reaction';
  if (m.is_bulk || m.list_unsubscribe) return 'mailing_list';
  const recipients = new Set([...m.to_addresses, ...m.cc_addresses].map(emailOf).filter(Boolean));
  if (recipients.size > MAX_REACTION_RECIPIENTS) return 'too_many_recipients';
  const fromMe = own.has(String(m.from_email ?? '').toLowerCase());
  if (!fromMe && ![...recipients].some((e) => own.has(e))) return 'not_a_recipient';
  return null;
}

/** Reply-all without the user: the author (or its Reply-To) in To, the others in Cc; on one's own message its To and Cc. */
export function reactionRecipients(m: MessageRow, own: Set<string>): { to: string[]; cc: string[] } {
  const seen = new Set<string>();
  const take = (list: StoredAddress[]) =>
    list
      .filter((a) => {
        const e = emailOf(a);
        if (!e || own.has(e) || seen.has(e)) return false;
        seen.add(e);
        return true;
      })
      .map(formatAddress);
  if (own.has(String(m.from_email ?? '').toLowerCase())) {
    return { to: take(m.to_addresses), cc: take(m.cc_addresses) };
  }
  const author = m.reply_to.length ? m.reply_to : [{ name: m.from_name, email: m.from_email }];
  return { to: take(author), cc: take([...m.to_addresses, ...m.cc_addresses]) };
}

export const reactionSubject = (subject: string | null) => {
  const s = cleanLine(subject);
  return /^re:/i.test(s) ? s : `Re: ${s}`;
};

/** The thread's References plus the message, cut from the front to stay under 8 KB. */
export function reactionReferences(m: MessageRow): string {
  const ids = [...cleanLine(m.thread_references).split(/\s+/).filter(Boolean), cleanLine(m.message_id)];
  const unique = [...new Set(ids)];
  while (unique.join(' ').length > 8000 && unique.length > 1) unique.shift();
  return unique.join(' ');
}

const escapeHtml = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

export async function buildReaction(p: {
  fromName: string;
  fromEmail: string;
  to: string[];
  cc: string[];
  subject: string;
  inReplyTo: string;
  references: string;
  emoji: string;
  now?: Date;
}): Promise<BuiltMessage> {
  const messageId = newMessageId(p.fromEmail);
  const date = p.now ?? new Date();
  const mail: MailOptions = {
    messageId,
    date,
    xMailer: MAILER,
    from: { name: cleanLine(p.fromName), address: p.fromEmail },
    to: p.to.join(', '),
    ...(p.cc.length ? { cc: p.cc.join(', ') } : {}),
    subject: p.subject,
    inReplyTo: p.inReplyTo,
    references: p.references,
  };
  const b = boundary('reaction');
  const name = cleanLine(p.fromName) || p.fromEmail;
  const body = [
    `--${b}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    'Content-Disposition: reaction',
    '',
    b64(p.emoji),
    `--${b}`,
    'Content-Type: text/vnd.google.email-reaction+json; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(JSON.stringify({ version: 1, emoji: p.emoji })),
    `--${b}`,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(`<p>${escapeHtml(name)} reacted ${escapeHtml(p.emoji)} to your message</p>`),
    `--${b}--`,
    '',
  ].join('\r\n');
  const raw = await withStructure(mail, `Content-Type: multipart/alternative; boundary="${b}"`, body);
  const envelope = {
    from: p.fromEmail,
    to: [...p.to, ...p.cc].map((a) => (/<([^>]+)>\s*$/.exec(a)?.[1] ?? a).toLowerCase()),
  };
  return rawBuilt(raw, messageId, date, envelope);
}

// ── Read receipts ───────────────────────────────────────────────────────────

export const MDN_SENT = '$MDNSent';
export const RECEIPT_MODES = ['ask', 'always', 'never'] as const;
export type ReceiptMode = (typeof RECEIPT_MODES)[number];

export const receiptMode = (prefs: Record<string, unknown>): ReceiptMode =>
  RECEIPT_MODES.includes(prefs.readReceiptReply as ReceiptMode)
    ? (prefs.readReceiptReply as ReceiptMode)
    : 'ask';

/** The header block of a raw message: lower-cased names, folded lines joined, repeats joined by `\n`. */
export function headerMap(raw: Uint8Array): Map<string, string> {
  const text = Buffer.from(boundHeaderBlock(raw)).toString('latin1');
  const end = text.search(/\r?\n\r?\n/);
  const block = (end < 0 ? text : text.slice(0, end)).replace(/\r?\n[ \t]+/g, ' ');
  const out = new Map<string, string>();
  for (const line of block.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    out.set(name, out.has(name) ? `${out.get(name)}\n${value}` : value);
  }
  return out;
}

/** Longer than any real list of one or two addresses; a stranger writes it, and the expressions below reread it. */
const MAX_MAILBOX_LIST = 4_096;

/** The addresses of a mailbox list header, lower-cased. */
export function addressesIn(value: string): string[] {
  const out: string[] = [];
  for (const part of value
    .slice(0, MAX_MAILBOX_LIST)
    .replace(/"(?:[^"\\]|\\.)*"/g, '')
    .split(',')) {
    const m = /<([^<>\s]*)>/.exec(part);
    const addr = (m?.[1] ?? part.replace(/\([^)]*\)/g, '')).trim().toLowerCase();
    if (addr.includes('@')) out.push(addr);
  }
  return out;
}

const NO_RECEIPT_ROLES = new Set(['junk', 'spam', 'drafts', 'sent']);

export type ReceiptAssessment =
  | { status: 'none' }
  | { status: 'done' | 'blocked' | 'ok'; address: string }
  | { status: 'confirm'; address: string; reason: 'multiple_addresses' | 'return_path_mismatch' };

/** Whether a receipt may be offered (specs/api/mail-send.md, mailSend.getReadReceipt). */
export function assessReceipt(
  h: Map<string, string>,
  flags: string[],
  role: string,
  isBulk: boolean | null,
): ReceiptAssessment {
  const requested = addressesIn(h.get('disposition-notification-to') ?? '');
  const address = requested[0];
  if (!address) return { status: 'none' };
  if (flags.some((f) => f.toLowerCase() === MDN_SENT.toLowerCase())) return { status: 'done', address };
  const yes = (name: string) => /^\s*yes\b/i.test(h.get(name) ?? '');
  const auto = (h.get('auto-submitted') ?? '').trim().toLowerCase();
  const blocked =
    NO_RECEIPT_ROLES.has(role) ||
    yes('x-spam-flag') ||
    yes('x-spam-status') ||
    isBulk === true ||
    h.has('list-id') ||
    h.has('list-post') ||
    h.has('list-unsubscribe') ||
    /^\s*(list|bulk|junk)\b/i.test(h.get('precedence') ?? '') ||
    /^\s*multipart\/report\b/i.test(h.get('content-type') ?? '') ||
    (auto !== '' && !auto.startsWith('no'));
  if (blocked) return { status: 'blocked', address };
  if (requested.length > 1) return { status: 'confirm', address, reason: 'multiple_addresses' };
  const rp = h.get('return-path');
  if (rp !== undefined) {
    const last = rp.split('\n').pop() ?? '';
    const returnPath = last.replace(/[<>]/g, '').trim().toLowerCase();
    if (!returnPath || returnPath !== address)
      return { status: 'confirm', address, reason: 'return_path_mismatch' };
  }
  return { status: 'ok', address };
}

/** The MDN (multipart/report; report-type=disposition-notification), sent by hand. */
export async function buildMdn(p: {
  fromName: string;
  fromEmail: string;
  to: string;
  subject: string | null;
  originalMessageId: string | null;
  sentOn: string | null;
  now?: Date;
}): Promise<{ mail: MailOptions; messageId: string }> {
  const messageId = newMessageId(p.fromEmail);
  const domain = p.fromEmail.split('@')[1] || 'plimail.local';
  const subject = cleanLine(p.subject) || '(no subject)';
  const origId = cleanLine(p.originalMessageId);
  const sentOn = p.sentOn ? new Date(p.sentOn).toUTCString() : 'an unknown date';
  const human = [
    `This is a return receipt for the mail that you sent to ${p.fromEmail}.`,
    '',
    `    Subject: ${subject}`,
    `    Sent:    ${sentOn}`,
    '',
    'Note: this receipt only says that the message was displayed. It does not say that it was read',
    'or understood.',
    '',
  ].join('\r\n');
  const fields = [
    `Reporting-UA: ${cleanLine(domain)}; ${MAILER}`,
    `Final-Recipient: rfc822; ${cleanLine(p.fromEmail)}`,
    ...(origId ? [`Original-Message-ID: ${origId}`] : []),
    'Disposition: manual-action/MDN-sent-manually; displayed',
    '',
  ].join('\r\n');
  const b = boundary('mdn');
  const body = [
    'This is a read receipt (RFC 8098) in MIME format.',
    `--${b}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(human),
    `--${b}`,
    'Content-Type: message/disposition-notification',
    '',
    fields,
    `--${b}--`,
    '',
  ].join('\r\n');
  const header: MailOptions = {
    messageId,
    date: p.now ?? new Date(),
    xMailer: MAILER,
    from: p.fromName ? { name: cleanLine(p.fromName), address: p.fromEmail } : p.fromEmail,
    to: p.to,
    subject: `Read: ${subject}`.slice(0, 300),
    ...(origId ? { inReplyTo: origId, references: origId } : {}),
  };
  const raw = await withStructure(
    header,
    `Content-Type: multipart/report; report-type=disposition-notification;\r\n boundary="${b}"`,
    body,
  );
  return { mail: { raw, envelope: { from: p.fromEmail, to: [p.to] } }, messageId };
}
