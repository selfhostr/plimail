// Message search in the read model (specs/api/mail-read.md#searchmessages), on the folded text of the
// core migration 0015_search_functions: case and accents ignored ("eleve" finds "Élève"), any script
// (a Chinese or Japanese word is found inside a sentence with no spaces), addresses and domains found
// as typed. Every word is a substring match, backed by the trigram index idx_messages_search_trgm; an
// English word also matches through its stem ("invoices" finds "invoice"), as the old full-text search did.
//
// Only what Postgres holds is searched: a body never fetched is not in `body_text`, and only its first
// 50 000 characters are searched, so a word that only appears there is not found. `serverSearchCriteria`
// (server.ts) asks the IMAP server for those.

import { type Database, type NextStep, stoppable } from '@plimail/core';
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
  // One or two letters have no trigram: asked of the index they return every mail, each then read in the index's order.
  // `|| ''` is not the expression of the index, so the planner walks by date or by another condition instead.
  const text = [...folded].length <= 2 ? sql`(${SEARCH_TEXT} || '')` : SEARCH_TEXT;
  const own = sql`${text} LIKE ${contains(folded)}`;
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
  /** Everything else: account, folder, sender, recipients, flags, dates, words left out. */
  rest: RawBuilder<unknown>;
  /** The part of `rest` an index gives in the order of the search: reading the newest mails of it is always short. */
  near: RawBuilder<unknown>;
  /** `rest` asks for more than `near` (starred, a folder, dates...), and only for what a mail's row says at once. */
  cheap: boolean;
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
  // The recipients are folded for each mail asked about, a word left out is looked for in its whole text.
  const costly =
    filters.some((f) => f.key === 'to') || parsed.terms.some((t) => t.negate) || (o.extra ?? []).length > 0;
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
    (t.negate ? conds : words).push(c);
    if (!t.negate && /[a-z0-9]{3}/.test(folded[at] ?? '')) indexed.push(c);
  });
  conds.push(...(o.extra ?? []));
  if (conds.length + words.length === 0 && !o.skipTerms)
    return { kind: 'empty', parsed } satisfies SearchPlan;

  // `is_deleted = false` (not coalesce) so the partial index idx_messages_search_order applies.
  const near: RawBuilder<unknown>[] = [
    sql`m.account_id = ANY(${accountIds}::uuid[])`,
    sql`m.is_deleted = false`,
  ];
  const where: RawBuilder<unknown>[] = [...near, ...conds];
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
    // idx_messages_list is by account, folder and date
    if (accountIds.length === 1) near.push(sql`m.folder = ${scope}`);
  }
  const all = (list: RawBuilder<unknown>[]) => sql.join(list, sql` AND `);
  return {
    kind: 'ready',
    parsed,
    accountIds,
    where: all([...where, ...words]),
    ...(words.length > 0
      ? {
          words: {
            text: all(words),
            indexed: indexed.length > 0 ? all(indexed) : null,
            rest: all(where),
            near: all(near),
            cheap: where.length > near.length + (scope === null ? 1 : 0) && !costly,
          },
        }
      : {}),
  } satisfies SearchPlan;
}

/** Newest mails read one by one before anything else: 10 to 20 ms, whatever the search. */
const LOOK = 500;
/** The most read that way. */
const WALK_MAX = 50_000;
/** Mails read to see how common the words are, whatever else is asked; and how common they have to be. */
const SAMPLE = 100;
const COMMON = 0.1;
/** Up to this many mails with the words in all, they are the short way. */
const FEW = 1_000;

/**
 * The ids of one page of a search with words, newest first; null when the planner's own way is to be taken, which it is
 * unless something shorter is found at the cost of LOOK.
 *
 * PostgreSQL has no statistics on a text this long, takes every word for a rare one, and reads ALL the mails that have
 * it before it sorts them. That is right for a rare word, and seconds for one that is in many mails, whose 50 newest are
 * among the last few hundred. So the newest LOOK mails are read first. They may fill the page. If not, the share of them
 * that matched says how far back the page would end, and how many mails the planner's way would read (that share of the
 * scope): the walk goes on only where it is clearly the shorter. A word of the last weeks (a new project) looks common
 * there and is not: the index is asked before, and few mails with the word are answered from those.
 *
 * Both read a mail for the same price (unpack and fold its text), so numbers of mails are compared. Nothing but `near` is
 * asked of the mails before the limit: a condition few of them meet (a recipient, a sender) would make the first look
 * read the whole mailbox to find LOOK of them.
 */
