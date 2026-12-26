// What a JMAP Email and Mailbox become in the read model (the JMAP plan §2): pure functions, no I/O.
// - Keywords: `$seen`, `$flagged`, `$answered`, `$draft` are the IMAP system flags; other keywords stay as they
//   are, lower case; keywords a server derives from the content ($hasattachment...) are not the user's and
//   are left out, so they never show as flags or labels.
// - A row is built from the Email's raw header fields (`headers`), parsed by the same code as an IMAP header
//   block, so Message-ID (angle brackets kept), subject, addresses and list headers read as they do for IMAP.
// - Mailbox paths: the role `inbox` is `INBOX` whatever its name, children joined with `/`.
import {
  capField,
  deliveryAddresses,
  detectBulk,
  distinctSender,
  headerCategory,
  headerFields,
  listHeaders,
  type MessageRow,
} from '@plimail/imap';
import { boundHeaderBlock, parseHeadersOnly } from '@plimail/mime';

const SYSTEM: Record<string, string> = {
  $seen: '\\Seen',
  $flagged: '\\Flagged',
  $answered: '\\Answered',
  $draft: '\\Draft',
};

/** Keywords a server sets from the message itself (Stalwart, Fastmail): not flags, never labels. */
export const SERVER_KEYWORDS: ReadonlySet<string> = new Set([
  '$hasattachment',
  '$hasnoattachment',
  '$canunsubscribe',
  '$ismailinglist',
  '$hasmemo',
  '$recent',
]);

/** The flags a JMAP `keywords` object stands for, sorted: system flags first, then keywords, lower case. */
export function keywordsToFlags(keywords: Record<string, unknown> | null | undefined): string[] {
  const system: string[] = [];
  const other: string[] = [];
  for (const [k, on] of Object.entries(keywords ?? {})) {
    if (on !== true) continue;
    const key = k.toLowerCase();
    const flag = SYSTEM[key];
    if (flag) system.push(flag);
    else if (!SERVER_KEYWORDS.has(key)) other.push(key);
  }
  return [...new Set(system)].sort().concat([...new Set(other)].sort());
}

export type JmapAddress = { name?: string | null; email?: string | null };

/** The properties of `Email/get` a row is built from. */
export const EMAIL_PROPERTIES = [
  'id',
  'blobId',
  'threadId',
  'mailboxIds',
  'keywords',
  'size',
  'receivedAt',
  'hasAttachment',
  'preview',
  'headers',
  'sender',
] as const;

/** What a membership or flag check needs. */
export const LIGHT_PROPERTIES = ['id', 'mailboxIds', 'keywords'] as const;

export type JmapEmail = {
  id: string;
  blobId?: string | null;
  threadId?: string | null;
  mailboxIds: Record<string, boolean>;
  keywords?: Record<string, boolean> | null;
  size?: number | null;
  receivedAt?: string | null;
  hasAttachment?: boolean | null;
  preview?: string | null;
  headers?: Array<{ name: string; value: string }> | null;
  sender?: JmapAddress[] | null;
};

export type LightEmail = Pick<JmapEmail, 'id' | 'mailboxIds' | 'keywords'>;

/** The header block the Email's raw header fields make up, as UTF-8 bytes. */
export function headerBlock(email: Pick<JmapEmail, 'headers'>): Uint8Array {
  const lines = (email.headers ?? []).map((h) => `${h.name}:${h.value}`);
  return boundHeaderBlock(new TextEncoder().encode(`${lines.join('\r\n')}\r\n\r\n`));
}

const noNul = (s: string): string => s.replaceAll('\u0000', '');
const text = (s: string | null | undefined): string | null => (s == null ? null : noNul(s));

function validDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** The `messages` row of an Email at synthetic UID `uid` (the same row in each of its folders). */
export function rowFromEmail(email: JmapEmail, uid: number): MessageRow {
  const block = headerBlock(email);
  const h = parseHeadersOnly(block);
  const from = h.from[0];
  const fromEmail = from?.email ?? '';
  const flags = keywordsToFlags(email.keywords);
  const sender = distinctSender(
    (email.sender ?? []).map((s) => ({ name: s.name ?? '', address: s.email ?? '' })),
    fromEmail,
  );
  return {
    uid,
    messageId: capField(text(h.messageId)),
    subject: capField(noNul(h.subject)) ?? '',
    fromName: capField(noNul(from?.name || fromEmail.split('@')[0] || '')) ?? '',
    fromEmail: capField(noNul(fromEmail)) ?? '',
    to: h.to,
    cc: h.cc,
    replyTo: h.replyTo,
    inReplyTo: text(h.inReplyTo),
    references: text(h.references),
    // As IMAP sorts by INTERNALDATE: the server's receivedAt first, a forged Date header cannot reorder.
    date: validDate(email.receivedAt) ?? validDate(h.date) ?? new Date(),
    flags,
    isRead: flags.includes('\\Seen'),
    isStarred: flags.includes('\\Flagged'),
    hasAttachments: email.hasAttachment === true,
    isBulk: detectBulk(block),
    headerCategory: headerCategory(headerFields(block)),
    listUnsubscribe: text(h.listUnsubscribe),
    listUnsubscribePost: text(h.listUnsubscribePost),
    ...listHeaders(block, h.listUnsubscribe),
    providerMsgid: null,
    senderName: sender ? capField(noNul(sender.name)) : null,
    senderEmail: sender ? capField(noNul(sender.email)) : null,
    deliveryAddresses: deliveryAddresses(block),
  };
}

export type JmapMailbox = {
  id: string;
  name: string;
  parentId?: string | null;
  role?: string | null;
  totalEmails?: number;
  unreadEmails?: number;
};

export type MailboxFolder = {
  mailboxId: string;
  path: string;
  name: string;
  specialUse: string | null;
  total: number | null;
  unread: number | null;
};

/** Role to the special-use attribute IMAP would list (RFC 6154 names). */
export function specialUseOf(role: string | null | undefined): string | null {
  if (!role || role === 'inbox') return null;
  return `\\${role.charAt(0).toUpperCase()}${role.slice(1)}`;
}

/** Mailboxes of one account, and characters of a path: the read model indexes paths, a longer one cannot be stored. */
export const MAX_MAILBOXES = 10_000;
export const MAX_PATH_CHARS = 2_000;

/**
 * The folder of each mailbox. A parent that is not in the list (or a cycle) makes a mailbox top level. Two
 * mailboxes that would get the same path (a `/` in a name) keep it apart with the mailbox id. Throws past
 * MAX_MAILBOXES or MAX_PATH_CHARS.
 */
export function mailboxFolders(list: readonly JmapMailbox[]): MailboxFolder[] {
  if (list.length > MAX_MAILBOXES) throw new Error(`the server lists more than ${MAX_MAILBOXES} mailboxes`);
  const byId = new Map(list.map((m) => [m.id, m]));
  const memo = new Map<string, string>();
  const pathOf = (m: JmapMailbox, seen: Set<string>): string => {
    const known = memo.get(m.id);
    if (known !== undefined) return known;
    // A level takes two characters at least ("a/"): a deeper tree cannot fit, and is not walked.
    if (seen.size * 2 > MAX_PATH_CHARS) throw new Error('the server nests its mailboxes too deep');
    let path: string;
    if (m.role === 'inbox') path = 'INBOX';
    else {
      const parent = m.parentId ? byId.get(m.parentId) : undefined;
      path = parent && !seen.has(parent.id) ? `${pathOf(parent, seen.add(m.id))}/${m.name}` : m.name;
    }
    if (path.length > MAX_PATH_CHARS) throw new Error('a mailbox of the server has a name too long');
    memo.set(m.id, path);
    return path;
  };
  const used = new Set<string>();
  // inbox first, so a mailbox named "INBOX" elsewhere cannot take its path
  const ordered = [...list].sort((a, b) => Number(b.role === 'inbox') - Number(a.role === 'inbox'));
  return ordered.map((m) => {
    let path = pathOf(m, new Set());
    if (used.has(path)) path = `${path} [${m.id}]`;
    used.add(path);
    return {
      mailboxId: m.id,
      path,
      name: m.role === 'inbox' ? 'INBOX' : m.name,
      specialUse: specialUseOf(m.role),
      total: typeof m.totalEmails === 'number' ? m.totalEmails : null,
      unread: typeof m.unreadEmails === 'number' ? m.unreadEmails : null,
    };
  });
}
