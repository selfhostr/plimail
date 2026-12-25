import { randomBytes } from 'node:crypto';
import type Mail from 'nodemailer/lib/mailer/index.js';
import { SendError } from './errors.ts';
import { renderTransport } from './guard.ts';
import type { ComposeFont, SendInput } from './input.ts';
import { headerSafe, MAX_RECIPIENTS, TOO_MANY_RECIPIENTS } from './input.ts';

// Builds the outgoing message (specs/api/mail-send.md, "Building the message"). The result is a
// nodemailer message object: the SMTP transport sends it (Bcc left out of the wire copy, kept in the
// envelope) and renderRaw() renders the Sent or Drafts copy (Bcc header kept, CRLF line ends).

/** HTML helpers the API wires in from `@plimail/mime` (sanitizing is its job, not this package's). */
export type HtmlTools = {
  /** The compose body as it may go out: scripts, handlers and tracking removed. */
  sanitizeCompose(html: string): string;
  /** A readable text version of compose HTML (body or signature). */
  toText(html: string): string;
};

/** Who the message is from, resolved by the caller (account or alias, signature already final). */
export type Identity = {
  fromName: string;
  fromEmail: string;
  replyTo: string | null;
  /** Final signature HTML (images already inlined as data: URIs), or null for none. */
  signature: string | null;
  /** The user's "plain text only" preference: no HTML part. */
  plaintextEmail: boolean;
};

/** A part that goes out as an attachment: forwarded parts and messages, or stored scheduled ones. */
export type OutgoingAttachment = {
  filename: string;
  content: Buffer;
  contentType: string;
  contentDisposition?: 'attachment' | 'inline';
  cid?: string;
};

export type BuildOptions = {
  /** Fixed beforehand (scheduled send reuses one on every attempt); a new one otherwise. */
  messageId?: string;
  /** Fixed beforehand so the SMTP copy and a Sent copy rendered later carry the same Date. */
  date?: Date;
  /** The X-Mailer value, `Plimail <version>`. */
  mailer?: string;
  /** Drafts mark the signature block so reopening the draft does not add it twice. */
  draft?: boolean;
};

export type BuiltMessage = {
  mail: Mail.Options;
  messageId: string;
  date: Date;
  /** SMTP envelope: the From address, and To, Cc and Bcc addresses. */
  envelope: { from: string; to: string[] };
  /** To, Cc and Bcc as the user wrote them (`Name <addr>` kept), for learning contacts with their names. */
  recipients?: string[];
};

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
const MESSAGE_ID_RE = /^<[^<>@\s\x00-\x1f\x7f]{1,200}@[^<>@\s\x00-\x1f\x7f]{1,255}>$/;

export function isMessageId(value: unknown): value is string {
  return typeof value === 'string' && MESSAGE_ID_RE.test(value);
}

/** `<32 hex chars@domain of the From address>`. */
export function newMessageId(fromEmail: string): string {
  const domain =
    fromEmail.slice(fromEmail.lastIndexOf('@') + 1).replace(/[^A-Za-z0-9.-]/g, '') || 'plimail.local';
  return `<${randomBytes(16).toString('hex')}@${domain}>`;
}

const escapeHtml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Plain text as the HTML part shows it: one <p> per line in a 14 px sans-serif block. */
export function textToHtml(text: string): string {
  const lines = text.split('\n').map((line) => `<p style="margin:0">${escapeHtml(line) || '&nbsp;'}</p>`);
  return `<div style="font-family:sans-serif;font-size:14px;line-height:1.6">${lines.join('')}</div>`;
}

function wrapFont(html: string, font: ComposeFont | undefined): string {
  if (!font || (!font.family && !font.size && !font.color)) return html;
  const style = [
    font.family && `font-family:${font.family}`,
    font.size && `font-size:${font.size}`,
    font.color && `color:${font.color}`,
  ]
    .filter(Boolean)
    .join(';');
  return `<div style="${style}">${html}</div>`;
}

const DATA_IMAGE_RE =
  /(<img\b[^>]*?\bsrc\s*=\s*)(["'])data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)\2/gi;

/**
 * Every `data:` image of the HTML becomes an inline `cid:` part, in the order they first appear. The
 * same image named twice (in the body and in the signature, or repeated) is one part: every reference
 * names the same Content-ID.
 */
export function inlineDataImages(
  html: string,
  domain: string,
): { html: string; parts: OutgoingAttachment[] } {
  const parts: OutgoingAttachment[] = [];
  const cids = new Map<string, string>();
  const out = html.replace(DATA_IMAGE_RE, (_m, prefix: string, quote: string, type: string, b64: string) => {
    const data = b64.replace(/\s+/g, '');
    const key = `${type.toLowerCase()};${data}`;
    let cid = cids.get(key);
    if (!cid) {
      cid = `${randomBytes(8).toString('hex')}@${domain}`;
      cids.set(key, cid);
      const ext = type.split('/')[1]?.replace(/\+.*/, '') ?? 'bin';
      parts.push({
        filename: `image-${parts.length + 1}.${ext}`,
        content: Buffer.from(data, 'base64'),
        contentType: type,
        contentDisposition: 'inline',
        cid,
      });
    }
    return `${prefix}${quote}cid:${cid}${quote}`;
  });
  return { html: out, parts };
}

// On sanitized HTML only, where every attribute is double-quoted.
const CID_IMG_RE = /<img\b[^>]*?\bsrc="cid:([^"]*)"[^>]*>/gi;

