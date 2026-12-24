// Message search in the read model (specs/api/mail-read.md#searchmessages), on the folded text of the
// core migration 0015_search_functions: case and accents ignored ("eleve" finds "Élève"), any script
// (a Chinese or Japanese word is found inside a sentence with no spaces), addresses and domains found
// as typed. Every word is a substring match, backed by the trigram index idx_messages_search_trgm; an
// English word also matches through its stem ("invoices" finds "invoice"), as the old full-text search did.
//
// Only what Postgres holds is searched: a body never fetched is not in `body_text`, and only its first
// 50 000 characters are searched, so a word that only appears there is not found. `serverSearchCriteria`
// (server.ts) asks the IMAP server for those.

import type { Database } from '@plimail/core';
import { type RawBuilder, sql } from 'kysely';
import { folderScope, type ParsedSearch, parseSearchQuery, type SearchFilter, searchDate } from './query.ts';

export type MessageSearchOptions = {
  userId: string;
  q: string;
  /** One of the user's enabled accounts; anything else searches the unified scope. */
  accountId?: string;
  /** Exact folder path, used when the query has no `in:`. */
  folder?: string;
  limit: number;
  offset: number;
  /** Further conditions on `messages m`, ANDed with the query's own (the API's `label:`); they count as a query. */
  extra?: RawBuilder<unknown>[];
  /** The query is cancelled past this (default SEARCH_TIMEOUT_MS) and SearchTimeoutError thrown. */
  timeoutMs?: number;
  /**
   * Plan the scope, the operators and the negated words only: the words to find are left out, a caller that
   * ranks by meaning looks for them itself (the plan is `ready` even when nothing else restricts it).
   */
  skipTerms?: boolean;
  /** Leaves the spam folders out when no folder is asked for (`in:spam` still finds what they hold). */
  withoutSpam?: boolean;
};

/** The names of a spam folder on a server that does not say which one it is. */
const SPAM_NAMES = [
  'spam',
  'junk',
  'junk mail',
  'junk email',
  'junk e-mail',
  'bulk mail',
  'spamverdacht',
  'junk-e-mail',
  'courrier indésirable',
  'indésirables',
  'pourriel',
  'pourriels',
  'indesiderata',
  'posta indesiderata',
  'correo no deseado',
  'ongewenste e-mail',
];

/** A search left unbounded would hold a connection for as long as it runs. */
export const SEARCH_TIMEOUT_MS = 10_000;

export class SearchTimeoutError extends Error {
  constructor() {
    super('search took too long');
    this.name = 'SearchTimeoutError';
  }
}

/** Exactly the expression of idx_messages_search_trgm, so the planner can use it. */
const SEARCH_TEXT = sql`public.plimail_search_text(m.subject, m.from_name, m.from_email, m.snippet, m.body_text)`;
const RECIPIENTS = sql`public.plimail_search_recipients(m.to_addresses, m.cc_addresses)`;
/**
 * Exactly the expressions of idx_messages_search_subject and idx_messages_search_from. The sender is one
 * text, name and address on two lines: a value never holds a line break (cleanSearchValue), so it matches
 * that text when it matches either. Filtering `subject:` or `from:` through the whole search text instead
 * read every message whose body has the word (600 ms for `subject:report` on 250 000 messages).
 */
const SUBJECT = sql`public.plimail_fold(m.subject)`;
const SENDER = sql`public.plimail_fold(coalesce(m.from_name, '') || E'\\n' || coalesce(m.from_email, ''))`;
/** Matches idx_messages_search_order; `id` makes the order total, so pages never overlap nor skip. */
export const SEARCH_ORDER = sql`m.date DESC NULLS LAST, m.id`;

/** `%`, `_` and `\` are literal characters in a search, not LIKE wildcards. */
export const escapeSearchLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const contains = (folded: string) => `%${escapeSearchLike(folded)}%`;

