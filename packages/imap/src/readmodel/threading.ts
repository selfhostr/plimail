// Thread assignment for rows the sync writes: Gmail's thread id or the header chain first, then
// the old subject fallback for replies whose client dropped References and In-Reply-To, then the
// merges a row reveals (rows that waited for it, threads it links).

import { createHash } from 'node:crypto';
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
  /** Gmail's X-GM-THRID, only from a label store. */
  providerThreadId?: string | null;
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

/** References kept per message: the root and the newest. RFC 5322 truncation keeps the same ends. */
export const MAX_CHAIN = 100;
/** Distinct known threads one message may merge. More is a forged or broken References list. */
export const MAX_MERGED_THREADS = 4;

const ANGLED = /<([^<>]*)>/g;

const idOf = (inner: string): string | null => {
  const id = inner.replace(/\s+/g, '');
  return id ? `<${id}>` : null;
};

/**
 * The form every comparison uses: one `<id>`, with any folding whitespace removed. A value
 * without brackets is taken whole when it is a single token (`abc@host`); anything else that has
 * no bracketed id (a sentence, `<>`) is no Message-ID at all.
 */
export function canonicalMessageId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  for (const m of raw.matchAll(ANGLED)) {
    const id = idOf(m[1] as string);
    if (id) return id;
  }
  const bare = raw.trim();
  return bare && !/[\s<>]/.test(bare) ? `<${bare}>` : null;
}

/**
 * Every id a References or In-Reply-To header names, in order. Bare tokens count only in
 * References: an In-Reply-To without brackets is prose ("your message of ... to bob@x").
 */
function idsIn(header: string | null | undefined, bare: boolean): string[] {
  if (!header) return [];
  const out: string[] = [];
  if (header.includes('<')) {
    for (const m of header.matchAll(ANGLED)) {
      const id = idOf(m[1] as string);
      if (id) out.push(id);
    }
    return out;
  }
  if (!bare) return out;
  for (const token of header.split(/[\s,]+/)) if (token.includes('@')) out.push(`<${token}>`);
  return out;
}

/**
 * Message-IDs of the References chain, oldest first, then those of In-Reply-To, each once and
 * never the message's own. A chain longer than MAX_CHAIN keeps its root and its newest ids.
 */
