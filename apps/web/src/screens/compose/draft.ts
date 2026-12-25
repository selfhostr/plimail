// What the composer holds and how it becomes the bodies of `mailSend.send`, `mailSend.saveDraft` and
// `mailSend.createScheduled`. Pure: no React, no fetch.
import type { RouteById } from '@plimail/client';
import type { z } from 'zod';
import { formatDate, formatNumber } from '../../i18n/core.ts';
import type { ComposeFontValue } from './defaults.ts';
import { tcUnits } from './strings.ts';

type BodyOf<Id extends 'mailSend.send' | 'mailSend.saveDraft' | 'mailSend.createScheduled'> = z.input<
  NonNullable<RouteById<Id>['body']>
>;
export type SendBody = BodyOf<'mailSend.send'>;
export type SaveDraftBody = BodyOf<'mailSend.saveDraft'>;
export type CreateScheduledBody = BodyOf<'mailSend.createScheduled'>;

export type Recipient = { email: string; name: string | null };

export type Attachment = {
  id: string;
  filename: string;
  contentType: string;
  /** Bytes of the file. */
  size: number;
  /** Base64 of the file. */
  content: string;
  /** Its name on the server once uploaded (uploads.ts): saves and sends then name it instead of carrying it. */
  uploadId?: string;
};

/** Where the last saved copy of the draft is, so the next save or the send replaces it. */
export type DraftPointer = {
  uid: number;
  folder: string;
  accountId: string;
  /** It is encrypted, and was read or written here: the server lets nobody else replace it. */
  encrypted?: boolean;
};

/** What a reply or a forward carries besides what the user writes. */
export type ReplyContext = {
  inReplyTo?: string;
  references?: string;
  quotedBody?: string;
  quotedBodyHtml?: string;
  /** Where the quote's pictures can be shown from while it is edited, by the address they are sent with. Not sent. */
  quoteImages?: Record<string, string>;
  /**
   * Parts of the original the server sends: a forward's files, shown as chips, and the inline images of the
   * quote (`contentId`), which are not. Name and size are for the chips and the limit.
   */
  forwardedAttachments?: ForwardedFile[];
  /** The mail being answered or forwarded and how: the server marks it once the message is sent. */
  handled?: { messageId: string; kind: 'reply' | 'replyAll' | 'forward' };
};

export type ForwardedFile = {
  messageId: string;
  part: string;
  filename?: string;
  size?: number;
  /** An inline image of the quoted HTML, sent under this Content-ID: no chip, it cannot be removed alone. */
  contentId?: string;
};

/** The forwarded parts as the send and draft routes take them. */
function forwardedParts(d: ComposeDraft) {
  const list = d.reply?.forwardedAttachments ?? [];
  return list.length
    ? {
        forwardedAttachments: list.map((f) => ({
          messageId: f.messageId,
          part: f.part,
          ...(f.contentId ? { contentId: f.contentId } : {}),
        })),
      }
    : {};
}

/** The idempotency key of a send under way or in doubt, and what the message was then (a hash, not the text). */
export type SentMark = {
  key: string;
  fp: string;
  at: number;
  /** The server said `check_sent`: it may have gone, and sending it again is for the person to decide. */
  maybe?: true;
  /** The same message by its words alone (sendKey.ts `looseFingerprint`). */
  lf?: string;
  /** It came with a draft the server kept: its HTML was cleaned there, so only `lf` can tell a change. */
  loose?: true;
  /** A scheduled send: the time the first try asked for, which the same choice made again keeps. */
  when?: string;
};

export type ComposeDraft = {
  /** Only on the way from one window to another (popout.ts): the send in doubt goes with its draft. */
  send?: SentMark;
  /** The writing defaults of the preferences when the message was opened: the style of the editor and of the sent body. */
  font?: ComposeFontValue;
  /** `account:<id>` or `alias:<aliasId>:<accountId>`, the format of the `defaultSender` preference. */
  from: string;
  to: Recipient[];
  cc: Recipient[];
  bcc: Recipient[];
  subject: string;
  /** The editor's HTML. */
  html: string;
  /** Where the editor shows the remote pictures of `html` from: this server's proxy, by their own address. */
  images?: Record<string, string>;
  /** The editor's text, to tell an empty body from a written one. */
  text: string;
  attachments: Attachment[];
  reply: ReplyContext | null;
  pointer: DraftPointer | null;
  /**
   * `auto`: the server adds the identity's signature. `off`: none (removed in the composer, or none for the
   * identity). `inText`: a reopened draft, whose text already holds it. Except for `auto`, the server gets
   * `editedSignature: ''` and adds nothing.
   */
  signature: SignatureMode;
  /** `normal` sends no header. */
  priority: Priority;
  /** Asks the recipient's mail program for a read receipt (`Disposition-Notification-To`). */
  readReceipt: boolean;
  /**
   * « Chiffrer avec PGP » and « Signer avec PGP » as chosen: they follow the message wherever it comes back from (an
   * undone or failed send, a window of its own, a reload). While `encrypt` is on, nothing of it is written in the
   * clear, neither in Drafts nor in this browser (localDraft.ts).
   */
  encrypt?: boolean;
  sign?: boolean;
};

