// Thread assignment for rows the sync writes: the header chain first, then the old subject
// fallback for replies whose client dropped References and In-Reply-To, then the re-pointing of
// rows that used a just-arrived message as their provisional root.

import type { Database } from '@plimail/core';
import { sql } from 'kysely';

type Executor = Database;
type Addr = { email?: string | null };

export type ThreadInput = {
  messageId: string | null;
  references: string | null;
  inReplyTo: string | null;
  subject: string;
  fromEmail: string;
  to: readonly Addr[];
  cc: readonly Addr[];
  isBulk: boolean | null;
  date: Date;
};

/** Candidates the subject fallback looks at: a subject shared by more is a notification. */
export const SUBJECT_CANDIDATE_LIMIT = 200;
/** Only this recent mail can be what a header-less reply answers. */
export const SUBJECT_WINDOW_DAYS = 90;

const PREFIXES = 're|fw|fwd|aw|sv|vs|tr|wg|ant|antw|ref|rif|ynt|odp|vb|atb';
const PREFIX = new RegExp(`^(?:${PREFIXES})\\s*:\\s*`, 'i');
// The stored `normalized_subject` column strips at most three prefixes, without trimming first.
const STORED_PREFIX = new RegExp(`^(?:${PREFIXES})[ \\t\\n\\r\\f\\v]*:[ \\t\\n\\r\\f\\v]*`, 'i');
const NO_REPLY_LOCAL = /^(?:no|do[-_.]?not)[-_.]?reply(?:[-_.+]|$)/;

/** Message-IDs of the References chain, oldest first, then In-Reply-To. */
export function threadCandidates(row: Pick<ThreadInput, 'references' | 'inReplyTo'>): string[] {
  const ids = row.references?.match(/<[^>]+>/g) ?? [];
  const out = [...new Set(ids)];
  if (row.inReplyTo && !out.includes(row.inReplyTo)) out.push(row.inReplyTo);
  return out;
}

/** The subject without any number of reply or forward prefixes, lowercased. */
export function normalizeSubject(subject: string | null | undefined): string {
  let s = (subject ?? '').trim();
  for (let prev = ''; s !== prev; ) {
    prev = s;
    s = s.replace(PREFIX, '').trim();
  }
  return s.toLowerCase();
}

/** What PostgreSQL computes into `messages.normalized_subject` for this subject. */
export function storedNormalizedSubject(subject: string | null | undefined): string {
  let s = subject ?? '';
  for (let i = 0; i < 3; i++) s = s.replace(STORED_PREFIX, '');
  return s.replace(/^ +| +$/g, '').toLowerCase();
}

export const hasReplyPrefix = (subject: string | null | undefined): boolean =>
  typeof subject === 'string' && PREFIX.test(subject.trim());

const norm = (a: Addr | string | null | undefined): string =>
  String((typeof a === 'string' ? a : a?.email) ?? '')
    .trim()
    .toLowerCase();

/** no-reply@, noreply+x@, do-not-reply-orders@ and the like: nobody answers those. */
export function isNoReplySender(address: string | null | undefined): boolean {
  const s = norm(address);
  const at = s.lastIndexOf('@');
  return at > 0 && NO_REPLY_LOCAL.test(s.slice(0, at));
}

type Parties = { sender: string; recipients: Set<string> };

/** Sender and recipients, without the account's own addresses (they are on everything). */
function parties(
  m: { fromEmail: string | null; to: readonly Addr[]; cc: readonly Addr[] },
  own: Set<string>,
): Parties {
  const recipients = new Set<string>();
  for (const a of [...m.to, ...m.cc]) {
    const v = norm(a);
    if (v && !own.has(v)) recipients.add(v);
  }
  const sender = norm(m.fromEmail);
  return { sender: sender && !own.has(sender) ? sender : '', recipients };
}

const sameSender = (a: Parties, b: Parties): boolean => Boolean(a.sender) && a.sender === b.sender;

/** One of the two wrote to the other's sender. A shared recipient alone is not a link. */
function isExchange(a: Parties, b: Parties): boolean {
  if (a.sender === b.sender) return false;
  if (a.sender && b.recipients.has(a.sender)) return true;
  if (b.sender && a.recipients.has(b.sender)) return true;
  return false;
}