export function threadCandidates(
  row: Pick<ThreadInput, 'references' | 'inReplyTo'> & { messageId?: string | null },
): string[] {
  const self = canonicalMessageId(row.messageId);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of [...idsIn(row.references, true), ...idsIn(row.inReplyTo, false)]) {
    if (id === self || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out.length > MAX_CHAIN ? [out[0] as string, ...out.slice(out.length - MAX_CHAIN + 1)] : out;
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
  // Loops, not ` +$`: that pattern starts again at each space of a long run in the middle.
  let start = 0;
  let end = s.length;
  while (s[start] === ' ') start++;
  while (end > start && s[end - 1] === ' ') end--;
  return s.slice(start, end).toLowerCase();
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

/** A thread as the plan sees it. A merged thread points at the one it joined (union-find). */
type Thread = { id: string; into: Thread | null };

function rootOf(t: Thread): Thread {
  let r = t;
  while (r.into) r = r.into;
  for (let c = t; c.into && c.into !== r; ) {
    const next: Thread = c.into;
    c.into = r;
    c = next;
  }
  return r;
}

function join(t: Thread, target: Thread): void {
  const a = rootOf(t);
  const b = rootOf(target);
  if (a !== b) a.into = b;
}

type Candidate = {
  messageId: string | null;
  thread: Thread;
  fromEmail: string | null;
  to: readonly Addr[];
  cc: readonly Addr[];
  isBulk: boolean | null;
  date: number;
  parties?: Parties;
};

/** A stored row that carries a Message-ID the batch asks about. */
export type StoredMessage = {
  messageId: string;
  threadId: string;
  fromEmail: string | null;
  normalizedSubject: string | null;
};

/** A stored row the subject fallback may join. */
export type StoredCandidate = Omit<Candidate, 'thread' | 'parties'> & { threadId: string };

/** What the plan reads from the account's stored rows. */
export type ThreadLookups = {
  /** Rows with a thread, deleted ones included, whose Message-ID is one of `ids`, oldest first. */
  byMessageIds(ids: readonly string[]): Promise<StoredMessage[]>;
  /** Which of `ids` stored rows use as their thread id. */
  usedThreadIds(ids: readonly string[]): Promise<string[]>;
  /** Live rows of this normalized subject newer than `since`, oldest first, at most `limit`. */
  bySubject(normalized: string, since: Date, limit: number): Promise<StoredCandidate[]>;
  /**
   * `bySubject` for several subjects in one query, each answered as `bySubject` would be. The plan asks for
   * every subject its batch may look up at once, so a batch of new mail costs one query here, not one per row.
   */
  bySubjects?(
    normalized: readonly string[],
    since: Date,
    limit: number,
  ): Promise<Map<string, StoredCandidate[]>>;
  ownAddresses(): Promise<Set<string>>;
};

/** Stored rows whose thread id is `from` take `to`. */
export type ThreadMerge = { from: string; to: string };
export type ThreadPlan = { threadIds: (string | null)[]; merges: ThreadMerge[] };

const GMAIL_THREAD = /^\d{1,20}$/;
const gmailThread = (row: ThreadInput): string | null =>
  row.providerThreadId && GMAIL_THREAD.test(row.providerThreadId) ? `gm:${row.providerThreadId}` : null;

/** Subject fallback over one candidate list, oldest first (rules of #468, #649). */
function pickBySubject(row: ThreadInput, mine: Parties, own: Set<string>, list: Candidate[]): Thread | null {
  const replyPrefix = hasReplyPrefix(row.subject);
  for (const c of list) {
    c.parties ??= parties(c, own);
    const theirs = c.parties;
    if (c.isBulk === true || isNoReplySender(c.fromEmail)) {
      // A bulk or no-reply message holds a thread only for mail addressed to its sender.
      if (isExchange(mine, theirs) && mine.recipients.has(theirs.sender)) return c.thread;
      continue;
    }
    if (isExchange(mine, theirs) || (replyPrefix && sameSender(mine, theirs))) return c.thread;
  }
  return null;
}

/** Inserts by date into a list kept oldest first and no longer than `cap`. */
function insertByDate(list: Candidate[], c: Candidate, cap: number): void {
  if (list.length >= cap && c.date >= (list.at(-1) as Candidate).date) return;
  let i = list.length;
  while (i > 0 && (list[i - 1] as Candidate).date > c.date) i--;
  list.splice(i, 0, c);
  if (list.length > cap) list.pop();
}

/** A thread id for a message whose Message-ID another, different message already uses. */
function collisionId(mid: string, from: string, subject: string): string {
  return `${mid}#${createHash('sha256').update(`${from}\n${subject}`).digest('hex').slice(0, 12)}`;
}

/**
 * Thread ids for a batch of rows about to be written, in batch order, and the stored threads
 * the batch merges. Rows earlier in the batch count as already stored, as they would if the
 * batch were written one row at a time. The cost is linear in the batch.
 *
 * - Gmail's X-GM-THRID, when the row has one, names the thread (`gm:<id>`). Header threads it
 *   links to are brought along; other Gmail threads are left to Gmail.
 * - Header chain: the root's thread if known, else the newest known ancestor, else a copy of the
 *   same message elsewhere, else the root's Message-ID as a provisional id.
 * - No chain: a copy of the same message keeps its thread (a move, another folder); else the
 *   subject fallback, which needs a shared correspondent, never joins bulk or no-reply mail, and
 *   joins the same sender only with a reply prefix. Nothing matched starts a thread.
 *
 * Whatever the row links merges into its thread: the threads of its known ancestors (at most
 * MAX_MERGED_THREADS of them), the provisional threads waiting for an ancestor that never came,
 * and the rows waiting for this very message. A different message that reuses a Message-ID
 * never takes over the thread of the first one.
 */
export async function planThreads(
  lookups: ThreadLookups,
  rows: readonly ThreadInput[],
  now: number = Date.now(),
): Promise<ThreadPlan> {
  const since = now - SUBJECT_WINDOW_DAYS * 86_400_000;
  const chains = rows.map((r) => threadCandidates(r));
  const mids = rows.map((r) => canonicalMessageId(r.messageId));

  // The thread an id names now, and the one it named in the database before this batch.
  const live = new Map<string, Thread>();
  const before = new Map<string, Thread>();
  const thread = (id: string): Thread => {
    const t = live.get(id);
    if (t && !t.into) return t;
    // An id merged away earlier in the batch starts afresh, as it would after that row's write.
    const fresh: Thread = { id, into: null };
    live.set(id, fresh);
    if (!before.has(id)) before.set(id, fresh);
    return fresh;
  };
  // Ids stored rows hold: the merges rewrite those.
  const stored = new Set<string>();
  const storedThread = (id: string): Thread => {
    stored.add(id);
    return before.get(id) ?? thread(id);
  };

  type Known = { thread: Thread; from: string; subject: string };
  const known = new Map<string, Known[]>();
  const remember = (mid: string, k: Known) => {
    const list = known.get(mid);
    if (list) list.push(k);
    else known.set(mid, [k]);
  };

  const wanted = new Set<string>();
  chains.forEach((chain, i) => {
    for (const id of chain) wanted.add(id);
    const mid = mids[i];
    if (mid) wanted.add(mid);
  });
  const probe = new Set(wanted);
  for (const r of rows) {
    const gm = gmailThread(r);
    if (gm) probe.add(gm);
  }
  if (wanted.size > 0)
    for (const f of await lookups.byMessageIds([...wanted])) {
      const mid = canonicalMessageId(f.messageId);
      if (mid)
        remember(mid, {
          thread: storedThread(f.threadId),
          from: norm(f.fromEmail),
          subject: f.normalizedSubject ?? '',
        });
    }
  if (probe.size > 0) for (const id of await lookups.usedThreadIds([...probe])) storedThread(id);

  let own: Set<string> | null = null;
  const bySubject = new Map<string, { list: Candidate[]; loaded: boolean }>();
  const subjectEntry = (normalized: string) => {
    let e = bySubject.get(normalized);
    if (!e) {
      e = { list: [], loaded: false };
      bySubject.set(normalized, e);
    }
    return e;
  };
  // One more than the cap: the row's own Message-ID may be among them and is left out.
  const cap = SUBJECT_CANDIDATE_LIMIT + 1;

  // The subject fallback runs for a row with no header chain, no Gmail thread, no known copy, that is neither
  // bulk nor no-reply: read all those subjects together. A row that turns out not to need it costs a few
  // rows read, never a different answer (the candidates of a subject only enter the plan when it asks).
  const prefetched = new Map<string, StoredCandidate[]>();
  if (lookups.bySubjects) {
    const subjects = new Set<string>();
    rows.forEach((row, i) => {
      if ((chains[i] ?? []).length > 0 || gmailThread(row)) return;
      if (row.isBulk === true || isNoReplySender(row.fromEmail)) return;
      const normalized = normalizeSubject(row.subject);
      if (!normalized) return;
      const mid = mids[i];
      const from = norm(row.fromEmail);
      const subject = storedNormalizedSubject(row.subject);
      if (
        mid &&
        known.get(mid)?.some((e) => e.from === from && (!e.subject || !subject || e.subject === subject))
      )
        return;
      subjects.add(normalized);
    });
    if (subjects.size > 0) {
      const found = await lookups.bySubjects([...subjects], new Date(since), cap);
      for (const normalized of subjects) prefetched.set(normalized, found.get(normalized) ?? []);
    }
  }

  const out: (Thread | null)[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] as ThreadInput;
    const mid = mids[i] ?? null;
    const from = norm(row.fromEmail);
    const subject = storedNormalizedSubject(row.subject);
    const t = await assignOne(row, chains[i] ?? [], mid, from, subject);
    out.push(t);
    if (!t) continue;
    if (mid) remember(mid, { thread: t, from, subject });
    const date = row.date.getTime();
    if (date > since)
      insertByDate(
        subjectEntry(subject).list,
        {
          messageId: mid,
          thread: t,
          fromEmail: row.fromEmail,
          to: row.to,
          cc: row.cc,
          isBulk: row.isBulk,
          date,
        },
        cap,
      );
  }

  const merges: ThreadMerge[] = [];
  for (const id of stored) {
    const to = rootOf(before.get(id) as Thread).id;
    if (to !== id) merges.push({ from: id, to });
  }
  return { threadIds: out.map((t) => (t ? rootOf(t).id : null)), merges };

  async function assignOne(
    row: ThreadInput,
    chain: string[],
    mid: string | null,
    from: string,
    subject: string,
  ): Promise<Thread | null> {
    const entries = mid ? known.get(mid) : undefined;
    // Same sender and subject: a copy of this message (another folder, a move, a label).
    const copy = entries?.find((e) => e.from === from && (!e.subject || !subject || e.subject === subject));
    const collision = entries !== undefined && entries.length > 0 && !copy;
    const waiting = mid && !collision ? thread(mid) : null;
    const gm = gmailThread(row);

    const linked = new Set<Thread>();
    const phantoms: Thread[] = [];
    let first: Thread | null = null;
    let newest: Thread | null = null;
    for (let i = 0; i < chain.length; i++) {
      const id = chain[i] as string;
      const k = known.get(id)?.[0];
      if (!k) {
        phantoms.push(thread(id));
        continue;
      }
      const r = rootOf(k.thread);
      if (i === 0) first = r;
      newest = r;
      linked.add(r);
    }

    let target: Thread | null;
    if (gm) target = thread(gm);
    else if (chain.length > 0)
      target = first ?? newest ?? (copy ? rootOf(copy.thread) : (phantoms[0] ?? null));
    else if (copy) target = rootOf(copy.thread);
    else target = (await bySubjectFallback(row, mid)) ?? waiting;
    if (!target && mid) {
      const id = collisionId(mid, from, subject);
      stored.add(id);
      target = thread(id);
    }
    if (!target) return null;

    for (const t of phantoms) join(t, target);
    if (linked.size <= MAX_MERGED_THREADS)
      for (const t of linked) if (!(gm && t.id.startsWith('gm:'))) join(t, target);
    if (copy) join(copy.thread, target);
    if (waiting) join(waiting, target);
    return target;
  }

  async function bySubjectFallback(row: ThreadInput, mid: string | null): Promise<Thread | null> {
    if (row.isBulk === true || isNoReplySender(row.fromEmail)) return null;
    const normalized = normalizeSubject(row.subject);
    if (!normalized) return null;
    own ??= await lookups.ownAddresses();
    const mine = parties(row, own);
    if (!mine.sender && mine.recipients.size === 0) return null;
    const entry = subjectEntry(normalized);
    if (!entry.loaded) {
      entry.loaded = true;
      const found = prefetched.get(normalized) ?? (await lookups.bySubject(normalized, new Date(since), cap));
      for (const { threadId, ...c } of found)
        insertByDate(
          entry.list,
          { ...c, messageId: canonicalMessageId(c.messageId), thread: storedThread(threadId) },
          cap,
        );
    }
    const list = entry.list
      .filter((c) => mid === null || c.messageId !== mid)
      .slice(0, SUBJECT_CANDIDATE_LIMIT);
    return pickBySubject(row, mine, own, list);
  }
}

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

type SubjectRow = {
  message_id: string | null;
  thread_id: string | null;
  from_email: string | null;
  to_addresses: unknown;
  cc_addresses: unknown;
  is_bulk: boolean | null;
  date: Date | string | null;
};

const storedCandidate = (f: SubjectRow): StoredCandidate => ({
  messageId: f.message_id,
  threadId: f.thread_id as string,
  fromEmail: f.from_email,
  to: addrList(f.to_addresses),
  cc: addrList(f.cc_addresses),
  isBulk: f.is_bulk,
  date: f.date ? new Date(f.date).getTime() : 0,
});

/** The plan's reads, against one account's rows only. */
export function accountLookups(db: Executor, accountId: string): ThreadLookups {
  return {
    async byMessageIds(ids) {
      // A stored Message-ID may lack its brackets: ask for both spellings.
      const forms = [...new Set(ids.flatMap((id) => [id, id.slice(1, -1)]))];
      const found = await db
        .selectFrom('messages')
        .select(['message_id', 'thread_id', 'from_email', 'normalized_subject'])
        .where('account_id', '=', accountId)
        .where('message_id', '=', sql<string>`ANY(${forms}::text[])`)
        .where('thread_id', 'is not', null)
        .orderBy('date', 'asc')
        .orderBy('id', 'asc')
        .execute();
      return found.map((f) => ({
        messageId: f.message_id as string,
        threadId: f.thread_id as string,
        fromEmail: f.from_email,
        normalizedSubject: f.normalized_subject,
      }));
    },
    async usedThreadIds(ids) {
      const found = await db
        .selectFrom('messages')
        .select('thread_id')
        .distinct()
        .where('account_id', '=', accountId)
        .where('thread_id', '=', sql<string>`ANY(${[...ids]}::text[])`)
        .execute();
      return found.map((f) => f.thread_id as string);
    },
    async bySubject(normalized, since, limit) {
      const found = await db
        .selectFrom('messages')
        .select(['message_id', 'thread_id', 'from_email', 'to_addresses', 'cc_addresses', 'is_bulk', 'date'])
        .where('account_id', '=', accountId)
        .where('is_deleted', '=', false)
        .where('thread_id', 'is not', null)
        .where('normalized_subject', '=', normalized)
        .where('date', '>', since)
        .orderBy('date', 'asc')
        .limit(limit)
        .execute();
      return found.map(storedCandidate);
    },
    async bySubjects(subjects, since, limit) {
      const out = new Map<string, StoredCandidate[]>();
      if (subjects.length === 0) return out;
      // The same query as bySubject, once per subject inside one statement: each runs on the partial index
      // of (account_id, normalized_subject), with its own LIMIT.
      const { rows } = await sql<SubjectRow & { subject: string }>`
        SELECT s.subject, m.message_id, m.thread_id, m.from_email, m.to_addresses, m.cc_addresses, m.is_bulk, m.date
        FROM unnest(${[...subjects]}::text[]) AS s(subject)
        CROSS JOIN LATERAL (
          SELECT message_id, thread_id, from_email, to_addresses, cc_addresses, is_bulk, date
          FROM messages
          WHERE account_id = ${accountId} AND is_deleted = false AND thread_id IS NOT NULL
            AND normalized_subject = s.subject AND date > ${since}
          ORDER BY date ASC
          LIMIT ${limit}
        ) m
        ORDER BY s.subject, m.date ASC`.execute(db);
      for (const r of rows) {
        const list = out.get(r.subject);
        if (list) list.push(storedCandidate(r));
        else out.set(r.subject, [storedCandidate(r)]);
      }
      return out;
    },
    ownAddresses: () => ownAddresses(db, accountId),
  };
}

/** `planThreads` over one account's stored rows. */
export function assignThreadIds(
  db: Executor,
  accountId: string,
  rows: readonly ThreadInput[],
  now: number = Date.now(),
): Promise<ThreadPlan> {
  return planThreads(accountLookups(db, accountId), rows, now);
}

/**
 * Applies a plan's merges to the account's stored rows, deleted ones included: the header chain
 * reads them too, and a stale thread left on one would split the next reply. Run it before the
 * batch's own rows are written: those already carry their final thread ids.
 */
export async function applyThreadMerges(
  db: Executor,
  accountId: string,
  merges: readonly ThreadMerge[],
): Promise<number> {
  if (merges.length === 0) return 0;
  const res = await sql`
    UPDATE messages m SET thread_id = v.new_id
      FROM unnest(${merges.map((m) => m.from)}::text[], ${merges.map((m) => m.to)}::text[]) AS v(old_id, new_id)
     WHERE m.account_id = ${accountId}
       AND m.thread_id = v.old_id`.execute(db);
  return Number(res.numAffectedRows ?? 0);
}