/** A Content-ID as a `cid:` URL names it (RFC 2392: URL-encoded), compared without case. */
export function cidKey(cid: string): string {
  let out = cid.trim().replace(/^<|>$/g, '');
  try {
    out = decodeURIComponent(out);
  } catch {
    // kept as written
  }
  return out.toLowerCase();
}

/**
 * The `<img>` tags whose `cid:` names a part of `known`; the others are dropped, since a reference to a part
 * the message does not carry shows a broken image. Returns the HTML and the Content-IDs it still names.
 */
export function keepKnownCids(html: string, known: ReadonlySet<string>): { html: string; used: Set<string> } {
  const used = new Set<string>();
  const out = html.replace(CID_IMG_RE, (tag, cid: string) => {
    const key = cidKey(cid);
    if (!known.has(key)) return '';
    used.add(key);
    return tag;
  });
  return { html: out, used };
}

const SIGNATURE_STYLE = 'margin-top:16px;color:#555;font-size:13px';

const BLIND_FIELD_RE = /^(?:resent-)?bcc[ \t]*:/i;

/**
 * The raw message without its Bcc and Resent-Bcc fields (folded lines included); every other byte kept. The
 * user's own Sent copy carries the Bcc header, and forwarding it must not tell the new recipients who got a
 * blind copy. A source without such a field is returned as it is, not copied.
 */
export function withoutBcc(raw: Buffer): Buffer {
  // Only the header block is read as text: a large source is not copied to find it.
  const crlf = raw.indexOf('\r\n\r\n');
  const lf = raw.indexOf('\n\n');
  const ends = [crlf < 0 ? -1 : crlf + 2, lf < 0 ? -1 : lf + 1].filter((n) => n >= 0);
  const end = ends.length ? Math.min(...ends) : raw.length;
  const head = raw.subarray(0, end).toString('latin1');
  // A field starts on a line that does not begin with a space or a tab; its lines keep their own line ends.
  const fields = head.split(/(?<=\n)(?![ \t])/);
  const kept = fields.filter((f) => !BLIND_FIELD_RE.test(f));
  if (kept.length === fields.length) return raw;
  const out = Buffer.from(kept.join(''), 'latin1');
  return Buffer.concat([out, raw.subarray(end)]);
}

/**
 * A forwarded message as an attachment: raw source, every header kept but Bcc and Resent-Bcc, named after its
 * subject.
 */
export function forwardedMessageAttachment(subject: string | null, raw: Buffer): OutgoingAttachment {
  const base =
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters cannot be in a filename
    [...headerSafe(subject ?? '').replace(/[\\/\x00-\x1f\x7f]/g, '')].slice(0, 80).join('').trim() ||
    'message';
  return {
    filename: `${base}.eml`,
    content: withoutBcc(raw),
    contentType: 'message/rfc822',
    contentDisposition: 'attachment',
  };
}

/** The bare address of `Name <addr>`, `<addr>` or `addr`, lower-cased for the envelope. */
export function addressOf(entry: string): string {
  const m = /<([^>]+)>\s*$/.exec(entry);
  return (m?.[1] ?? entry).trim().toLowerCase();
}

/**
 * The message for a validated input. `extra` are parts the caller fetched or stored (forwarded parts,
 * forwarded messages, scheduled attachments); uploads come from the input itself.
 */
