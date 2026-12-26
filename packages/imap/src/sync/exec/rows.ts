// Turns what a header FETCH returned into a `messages` row, the way the old engine filled it.

import {
  type Addr,
  boundHeaderBlock,
  evidenceOf,
  parseHeadersOnly,
  type SenderEvidence,
} from '@plimail/mime';
import type {
  FetchMessageObject,
  FetchQueryObject,
  MessageAddressObject,
  MessageStructureObject,
} from 'imapflow';
import { type HeaderCategory, headerCategory, headerFields } from '../../categories/classify.ts';
import { deliveryAddresses, distinctSender } from '../../readmodel/derive.ts';

/** Columns are varchar(500): a runaway header must not make PostgreSQL reject the whole row. */
export const MAX_HEADER_FIELD = 500;

export function capField(value: string | null): string | null {
  if (value === null || value.length <= MAX_HEADER_FIELD) return value;
  const cut =
    (value.codePointAt(MAX_HEADER_FIELD - 1) ?? 0) > 0xffff ? MAX_HEADER_FIELD - 1 : MAX_HEADER_FIELD;
  return value.slice(0, cut);
}

const noNul = (s: string): string => s.replaceAll('\u0000', '');
const text = (s: string | null | undefined): string | null => (s == null ? null : noNul(s));

export type MessageRow = {
  uid: number;
  messageId: string | null;
  subject: string;
  fromName: string;
  fromEmail: string;
  to: Addr[];
  cc: Addr[];
  replyTo: Addr[];
  inReplyTo: string | null;
  references: string | null;
  date: Date;
  flags: string[];
  isRead: boolean;
  isStarred: boolean;
  hasAttachments: boolean;
  isBulk: boolean;
  listUnsubscribe: string | null;
  /** `List-Id` and `List-Post` of a mail with `listUnsubscribe` ('' when absent); else null or left out. */
  listId?: string | null;
  listPost?: string | null;
  listUnsubscribePost: string | null;
  /** What the header block says about the category (applied only where categorization is on). */
  headerCategory?: HeaderCategory | null;
  /** Written on insert; an existing row keeps its own. */
  category?: string | null;
  providerMsgid: string | null;
  /** Gmail's X-GM-THRID, kept like the provider id: only for label stores. */
  providerThreadId?: string | null;
  /** The envelope Sender, only when it differs from From. */
  senderName: string | null;
  senderEmail: string | null;
  deliveryAddresses: string[];
  /** What the header block says about who vouches for the sender; the store turns it into `sender_verified`. */
  senderEvidence?: SenderEvidence | null;
};

/**
 * The header FETCH, and the envelope-only one asked again for a UID the first left out (rule 52).
 * A label store also asks for its thread id: imapflow sends X-GM-THRID to Gmail. Elsewhere it
 * would send THREADID to any OBJECTID server, whose answer the threading does not rely on.
 */
export function fetchQueries(labelStore: boolean): { headers: FetchQueryObject; envelope: FetchQueryObject } {
  const thread = labelStore ? { threadId: true } : {};
  return {
    headers: {
      uid: true,
      flags: true,
      envelope: true,
      bodyStructure: true,
      internalDate: true,
      size: true,
      headers: true,
      ...thread,
    },
    envelope: { uid: true, flags: true, envelope: true, internalDate: true, ...thread },
  };
}

/** Same reading as the old paperclip: an explicit attachment, or a named text part next to the body. */
export function detectAttachments(structure: MessageStructureObject | undefined): boolean {
  if (!structure) return false;
  let explicit = false;
  let namedText = 0;
  let unnamedText = 0;
  const visit = (node: MessageStructureObject): void => {
    if (node.disposition?.toLowerCase() === 'attachment') {
      explicit = true;
      return;
    }
    if (node.childNodes?.length) {
      for (const child of node.childNodes) visit(child);
      return;
    }
    const type = (node.type ?? '').toLowerCase();
    if (type === 'text/plain' || type === 'text/html' || type === 'application/xhtml+xml') {
      if (node.dispositionParameters?.filename || node.parameters?.name) namedText++;
      else unnamedText++;
    }
  };
  visit(structure);
  return explicit || (namedText > 0 && unnamedText > 0);
}

/** Mailing-list and bulk headers, read from the raw header block (header names are ASCII). */
export function detectBulk(headerBytes: Uint8Array): boolean {
  const block = Buffer.from(headerBytes).toString('latin1');
  if (/^(list-unsubscribe|list-id|list-post)[ \t]*:/im.test(block)) return true;
  return /^precedence[ \t]*:[ \t]*(bulk|list)\b/im.test(block);
}