/** The account's own addresses: its login address and every alias. */
export async function ownAddresses(db: Executor, accountId: string): Promise<Set<string>> {
  const rows = await db
    .selectFrom('email_accounts')
    .select('email_address as addr')
    .where('id', '=', accountId)
    .unionAll(db.selectFrom('account_aliases').select('email as addr').where('account_id', '=', accountId))
    .execute();
  return new Set(rows.map((r) => norm(r.addr)).filter(Boolean));
}

type Candidate = {
  messageId: string | null;
  threadId: string;
  fromEmail: string | null;
  to: readonly Addr[];
  cc: readonly Addr[];
  isBulk: boolean | null;
  date: number;
};

const addrList = (v: unknown): Addr[] => {
  if (Array.isArray(v)) return v as Addr[];
  if (typeof v === 'string') {
    try {
      const parsed = JSON.parse(v);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
};

/** Subject fallback over one candidate list, oldest first (rules of #468, #649). */
function pickBySubject(row: ThreadInput, mine: Parties, own: Set<string>, list: Candidate[]): string | null {
  const replyPrefix = hasReplyPrefix(row.subject);
  for (const c of list) {
    const theirs = parties(c, own);
    if (c.isBulk === true || isNoReplySender(c.fromEmail)) {
      // A bulk or no-reply message holds a thread only for mail addressed to its sender.
      if (isExchange(mine, theirs) && mine.recipients.has(theirs.sender)) return c.threadId;
      continue;
    }
    if (isExchange(mine, theirs) || (replyPrefix && sameSender(mine, theirs))) return c.threadId;
  }
  return null;
}

/**
 * Thread ids for a batch of rows about to be written, in batch order. Rows earlier in the batch
 * count as already stored, as they would if the batch were written one row at a time.
 *
 * Header chain: the root's thread if known, else the newest known ancestor, else the root's
 * Message-ID as a provisional id (the root takes its own id when it arrives). No chain: the
 * subject fallback, which needs a shared correspondent, never joins bulk or no-reply mail, and
 * joins the same sender only with a reply prefix. Nothing matched starts a thread.
 */
export async function assignThreadIds(
  db: Executor,
  accountId: string,
  rows: readonly ThreadInput[],
  now: number = Date.now(),
): Promise<(string | null)[]> {
  const wanted = [...new Set(rows.flatMap((r) => threadCandidates(r)))];
  const known = new Map<string, string>();
  if (wanted.length > 0) {
    const found = await db
      .selectFrom('messages')
      .select(['message_id', 'thread_id'])
      .where('account_id', '=', accountId)
      .where('message_id', '=', sql<string>`ANY(${wanted}::text[])`)
      .where('thread_id', 'is not', null)
      .execute();
    for (const f of found) if (f.message_id && f.thread_id) known.set(f.message_id, f.thread_id);
  }

  let own: Set<string> | null = null;
  const stored = new Map<string, Candidate[]>();
  const inBatch: Array<Candidate & { normalized: string }> = [];
  const since = now - SUBJECT_WINDOW_DAYS * 86_400_000;

  const storedCandidates = async (normalized: string): Promise<Candidate[]> => {
    const cached = stored.get(normalized);
    if (cached) return cached;
    const found = await db
      .selectFrom('messages')
      .select(['message_id', 'thread_id', 'from_email', 'to_addresses', 'cc_addresses', 'is_bulk', 'date'])
      .where('account_id', '=', accountId)
      .where('is_deleted', '=', false)
      .where('thread_id', 'is not', null)
      .where('normalized_subject', '=', normalized)
      .where('date', '>', new Date(since))
      .orderBy('date', 'asc')
      // One more than the cap: the row's own Message-ID may be among them and is left out below.
      .limit(SUBJECT_CANDIDATE_LIMIT + 1)
      .execute();
    const list = found.map((f) => ({
      messageId: f.message_id,
      threadId: f.thread_id as string,
      fromEmail: f.from_email,
      to: addrList(f.to_addresses),
      cc: addrList(f.cc_addresses),
      isBulk: f.is_bulk,
      date: f.date ? new Date(f.date).getTime() : 0,
    }));
    stored.set(normalized, list);
    return list;
  };

  const out: (string | null)[] = [];
  // What adoptProvisionalRoots does in the database, done on what this batch already read, so
  // later rows see the same thread ids they would after a one-row-at-a-time write.
  const retarget = (from: string, to: string) => {
    for (const [mid, t] of known) if (t === from && mid !== from) known.set(mid, to);
    for (const list of [...stored.values(), inBatch])
      for (const c of list) if (c.threadId === from && c.messageId !== from) c.threadId = to;
    out.forEach((t, i) => {
      if (t === from && rows[i]?.messageId !== from) out[i] = to;
    });
  };
  for (const row of rows) {
    const threadId = await assignOne(row);
    if (row.messageId && threadId && threadId !== row.messageId) retarget(row.messageId, threadId);
    out.push(threadId);
    if (row.messageId && threadId) {
      if (!known.has(row.messageId)) known.set(row.messageId, threadId);
      inBatch.push({
        messageId: row.messageId,
        threadId,
        normalized: storedNormalizedSubject(row.subject),
        fromEmail: row.fromEmail,
        to: row.to,
        cc: row.cc,
        isBulk: row.isBulk,
        date: row.date.getTime(),
      });
    }
  }
  return out;

  async function assignOne(row: ThreadInput): Promise<string | null> {
    if (!row.messageId) return null;
    const chain = threadCandidates(row);
    if (chain.length > 0) {
      const root = chain[0] as string;
      const rooted = known.get(root);
      if (rooted) return rooted;
      for (let i = chain.length - 1; i >= 0; i--) {
        const t = known.get(chain[i] as string);
        if (t) return t;
      }
      return root;
    }

    if (row.isBulk === true || isNoReplySender(row.fromEmail)) return row.messageId;
    const normalized = normalizeSubject(row.subject);
    if (!normalized) return row.messageId;
    own ??= await ownAddresses(db, accountId);
    const mine = parties(row, own);
    if (!mine.sender && mine.recipients.size === 0) return row.messageId;

    const self = row.messageId;
    const fromDb = (await storedCandidates(normalized))
      .filter((c) => c.messageId !== self)
      .slice(0, SUBJECT_CANDIDATE_LIMIT);
    const fromBatch = inBatch.filter(
      (c) => c.normalized === normalized && c.messageId !== self && c.date > since,
    );
    const list = [...fromDb, ...fromBatch].sort((a, b) => a.date - b.date).slice(0, SUBJECT_CANDIDATE_LIMIT);
    return pickBySubject(row, mine, own, list) ?? row.messageId;
  }
}

/**
 * A message that turned out to belong to another thread takes along the rows that used it as
 * their provisional root (a reply synced before the message it answers). Deleted rows included:
 * the header chain reads them too, and a stale root left on one would split the next reply.
 */
export async function adoptProvisionalRoots(
  db: Executor,
  accountId: string,
  assigned: ReadonlyArray<{ messageId: string | null; threadId: string | null }>,
): Promise<number> {
  // The batch already applied these moves to its own thread ids (see assignThreadIds), so each
  // target is final and one UPDATE does what one per message would.
  const moves = new Map<string, string>();
  for (const a of assigned) {
    if (a.messageId && a.threadId && a.threadId !== a.messageId && !moves.has(a.messageId))
      moves.set(a.messageId, a.threadId);
  }
  if (moves.size === 0) return 0;
  const from = [...moves.keys()];
  const to = [...moves.values()];
  const res = await sql`
    UPDATE messages m SET thread_id = v.new_id
      FROM unnest(${from}::text[], ${to}::text[]) AS v(old_id, new_id)
     WHERE m.account_id = ${accountId}
       AND m.thread_id = v.old_id
       AND m.message_id <> v.old_id
       AND v.new_id <> v.old_id`.execute(db);
  return Number(res.numAffectedRows ?? 0);
}