export type Priority = 'high' | 'normal' | 'low';

export type SignatureMode = 'auto' | 'off' | 'inText';

export const emptyDraft = (from: string): ComposeDraft => ({
  from,
  to: [],
  cc: [],
  bcc: [],
  subject: '',
  html: '',
  text: '',
  attachments: [],
  reply: null,
  pointer: null,
  signature: 'auto',
  priority: 'normal',
  readReceipt: false,
});

/** The server keeps at most 5 files and 15 MB with a draft (spec, `mailSend.saveDraft`). */
export const DRAFT_MAX_FILES = 5;
export const DRAFT_MAX_BYTES = 15 * 1024 * 1024;
/** Files travel base64 in a JSON body of at most 35 MB: 25 MB of files stays under it. */
export const SEND_MAX_BYTES = 25 * 1024 * 1024;

export function senderOf(from: string): { accountId: string; aliasId?: string } {
  const [kind, a, b] = from.split(':');
  if (kind === 'alias' && a && b) return { accountId: b, aliasId: a };
  return { accountId: a ?? '' };
}

export function formatAddress(r: Recipient): string {
  if (!r.name) return r.email;
  const name = /[",;<>@()[\]\\:]/.test(r.name) ? `"${r.name.replace(/["\\]/g, '\\$&')}"` : r.name;
  return `${name} <${r.email}>`;
}

const EMAIL = /^[^\s@<>(),;:"[\]]+@[^\s@<>(),;:"[\]]+\.[^\s@<>(),;:"[\]]+$/;

export function isEmail(value: string): boolean {
  return EMAIL.test(value.trim());
}

/** `Name <a@b.c>`, `"Name" <a@b.c>` or `a@b.c`; null when it is not an address. */
export function parseRecipient(text: string): Recipient | null {
  const t = text.trim();
  const angle = /^(.*)<([^<>]+)>$/.exec(t);
  if (angle) {
    const email = (angle[2] ?? '').trim();
    const name = (angle[1] ?? '')
      .trim()
      .replace(/^"(.*)"$/, '$1')
      .trim();
    return isEmail(email) ? { email, name: name || null } : null;
  }
  return isEmail(t) ? { email: t, name: null } : null;
}

/** Several addresses pasted or typed at once, split on `,` and `;` outside quotes. */
export function parseRecipients(text: string): { recipients: Recipient[]; rest: string } {
  const parts: string[] = [];
  let cur = '';
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    if (!quoted && (ch === ',' || ch === ';')) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  parts.push(cur);
  const recipients: Recipient[] = [];
  const rest: string[] = [];
  for (const p of parts) {
    if (!p.trim()) continue;
    const r = parseRecipient(p);
    if (r) recipients.push(r);
    else rest.push(p.trim());
  }
  return { recipients, rest: rest.join(', ') };
}

export function addRecipients(list: Recipient[], added: Recipient[]): Recipient[] {
  const seen = new Set(list.map((r) => r.email.toLowerCase()));
  const out = [...list];
  for (const r of added) {
    if (seen.has(r.email.toLowerCase())) continue;
    seen.add(r.email.toLowerCase());
    out.push(r);
  }
  return out;
}

/** Nothing worth keeping: no recipient, subject, text nor file. */
export function isBlank(d: ComposeDraft): boolean {
  return (
    d.to.length + d.cc.length + d.bcc.length + d.attachments.length === 0 &&
    !d.subject.trim() &&
    !d.text.trim()
  );
}

/** Something would be lost with it: a picture alone counts, which `isBlank` does not see. */
export const hasContent = (d: ComposeDraft): boolean => !isBlank(d) || /<img\b/i.test(d.html);

/**
 * Without the NUL characters some apps put in copied text: the server refuses any input holding one (Postgres
 * cannot store it), so a draft with one would never save and a message never go.
 */
export function withoutNul<T>(v: T): T {
  if (typeof v === 'string') return v.replaceAll('\0', '') as T;
  if (Array.isArray(v)) return v.map(withoutNul) as T;
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withoutNul(x)])) as T;
  }
  return v;
}

function replyFields(d: ComposeDraft) {
  const r = d.reply;
  return {
    ...(r?.inReplyTo ? { inReplyTo: r.inReplyTo } : {}),
    ...(r?.references ? { references: r.references } : {}),
    ...(r?.quotedBody ? { quotedBody: r.quotedBody } : {}),
    ...(r?.quotedBodyHtml ? { quotedBodyHtml: r.quotedBodyHtml } : {}),
    ...(d.signature !== 'auto' ? { editedSignature: '' } : {}),
  };
}

/** The files by their ids when the server has them all: some by id and some not would change their order. */
function uploadIds(d: ComposeDraft): string[] | null {
  const ids = d.attachments.flatMap((a) => (a.uploadId ? [a.uploadId] : []));
  return ids.length > 0 && ids.length === d.attachments.length ? ids : null;
}

export function sendInput(d: ComposeDraft) {
  const sender = senderOf(d.from);
  const ids = uploadIds(d);
  return {
    ...sender,
    to: d.to.map(formatAddress),
    ...(d.cc.length ? { cc: d.cc.map(formatAddress) } : {}),
    ...(d.bcc.length ? { bcc: d.bcc.map(formatAddress) } : {}),
    subject: d.subject,
    body: d.html,
    bodyIsHtml: true,
    ...(d.font ? { composeFont: d.font } : {}),
    ...replyFields(d),
    ...(d.reply?.handled ? { handled: d.reply.handled } : {}),
    ...(d.priority !== 'normal' ? { priority: d.priority } : {}),
    ...(d.readReceipt ? { readReceipt: true } : {}),
    ...(ids
      ? { uploadedAttachments: ids }
      : d.attachments.length
        ? {
            attachments: d.attachments.map((a) => ({
              filename: a.filename,
              content: a.content,
              contentType: a.contentType,
              encoding: 'base64',
            })),
          }
        : {}),
    ...forwardedParts(d),
  };
}

/** `undoSeconds > 0` holds the message on the server for that long; the server deletes the draft once sent. */
export function sendBody(d: ComposeDraft, undoSeconds: number): SendBody {
  return withoutNul({ ...sendInput(d), undoSeconds, ...(d.pointer ? { draft: d.pointer } : {}) });
}

export function scheduledBody(
  d: ComposeDraft,
  sendAt: Date,
  timeZone: string,
  clientKey: string,
): CreateScheduledBody {
  return withoutNul({
    ...sendInput(d),
    sendAt: sendAt.toISOString(),
    timeZone,
    clientKey,
    ...(d.pointer ? { draft: d.pointer } : {}),
  });
}

/** Files go with the draft while the server takes them; otherwise the draft is saved without them. */
export function draftKeepsFiles(d: ComposeDraft): boolean {
  return (
    d.attachments.length <= DRAFT_MAX_FILES &&
    d.attachments.reduce((n, a) => n + a.size, 0) <= DRAFT_MAX_BYTES
  );
}

export function draftBody(d: ComposeDraft): SaveDraftBody {
  const sender = senderOf(d.from);
  const files = d.attachments.length > 0 && draftKeepsFiles(d);
  const ids = files ? uploadIds(d) : null;
  return withoutNul({
    ...sender,
    to: d.to.map(formatAddress),
    cc: d.cc.map(formatAddress),
    bcc: d.bcc.map(formatAddress),
    subject: d.subject,
    body: d.html,
    bodyIsHtml: true,
    ...(d.font ? { composeFont: d.font } : {}),
    ...replyFields(d),
    ...(d.pointer
      ? {
          existingUid: d.pointer.uid,
          existingFolder: d.pointer.folder,
          existingAccountId: d.pointer.accountId,
          ...(d.pointer.encrypted ? { existingEncrypted: true } : {}),
        }
      : {}),
    ...(ids
      ? { uploadedAttachments: ids }
      : files
        ? {
            attachments: d.attachments.map((a) => ({
              filename: a.filename,
              contentBase64: a.content,
              contentType: a.contentType,
            })),
          }
        : {}),
    // A forward kept as a draft keeps the original's files and the quote's images: the server fetches them.
    ...forwardedParts(d),
  });
}

/** `Re: ` or `Fwd: ` once, whatever the case of the prefix already there. */
export function prefixSubject(prefix: 'Re' | 'Fwd', subject: string | null): string {
  const s = (subject ?? '').trim();
  const re = prefix === 'Re' ? /^re\s*:/i : /^(fwd?|tr)\s*:/i;
  return re.test(s) ? s : `${prefix}: ${s}`;
}

/** `96 Ko`, `1,4 Mo`, as the mockup writes sizes. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${tcUnits.byte}`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} ${tcUnits.kilo}`;
  const mb = bytes / (1024 * 1024);
  return `${formatNumber(mb, { maximumFractionDigits: 1 })} ${tcUnits.mega}`;
}

export function clockLabel(date: Date): string {
  return formatDate(date, { hour: '2-digit', minute: '2-digit' });
}

/**
 * The undo delay of Réglages › Général (`undoSendDelay` of the preferences): 0, 5, 10 or 30 seconds, 10
 * when unset or unknown. The server caps it at 30.
 */
export function undoDelayOf(prefs: { undoSendDelay?: number } | undefined): number {
  const value = prefs?.undoSendDelay;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return Math.min(value, 30);
  return 10;
}