/** A negated condition also matches rows where the column is null. */
const maybeNot = (cond: RawBuilder<unknown>, negate: boolean) =>
  negate ? sql`NOT coalesce((${cond}), false)` : cond;

type Folded = { folded: string[]; stems: (string | null)[] };

/**
 * Folds the values the way the index does (same function, so the same unaccent rules), and stems
 * English words. One round trip for the whole query.
 */
async function foldValues(db: Database, values: string[]): Promise<Folded> {
  if (values.length === 0) return { folded: [], stems: [] };
  const { rows } = await sql<{ folded: string; stem: string | null }>`
    SELECT public.plimail_fold(v) AS folded,
      CASE WHEN public.plimail_fold(v) ~ '^[a-z]{4,}$'
        THEN (ts_lexize('english_stem', public.plimail_fold(v)))[1] END AS stem
    FROM unnest(${values}::text[]) WITH ORDINALITY AS t(v, n) ORDER BY n`.execute(db);
  return { folded: rows.map((r) => r.folded), stems: rows.map((r) => r.stem) };
}

function filterCondition(f: SearchFilter, folded: string): RawBuilder<unknown> | null {
  const like = contains(folded);
  switch (f.key) {
    case 'from':
      return maybeNot(sql`${SENDER} LIKE ${like}`, f.negate);
    case 'subject':
      return maybeNot(sql`${SUBJECT} LIKE ${like}`, f.negate);
    case 'to':
      return maybeNot(sql`${RECIPIENTS} LIKE ${like}`, f.negate);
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
      const at = searchDate(f.value);
      if (!at) return null;
      return maybeNot(f.key === 'after' ? sql`m.date >= ${at}` : sql`m.date < ${at}`, f.negate);
    }
    default:
      return null;
  }
}

function termCondition(folded: string, stem: string | null, negate: boolean): RawBuilder<unknown> {
  const own = sql`${SEARCH_TEXT} LIKE ${contains(folded)}`;
  const cond =
    stem && stem !== folded && [...stem].length >= 3
      ? sql`(${own} OR ${SEARCH_TEXT} LIKE ${contains(stem)})`
      : own;
  return negate ? sql`NOT (${cond})` : cond;
}

export type SearchPlan =
  /** The user has no account in that scope. */
  | { kind: 'no_account' }
  /** Nothing to search for (an empty query, or only `in:`): no row, rather than a whole folder. */
  | { kind: 'empty'; parsed: ParsedSearch }
  /** `where` reads `messages m`; order by SEARCH_ORDER. */
  | {
      kind: 'ready';
      parsed: ParsedSearch;
      accountIds: string[];
      where: RawBuilder<unknown>;
      /** The same conditions in two parts, when there are words to find (see findPage). */
      words?: SearchWords;
    };

export type SearchWords = {
  /** The words to find: each one unpacks and folds a whole mail to be checked (about 25 us). */
  text: RawBuilder<unknown>;
  /** The words of `text` the trigram index can look up; null when there is none ("fa", a CJK word). */
  indexed: RawBuilder<unknown> | null;
  /** Everything else: account, folder, flags, dates, words left out. */
  rest: RawBuilder<unknown>;
};

/** The accounts searched: the given one if it is the user's and enabled, else the unified scope. */
async function scopeAccounts(db: Database, userId: string, accountId: string | undefined): Promise<string[]> {
  const accounts = await db
    .selectFrom('email_accounts')
    .select(['id', 'include_in_unified_inbox'])
    .where('user_id', '=', userId)
    .where('enabled', '=', true)
    .execute();
  if (accountId && accounts.some((a) => a.id === accountId)) return [accountId];
  return accounts.filter((a) => a.include_in_unified_inbox !== false).map((a) => a.id);
}

