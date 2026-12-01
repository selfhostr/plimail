// Turns what a header FETCH returned into a `messages` row, the way the old engine filled it.

import { type Addr, parseHeadersOnly } from '@plimail/mime';
import type { FetchMessageObject, MessageAddressObject, MessageStructureObject } from 'imapflow';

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
  listUnsubscribePost: string | null;
  providerMsgid: string | null;
};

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
  const h = parseHeadersOnly(msg.headers);
  const from = h.from[0];
  const fromEmail = from?.email ?? '';
  const flags = flagsOf(msg);
  return {
    uid: msg.uid,
    messageId: capField(text(h.messageId)),
    subject: noNul(h.subject),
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
    isBulk: detectBulk(msg.headers),
    listUnsubscribe: text(h.listUnsubscribe),
    listUnsubscribePost: text(h.listUnsubscribePost),
    providerMsgid: labelStore ? (msg.emailId ?? null) : null,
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
    subject: noNul(env.subject ?? ''),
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
  };
}

/** Message-IDs of the References chain, oldest first, then In-Reply-To. */
export function threadCandidates(row: Pick<MessageRow, 'references' | 'inReplyTo'>): string[] {
  const ids = row.references?.match(/<[^<>\s]+>/g) ?? [];
  const out = [...new Set(ids)];
  if (row.inReplyTo && !out.includes(row.inReplyTo)) out.push(row.inReplyTo);
  return out;
}

/**
 * Thread id from the header chain: the root's thread if cached, else the newest cached ancestor,
 * else the root's Message-ID as a provisional id (the root takes its own id when it arrives, so
 * the two converge). No chain: the message roots its own thread. The old subject-based fallback
 * for header-less replies is not ported.
 */
export function threadIdFor(
  row: Pick<MessageRow, 'messageId' | 'references' | 'inReplyTo'>,
  known: ReadonlyMap<string, string>,
): string | null {
  if (!row.messageId) return null;
  const chain = threadCandidates(row);
  if (chain.length === 0) return row.messageId;
  const root = chain[0] as string;
  const rooted = known.get(root);
  if (rooted) return rooted;
  for (let i = chain.length - 1; i >= 0; i--) {
    const t = known.get(chain[i] as string);
    if (t) return t;
  }
  return root;
}