export function buildMessage(
  input: SendInput,
  identity: Identity,
  html: HtmlTools,
  extra: OutgoingAttachment[] = [],
  options: BuildOptions = {},
): BuiltMessage {
  if (options.messageId !== undefined && !isMessageId(options.messageId)) {
    throw new TypeError('messageId must look like <local@domain>');
  }
  if (options.date !== undefined && Number.isNaN(options.date.getTime()))
    throw new TypeError('date must be valid');
  const messageId = options.messageId ?? newMessageId(identity.fromEmail);
  const date = options.date ?? new Date();
  const domain = messageId.slice(messageId.lastIndexOf('@') + 1, -1);
  const { signature } = identity;

  const bodyText = input.bodyIsHtml ? html.toText(input.body) : input.body;
  const text = signature
    ? `${bodyText}\n\n-- \n${html.toText(signature)}${input.quotedBody ?? ''}`
    : `${bodyText}${input.quotedBody ?? ''}`;

  const headers: Record<string, string> = {};
  if (input.readReceipt) headers['Disposition-Notification-To'] = `<${identity.fromEmail}>`;

  const mail: Mail.Options = {
    messageId,
    date,
    xMailer: options.mailer ?? 'Plimail',
    from: { name: identity.fromName, address: identity.fromEmail },
    ...(identity.replyTo ? { replyTo: identity.replyTo } : {}),
    to: input.to.join(', '),
    ...(input.cc.length ? { cc: input.cc.join(', ') } : {}),
    // A header of the message object: nodemailer leaves it out of the SMTP copy, raw renders keep it.
    ...(input.bcc.length ? { bcc: input.bcc.join(', ') } : {}),
    subject: input.subject,
    ...(input.priority !== 'normal' ? { priority: input.priority } : {}),
    ...(Object.keys(headers).length ? { headers } : {}),
    text,
  };

  let inline: OutgoingAttachment[] = [];
  // Inline parts of the caller (the quoted original's images, `cid` set): sent only when the HTML shows them.
  const extraInline = extra.filter((a) => a.cid && a.contentDisposition === 'inline');
  let shown = new Set<string>();
  if (!identity.plaintextEmail) {
    const body = input.bodyIsHtml ? html.sanitizeCompose(input.body) : textToHtml(input.body);
    const sigAttr = options.draft ? ' data-plimail-signature="1"' : '';
    // A draft keeps an empty marked block when the signature is off, so reopening it adds none.
    const sigBlock =
      signature || options.draft ? `<div${sigAttr} style="${SIGNATURE_STYLE}">${signature ?? ''}</div>` : '';
    // An empty quotedBodyHtml falls back to the plain quote, as the old `||` did.
    // The quote is the client's HTML too: it goes through the same sanitizer as the body.
    const quoted = input.quotedBodyHtml
      ? html.sanitizeCompose(input.quotedBodyHtml)
      : input.quotedBody
        ? textToHtml(input.quotedBody)
        : '';
    const embedded = inlineDataImages(wrapFont(body + sigBlock, input.composeFont) + quoted, domain);
    const known = new Set(
      [...embedded.parts, ...extraInline].map((p) => cidKey(p.cid ?? '')).filter((c) => c !== ''),
    );
    const kept = keepKnownCids(embedded.html, known);
    mail.html = kept.html;
    shown = kept.used;
    inline = embedded.parts;
  }

  const inReplyTo = headerSafe(input.inReplyTo);
  const references = headerSafe(input.references);
  if (inReplyTo) mail.inReplyTo = inReplyTo;
  if (references || inReplyTo) mail.references = references || inReplyTo;

  const uploads: OutgoingAttachment[] = input.attachments.map((a) => ({
    filename: headerSafe(a.filename),
    content: Buffer.from(a.content, 'base64'),
    contentType: a.contentType ?? 'application/octet-stream',
  }));
  const sentExtra = extra.filter((a) => !extraInline.includes(a) || shown.has(cidKey(a.cid ?? '')));
  const all = [...inline, ...uploads, ...sentExtra];
  if (all.length) {
    mail.attachments = all.map((a) => ({
      filename: a.filename,
      content: a.content,
      contentType: a.contentType,
      ...(a.contentDisposition ? { contentDisposition: a.contentDisposition } : {}),
      ...(a.cid ? { cid: a.cid } : {}),
    }));
  }

  const envelope = { from: identity.fromEmail, to: [...input.to, ...input.cc, ...input.bcc].map(addressOf) };
  // The input already holds one mailbox per entry within the cap; this is the cap on what is actually handed to
  // SMTP, whichever path made the input (send, forward, reply-all, a scheduled row read back). A draft is never sent.
  if (!options.draft && envelope.to.length > MAX_RECIPIENTS) throw new SendError(400, TOO_MANY_RECIPIENTS);
  // RCPT TO is this list, not nodemailer's own reading of the To, Cc and Bcc headers: what was counted is what
  // is sent to. The rendered copies (Sent, Drafts) do not depend on it.
  mail.envelope = envelope;
  return { mail, messageId, date, envelope, recipients: [...input.to, ...input.cc, ...input.bcc] };
}

/** The raw message with CRLF line ends, Bcc kept: the copy APPENDed to Sent or Drafts. */
export async function renderRaw(mail: Mail.Options): Promise<Buffer> {
  return (await renderTransport().sendMail(mail)).message;
}