/** Builds the WHERE clause of a search, for a caller that selects its own columns. */
export async function planSearch(db: Database, o: Omit<MessageSearchOptions, 'limit' | 'offset'>) {
  const accountIds = await scopeAccounts(db, o.userId, o.accountId);
  if (accountIds.length === 0) return { kind: 'no_account' } satisfies SearchPlan;
  const parsed = parseSearchQuery(o.q.trim());
  const filters = parsed.filters.filter((f) => f.key !== 'in');
  const { folded, stems } = await foldValues(db, [
    ...filters.map((f) => f.value),
    ...parsed.terms.map((t) => t.value),
  ]);

  const conds: RawBuilder<unknown>[] = [];
  const words: RawBuilder<unknown>[] = [];
  const indexed: RawBuilder<unknown>[] = [];
  filters.forEach((f, i) => {
    const c = filterCondition(f, folded[i] ?? '');
    if (c) conds.push(c);
  });
  parsed.terms.forEach((t, i) => {
    const at = filters.length + i;
    if (o.skipTerms && !t.negate) return;
    const c = termCondition(folded[at] ?? '', stems[at] ?? null, t.negate);
    if (t.negate) {
      conds.push(c);
      return;
    }
    words.push(c);
    if (/[a-z0-9]{3}/.test(folded[at] ?? '')) indexed.push(c);
  });
  conds.push(...(o.extra ?? []));
  if (conds.length + words.length === 0 && !o.skipTerms)
    return { kind: 'empty', parsed } satisfies SearchPlan;

  // `is_deleted = false` (not coalesce) so the partial index idx_messages_search_order applies.
  const where: RawBuilder<unknown>[] = [
    sql`m.account_id = ANY(${accountIds}::uuid[])`,
    sql`m.is_deleted = false`,
    ...conds,
  ];
  const { scope, fuzzy } = folderScope(parsed.filters, o.folder);
  if (scope === null) {
    // Deleted mail sits in Trash: a search of every folder leaves it out, `in:trash` still finds it.
    where.push(sql`NOT EXISTS (SELECT 1 FROM folders f WHERE f.account_id = m.account_id AND f.path = m.folder
      AND (f.special_use = '\\Trash' OR lower(f.name) LIKE '%trash%' OR lower(f.name) LIKE '%deleted%'))`);
    if (o.withoutSpam) {
      // What the provider set aside as spam is left out, unless the folder is asked for.
      where.push(sql`NOT EXISTS (SELECT 1 FROM folders f JOIN email_accounts fa ON fa.id = f.account_id
        WHERE f.account_id = m.account_id AND f.path = m.folder
        AND (lower(f.special_use) IN ('\\junk', '\\spam') OR f.path = fa.folder_mappings->>'spam'
          OR lower(f.name) = ANY(${SPAM_NAMES}::text[])))`);
    }
  } else if (fuzzy) {
    where.push(sql`(lower(m.folder) = ${scope} OR lower(m.folder) LIKE ${`%/${escapeSearchLike(scope)}`})`);
  } else {
    where.push(sql`m.folder = ${scope}`);
  }
  const all = (list: RawBuilder<unknown>[]) => sql.join(list, sql` AND `);
  return {
    kind: 'ready',
    parsed,
    accountIds,
    where: all([...where, ...words]),
    ...(words.length > 0
      ? { words: { text: all(words), indexed: indexed.length > 0 ? all(indexed) : null, rest: all(where) } }
      : {}),
  } satisfies SearchPlan;
}

/** Up to this many mails with the words, every one of them is checked: under 100 ms. */
const RARE_MAX = 2_000;
/** Newest mails of the scope read one by one, before anything else: about 15 ms when it was for nothing. */
const FIRST_LOOK = 500;
/** The same for words more common than RARE_MAX: at least, for each hit, at most. */
const NEWEST = { min: 8_000, perHit: 100, max: 50_000 };

