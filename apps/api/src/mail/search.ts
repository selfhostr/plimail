// Message search and recipient autocomplete (specs/api/mail-read.md#searchmessages, #searchcontacts).
import type { Database } from '@plimail/core';
import { type RawBuilder, sql } from 'kysely';
import { ROW_COLUMNS } from './lists.ts';
import { enabledAccounts, resolveScope } from './store.ts';

export type SearchFilter = { key: string; value: string; negate: boolean };
export type SearchTerm = { value: string; negate: boolean };

const OPERATOR = /(-?)\b(from|to|subject|has|is|after|before|in):(?:"([^"]*)"|(\S+))/gi;

/** Splits `q` into operators (`from:`, `-is:read`, `subject:"two words"`) and free words. */
export function parseSearchQuery(raw: string): { filters: SearchFilter[]; terms: SearchTerm[] } {
  const filters: SearchFilter[] = [];
  const rest = raw.replace(OPERATOR, (_all, neg: string, key: string, quoted?: string, bare?: string) => {
    const value = (quoted ?? bare ?? '').toLowerCase().trim();
    if (value) filters.push({ key: key.toLowerCase(), value, negate: neg === '-' });
    return ' ';
  });
  const terms: SearchTerm[] = [];
  for (const word of rest.split(/\s+/)) {
    if (!word || word === '-') continue;
    const negate = word.startsWith('-');
    terms.push({ value: negate ? word.slice(1) : word, negate });
  }
  return { filters, terms };
}