export async function findPage(
  trx: Database,
  next: NextStep,
  words: SearchWords,
  limit: number,
  offset: number,
  look = LOOK,
  few = FEW,
): Promise<string[] | null> {
  const need = offset + limit;
  // Compiling these queries takes longer (250 ms) than running them.
  const { rows: was } = await sql<{ jit: string }>`
    SELECT current_setting('jit') AS jit, set_config('jit', 'off', true)`.execute(trx);
  const planner = async () => {
    await sql`SELECT set_config('jit', ${was[0]?.jit ?? 'on'}, true)`.execute(trx);
    return null;
  };
  // The inner LIMIT keeps the conditions out of the walk, the outer one ends it with the page.
  const newest = async (window: number) => {
    await next();
    const { rows } = await sql<{ id: string }>`
      SELECT m.id FROM (
        SELECT * FROM messages m WHERE ${words.near} ORDER BY ${SEARCH_ORDER} LIMIT ${window}
      ) m WHERE ${words.rest} AND ${words.text} ORDER BY ${SEARCH_ORDER} LIMIT ${need}`.execute(trx);
    return rows.map((r) => r.id);
  };
  const page = (ids: string[]) => ids.slice(offset);

  /**
   * A common word among few mails (the starred, a small folder): the planner starts from the word, reads every mail that
   * has it, and throws nearly all of them away. This starts from the few: it goes through the scope by date asking only
   * what the row says at once (about a microsecond a mail), and reads the text of those that are left.
   */
  const smallSide = async (): Promise<string[] | null> => {
    if (!words.cheap) return null;
    await next();
    const { rows: sample } = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM (
        SELECT * FROM messages m WHERE ${words.near} ORDER BY ${SEARCH_ORDER} LIMIT ${SAMPLE}
      ) m WHERE ${words.text}`.execute(trx);
    const common = (sample[0]?.n ?? 0) / SAMPLE;
    if (common < COMMON) return null;
    const side = Math.ceil((need / common) * 2);
    if (side > WALK_MAX) return null;
    await next();
    // MATERIALIZED: the few are chosen, and counted, before any text is read.
    const { rows } = await sql<{ n: number; ids: string[] }>`
      WITH side AS MATERIALIZED (
        SELECT * FROM messages m WHERE ${words.rest} ORDER BY ${SEARCH_ORDER} LIMIT ${side}
      )
      SELECT (SELECT count(*)::int FROM side) AS n,
        ARRAY(SELECT m.id FROM side m WHERE ${words.text} ORDER BY ${SEARCH_ORDER} LIMIT ${need}) AS ids`.execute(
      trx,
    );
    const ids = rows[0]?.ids ?? [];
    // The page is full, or all there is has been read.
    return ids.length === need || (rows[0]?.n ?? side) < side ? page(ids) : null;
  };

  const first = await newest(look);
  if (first.length === need) return page(first);
  await next();
  const { rows: scope } = await sql<{ n: number }>`
    SELECT count(*)::int AS n FROM (SELECT 1 FROM messages m WHERE ${words.near} LIMIT ${look}) x`.execute(
    trx,
  );
  // Fewer mails than that: all of them were read.
  if ((scope[0]?.n ?? look) < look) return page(first);

  const share = first.length / look;
  const back = need / share;
  // How many mails the scope has, as the planner reckons (it does have statistics on that): counting them takes longer.
  const { rows: plan } = await sql<{ 'QUERY PLAN': [{ Plan: { 'Plan Rows': number } }] }>`
    EXPLAIN (FORMAT JSON) SELECT 1 FROM messages m WHERE ${words.near}`.execute(trx);
  const planned = share * (plan[0]?.['QUERY PLAN'][0].Plan['Plan Rows'] ?? 0);
  // Twice as far as the share says, for mails that do not come evenly; and that still has to be the shorter.
  const window = Math.ceil(back * 2);
  if (first.length < 3 || window > planned || window > WALK_MAX) return (await smallSide()) ?? planner();
  if (words.indexed) {
    await next();
    const only = (on: 'on' | 'off') =>
      sql`SELECT set_config('enable_seqscan', ${on}, true), set_config('enable_indexscan', ${on}, true)`;
    await only('off').execute(trx);
    const { rows: hits } = await sql<{ id: string }>`
      SELECT m.id FROM messages m WHERE ${words.indexed} LIMIT ${few + 1}`.execute(trx);
    await only('on').execute(trx);
    if (hits.length <= few) {
      await next();
      const { rows } = await sql<{ id: string }>`
        SELECT m.id FROM messages m
        WHERE m.id = ANY(${hits.map((h) => h.id)}::uuid[]) AND ${words.rest} AND ${words.text}
        ORDER BY ${SEARCH_ORDER} LIMIT ${need}`.execute(trx);
      return page(rows.map((r) => r.id));
    }
  }
  const ids = await newest(window);
  return ids.length === need ? page(ids) : planner();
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
    return await stoppable(db, { timeoutMs: timeout }, async (trx, next) => {
      const page = plan.words && (await findPage(trx, next, plan.words, o.limit, o.offset));
      if (page) return page;
      await next();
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