/**
 * The ids of one page of a search with words, newest first; null when the planner's own way is to be taken.
 *
 * PostgreSQL has no statistics on a text this long, takes every word for a rare one, and reads ALL the mails that have
 * it before it sorts them: seconds for a word that is in most mails, whose 50 newest are among the last few hundred.
 * So: the newest few hundred mails first, enough for a word people use often. Then a rare word (at most RARE_MAX mails have it, the index says so at once) is answered from those mails; a common one
 * by walking further back until the page is full. Every way answers exactly what `where` would.
 */
export async function findPage(
  trx: Database,
  words: SearchWords,
  limit: number,
  offset: number,
  rareMax = RARE_MAX,
  newest = NEWEST,
): Promise<string[] | null> {
  const need = offset + limit;
  // Compiling these queries takes longer (250 ms) than running them.
  await sql`SELECT set_config('jit', 'off', true)`.execute(trx);
  // The inner LIMIT keeps the words out of the walk, the outer one ends it with the page.
  const walk = async (window: number) => {
    const { rows } = await sql<{ id: string }>`
      SELECT m.id FROM (
        SELECT * FROM messages m WHERE ${words.rest} ORDER BY ${SEARCH_ORDER} LIMIT ${window}
      ) m WHERE ${words.text} ORDER BY ${SEARCH_ORDER} LIMIT ${need}`.execute(trx);
    return rows.map((r) => r.id);
  };
  const look = Math.min(FIRST_LOOK, newest.min);
  if (need <= look) {
    const ids = await walk(look);
    if (ids.length === need) return ids.slice(offset);
  }
  if (words.indexed) {
    const only = (on: 'on' | 'off') =>
      sql`SELECT set_config('enable_seqscan', ${on}, true), set_config('enable_indexscan', ${on}, true)`;
    await only('off').execute(trx);
    const { rows: hits } = await sql<{ id: string }>`
      SELECT m.id FROM messages m WHERE ${words.indexed} LIMIT ${rareMax + 1}`.execute(trx);
    await only('on').execute(trx);
    if (hits.length <= rareMax) {
      const { rows } = await sql<{ id: string }>`
        SELECT m.id FROM messages m
        WHERE m.id = ANY(${hits.map((h) => h.id)}::uuid[]) AND ${words.rest} AND ${words.text}
        ORDER BY ${SEARCH_ORDER} LIMIT ${limit} OFFSET ${offset}`.execute(trx);
      return rows.map((r) => r.id);
    }
  }
  const window = Math.min(newest.max, Math.max(newest.min, need * newest.perHit));
  const ids = await walk(window);
  if (ids.length < need) {
    const { rows: scope } = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM (SELECT 1 FROM messages m WHERE ${words.rest} LIMIT ${window}) x`.execute(
      trx,
    );
    // Older mails of the scope were not read.
    if ((scope[0]?.n ?? window) >= window) return null;
  }
  return ids.slice(offset);
}

/**
 * The ids of the matching messages, newest first, one page. `null` when the user has no account in
 * scope. Throws SearchTimeoutError when Postgres takes longer than `timeoutMs`.
 */
export async function searchMessageIds(db: Database, o: MessageSearchOptions): Promise<string[] | null> {
  const plan = await planSearch(db, o);
  if (plan.kind === 'no_account') return null;
  if (plan.kind === 'empty') return [];
  const timeout = Math.max(1, Math.trunc(o.timeoutMs ?? SEARCH_TIMEOUT_MS));
  try {
    return await db.transaction().execute(async (trx) => {
      await sql`SELECT set_config('statement_timeout', ${String(timeout)}, true)`.execute(trx);
      const page = plan.words && (await findPage(trx, plan.words, o.limit, o.offset));
      if (page) return page;
      const { rows } = await sql<{ id: string }>`
        SELECT m.id FROM messages m WHERE ${plan.where}
        ORDER BY ${SEARCH_ORDER} LIMIT ${o.limit} OFFSET ${o.offset}`.execute(trx);
      return rows.map((r) => r.id);
    });
  } catch (err) {
    if ((err as { code?: string }).code === '57014') throw new SearchTimeoutError();
    throw err;
  }
}