/** What tells a discussion list from a newsletter, kept for the mail that offers to unsubscribe. */
export function listHeaders(
  block: Uint8Array,
  listUnsubscribe: string | null,
): { listId: string | null; listPost: string | null } {
  if (listUnsubscribe == null) return { listId: null, listPost: null };
  const fields = headerFields(block);
  const value = (name: string) => (fields.get(name) ?? '').replaceAll('\u0000', '').slice(0, 998);
  return { listId: value('list-id'), listPost: value('list-post') };
}

function validDate(value: Date | string | null | undefined): Date | null {
  if (value == null) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Flags as stored and compared. `\Recent` belongs to the session that saw the message first
 * (and is gone from IMAP4rev2): keeping it would make every other session see a flag change.
 */
export function flagsOf(msg: Pick<FetchMessageObject, 'flags'>): string[] {
  return msg.flags ? [...msg.flags].filter((f) => f.toLowerCase() !== '\\recent') : [];
}

/** From a FETCH that returned the header block. */
export function rowFromHeaders(msg: FetchMessageObject, labelStore: boolean): MessageRow {
  if (!msg.headers) throw new Error(`FETCH returned no header block for UID ${msg.uid}`);
  const headers = boundHeaderBlock(msg.headers);
  const h = parseHeadersOnly(headers);
  const from = h.from[0];
  const fromEmail = from?.email ?? '';
  const flags = flagsOf(msg);
  return {
    uid: msg.uid,
    messageId: capField(text(h.messageId)),
    subject: capField(noNul(h.subject)) ?? '',
    fromName: capField(noNul(from?.name || fromEmail.split('@')[0] || '')) ?? '',
    fromEmail: capField(noNul(fromEmail)) ?? '',
    to: h.to,
    cc: h.cc,
    replyTo: h.replyTo,
    inReplyTo: text(h.inReplyTo),
    references: text(h.references),
    // The old engine sorts by INTERNALDATE first: a forged or missing Date header cannot reorder the list.
    date: validDate(msg.internalDate) ?? validDate(h.date) ?? new Date(),
    flags,
    isRead: flags.includes('\\Seen'),
    isStarred: flags.includes('\\Flagged'),
    hasAttachments: detectAttachments(msg.bodyStructure),
    isBulk: detectBulk(headers),
    headerCategory: headerCategory(headerFields(headers)),
    listUnsubscribe: text(h.listUnsubscribe),
    listUnsubscribePost: text(h.listUnsubscribePost),
    ...listHeaders(headers, h.listUnsubscribe),
    providerMsgid: labelStore ? (msg.emailId ?? null) : null,
    providerThreadId: labelStore ? (msg.threadId ?? null) : null,
    ...sender(msg, fromEmail),
    deliveryAddresses: deliveryAddresses(headers),
    senderEvidence: evidenceOf(headers, h),
  };
}

function sender(msg: FetchMessageObject, fromEmail: string): Pick<MessageRow, 'senderName' | 'senderEmail'> {
  const s = distinctSender(msg.envelope?.sender, fromEmail);
  return {
    senderName: s ? capField(noNul(s.name)) : null,
    senderEmail: s ? capField(noNul(s.email)) : null,
  };
}

const addr = (list: MessageAddressObject[] | undefined): Addr[] =>
  (list ?? []).map((a) => ({ name: a.name ?? '', email: a.address ?? '' }));

/**
 * From a FETCH that returned only the ENVELOPE: the fallback for a message whose header block
 * the server would not hand out. The server decoded the envelope, so 8-bit text is its guess.
 */
export function rowFromEnvelope(msg: FetchMessageObject, labelStore: boolean): MessageRow {
  const env = msg.envelope ?? {};
  const from = addr(env.from)[0];
  const fromEmail = from?.email ?? '';
  const flags = flagsOf(msg);
  return {
    uid: msg.uid,
    messageId: capField(text(env.messageId)),
    subject: capField(noNul(env.subject ?? '')) ?? '',
    fromName: capField(noNul(from?.name || fromEmail.split('@')[0] || '')) ?? '',
    fromEmail: capField(noNul(fromEmail)) ?? '',
    to: addr(env.to),
    cc: addr(env.cc),
    replyTo: addr(env.replyTo),
    inReplyTo: text(env.inReplyTo),
    references: null,
    date: validDate(msg.internalDate) ?? validDate(env.date) ?? new Date(),
    flags,
    isRead: flags.includes('\\Seen'),
    isStarred: flags.includes('\\Flagged'),
    hasAttachments: detectAttachments(msg.bodyStructure),
    isBulk: false,
    listUnsubscribe: null,
    listUnsubscribePost: null,
    providerMsgid: labelStore ? (msg.emailId ?? null) : null,
    providerThreadId: labelStore ? (msg.threadId ?? null) : null,
    ...sender(msg, fromEmail),
    deliveryAddresses: [],
  };
}