/** `in:` wins over the `folder` parameter; `in:all` means every folder; `in:` matches loosely. */
export function folderScope(filters: SearchFilter[], folderParam: string | undefined) {
  let scope: string | null | undefined;
  let fuzzy = false;
  for (const f of filters) {
    if (f.key !== 'in') continue;
    scope = f.value === 'all' ? null : f.value;
    fuzzy = f.value !== 'all';
  }
  if (scope === undefined) return { scope: folderParam?.trim() || null, fuzzy: false };
  return { scope, fuzzy };
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const contains = (s: string) => `%${escapeLike(s)}%`;

/** A negated condition also matches rows where the column is null. */
const maybeNot = (cond: RawBuilder<unknown>, negate: boolean) =>
  negate ? sql`NOT coalesce((${cond}), false)` : cond;

function filterCondition(f: SearchFilter): RawBuilder<unknown> | null {
  const like = contains(f.value);
  switch (f.key) {
    case 'from':
      return maybeNot(sql`(m.from_name ILIKE ${like} OR m.from_email ILIKE ${like})`, f.negate);
    case 'to':
      return maybeNot(
        sql`EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(m.to_addresses, '[]'::jsonb) || coalesce(m.cc_addresses, '[]'::jsonb)) x
          WHERE x->>'email' ILIKE ${like} OR x->>'name' ILIKE ${like})`,
        f.negate,
      );
    case 'subject':
      return maybeNot(sql`m.subject ILIKE ${like}`, f.negate);
    case 'has':
      return f.value === 'attachment' || f.value === 'attachments'
        ? maybeNot(sql`m.has_attachments = true`, f.negate)
        : null;
    case 'is':
      if (f.value === 'unread') return maybeNot(sql`m.is_read = false`, f.negate);
      if (f.value === 'read') return maybeNot(sql`m.is_read = true`, f.negate);
      if (f.value === 'starred') return maybeNot(sql`m.is_starred = true`, f.negate);
      return null;
    case 'after':
    case 'before': {
      const t = Date.parse(f.value);
      if (Number.isNaN(t)) return null;
      const at = new Date(t);
      return maybeNot(f.key === 'after' ? sql`m.date >= ${at}` : sql`m.date < ${at}`, f.negate);
    }
    default:
      return null;
  }
}

/**
 * Body text fed to the `simple` to_tsvector is capped: Postgres refuses a tsvector over about 1 MB. It is a
 * literal (not a parameter) so the expression is the one of `idx_messages_body_simple` (mail/searchIndexes.ts).
 * The `english` arm uses the exact expression of the old GIN index `idx_messages_body` (no `left()`); a row
 * that big could not be indexed in the first place.
 */
export const FTS_BODY_CHAR_CAP = 600_000;

/**
 * The body arm of a free word, on the row `alias`: English full text, or `simple` when the word is only stop
 * words ("about", "with"), which the English configuration drops. Postgres folds the CASE for the given word,
 * so the arm left is the expression of one of the two GIN indexes (`idx_messages_body`, and
 * `idx_messages_body_simple` of mail/searchIndexes.ts).
 */
export function bodyMatch(alias: 'm' | 'b', value: string): RawBuilder<unknown> {
  const r = sql.raw(alias);
  return sql`CASE WHEN numnode(plainto_tsquery('english', ${value})) > 0
      THEN to_tsvector('english', coalesce(${r}.body_text, '')) @@ plainto_tsquery('english', ${value})
      ELSE to_tsvector('simple', left(coalesce(${r}.body_text, ''), ${sql.lit(FTS_BODY_CHAR_CAP)})) @@ plainto_tsquery('simple', ${value})
    END`;
}

/** Below this length no trigram can be taken from `%word%`: the ILIKE arms cannot use an index. */
const TRIGRAM_MIN = 3;

/**
 * A free word matches the sender, the subject (contains), the stored `search_vector`, or the body.
 *
 * An ordinary word (3 letters or more, not a stop word, not negated) keeps one OR over the row: every arm has
 * an index and Postgres ORs the bitmaps. It rechecks the candidate rows with the whole OR, body to_tsvector
 * included, which is cheap enough while the word is selective.
 *
 * Otherwise that OR is a trap: a word of two letters (no trigram index can serve `%ok%`), a stop word (it
 * matches most bodies, each rechecked with to_tsvector) or a negated word (no index for NOT) turned it into a
 * scan computing to_tsvector on every body of the user: about 3 s on 200 000 messages. Those are written as
 * "the row is among the ids each arm finds", one query per arm: the header arm is at worst a scan of cheap
 * columns, the body arm always an index scan, and a negated word an anti-join.
 */
function termCondition(t: SearchTerm, ids: string[], stopWord: boolean): RawBuilder<unknown> {
  const like = contains(t.value);
  if (!t.negate && !stopWord && t.value.length >= TRIGRAM_MIN) {
    return sql`(m.from_name ILIKE ${like} OR m.from_email ILIKE ${like} OR m.subject ILIKE ${like}
      OR m.search_vector @@ plainto_tsquery('english', ${t.value}) OR ${bodyMatch('m', t.value)})`;
  }
  const hits = sql`SELECT h.id FROM messages h WHERE h.account_id = ANY(${ids}::uuid[])
        AND (h.from_name ILIKE ${like} OR h.from_email ILIKE ${like} OR h.subject ILIKE ${like}
          OR h.search_vector @@ plainto_tsquery('english', ${t.value}))
      UNION ALL
      SELECT b.id FROM messages b WHERE b.account_id = ANY(${ids}::uuid[]) AND ${bodyMatch('b', t.value)}`;
  const found = sql`EXISTS (SELECT 1 FROM (${hits}) hit WHERE hit.id = m.id)`;
  return t.negate ? sql`NOT ${found}` : found;
}

/** For each word, whether the English configuration keeps nothing of it (only stop words). */
async function stopWords(db: Database, words: string[]): Promise<boolean[]> {
  if (words.length === 0) return [];
  const { rows } = await sql<{ stop: boolean }>`
    SELECT numnode(plainto_tsquery('english', w)) = 0 AS stop
    FROM unnest(${words}::text[]) WITH ORDINALITY AS u(w, i) ORDER BY i`.execute(db);
  return rows.map((r) => r.stop);
}

export type SearchOptions = {
  userId: string;
  q: string;
  accountId?: string;
  folder?: string;
  limit: number;
  offset: number;
  /** Postgres cancels the query past this (default SEARCH_TIMEOUT_MS) and SearchTimeoutError is thrown. */
  timeoutMs?: number;
};

/** A search left unbounded would hold a pool connection for as long as it runs. */
export const SEARCH_TIMEOUT_MS = 10_000;

/** The search query ran past its timeout; the route answers 503. Same name as the engine's. */
export class SearchTimeoutError extends Error {
  constructor() {
    super('search took too long');
    this.name = 'SearchTimeoutError';
  }
}

/** Postgres `query_canceled`, which `statement_timeout` raises. */
const QUERY_CANCELED = '57014';

/**
 * `null`: the user has no account in scope. `[]` with no condition: nothing to search for. Throws
 * SearchTimeoutError when Postgres takes longer than `timeoutMs`.
 */
export async function searchMessages(
  db: Database,
  o: SearchOptions,
): Promise<Record<string, unknown>[] | null> {
  const accounts = await enabledAccounts(db, o.userId);
  const { ids } = resolveScope(accounts, o.accountId);
  if (ids.length === 0) return null;
  const { filters, terms } = parseSearchQuery(o.q.trim());

  const conds: RawBuilder<unknown>[] = [];
  for (const f of filters) {
    const c = filterCondition(f);
    if (c) conds.push(c);
  }
  // The first 10 words, then the 1-character ones skipped (not 10 words of 2 characters or more).
  const words = terms.slice(0, 10).filter((w) => w.value.length > 1);
  const stop = await stopWords(
    db,
    words.map((w) => w.value),
  );
  words.forEach((t, i) => {
    conds.push(termCondition(t, ids, stop[i] ?? false));
  });
  if (conds.length === 0) return [];

  const where: RawBuilder<unknown>[] = [
    sql`m.account_id = ANY(${ids}::uuid[])`,
    sql`m.is_deleted = false`,
    ...conds,
  ];
  const { scope, fuzzy } = folderScope(filters, o.folder);
  if (scope === null) {
    where.push(sql`NOT EXISTS (SELECT 1 FROM folders f WHERE f.account_id = m.account_id AND f.path = m.folder
      AND (f.special_use = '\\Trash' OR lower(f.name) LIKE '%trash%' OR lower(f.name) LIKE '%deleted%'))`);
  } else if (fuzzy) {
    where.push(sql`(lower(m.folder) = ${scope} OR lower(m.folder) LIKE ${`%/${escapeLike(scope)}`})`);
  } else {
    where.push(sql`m.folder = ${scope}`);
  }
  const timeout = Math.max(1, Math.trunc(o.timeoutMs ?? SEARCH_TIMEOUT_MS));
  try {
    return await db.transaction().execute(async (trx) => {
      // `true`: local to this transaction, so the pooled connection goes back without the setting.
      await sql`SELECT set_config('statement_timeout', ${String(timeout)}, true)`.execute(trx);
      const { rows } = await sql<Record<string, unknown>>`
        SELECT ${ROW_COLUMNS}, m.thread_id
        FROM messages m JOIN email_accounts a ON a.id = m.account_id
        WHERE ${sql.join(where, sql` AND `)}
        ORDER BY m.date DESC NULLS LAST, m.id
        LIMIT ${o.limit} OFFSET ${o.offset}`.execute(trx);
      return rows;
    });
  } catch (err) {
    if ((err as { code?: unknown }).code === QUERY_CANCELED) throw new SearchTimeoutError();
    throw err;
  }
}

const MACHINE_SENDER = /(^|[._+-])(no-?reply|donotreply|mailer-daemon|notifications?|bounces?[^@]*)@/i;

/** Up to 10 recipients for the composer: the user's contacts, then auto-collected ones, then senders. */
export async function suggestContacts(db: Database, userId: string, q: string) {
  const accounts = await enabledAccounts(db, userId);
  if (accounts.length === 0) return [];
  const ids = accounts.map((a) => a.id);
  const like = contains(q);
  const { rows } = await sql<{ email: string; name: string | null; grp: number }>`
    WITH known AS (
      SELECT lower(co.primary_email) AS email, co.display_name AS name,
             CASE WHEN co.is_auto THEN 1 ELSE 0 END AS grp, co.send_count AS sends, co.last_sent AS seen
      FROM contacts co
      WHERE co.user_id = ${userId} AND co.primary_email IS NOT NULL
        AND (co.primary_email ILIKE ${like} OR co.display_name ILIKE ${like})
    ),
    senders AS (
      SELECT DISTINCT ON (lower(m.from_email)) lower(m.from_email) AS email, nullif(m.from_name, '') AS name,
             2 AS grp, 0 AS sends, m.date AS seen
      FROM messages m
      WHERE m.account_id = ANY(${ids}::uuid[]) AND m.from_email IS NOT NULL
        AND (m.from_email ILIKE ${like} OR m.from_name ILIKE ${like})
        AND coalesce(m.is_bulk, false) = false AND m.is_deleted = false
      ORDER BY lower(m.from_email), m.date DESC NULLS LAST
      LIMIT 200
    ),
    everyone AS (
      SELECT DISTINCT ON (email) email, name, grp, sends, seen
      FROM (SELECT * FROM known UNION ALL SELECT * FROM senders) u
      ORDER BY email, grp, sends DESC, seen DESC NULLS LAST
    )
    SELECT email, name, grp FROM everyone
    ORDER BY grp, sends DESC, seen DESC NULLS LAST, email
    LIMIT 40`.execute(db);
  return rows
    .filter((r) => r.grp < 2 || !MACHINE_SENDER.test(r.email))
    .slice(0, 10)
    .map((r) => ({ email: r.email, name: r.name }));
}

/** 60 searches a minute per user, shared by both search routes. */
export class SearchLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Null when allowed, else the seconds to wait. */
  take(userId: string): number | null {
    const t = this.now();
    const b = this.buckets.get(userId);
    if (!b || t > b.resetAt) {
      if (this.buckets.size > 10_000) {
        for (const [k, v] of this.buckets) if (t > v.resetAt) this.buckets.delete(k);
      }
      this.buckets.set(userId, { count: 1, resetAt: t + 60_000 });
      return null;
    }
    if (b.count >= 60) return Math.ceil((b.resetAt - t) / 1000);
    b.count++;
    return null;
  }
}
