// Message search and recipient autocomplete (specs/api/mail-read.md#searchmessages, #searchcontacts).
import { type Database, stoppable, throwIfStopped } from '@plimail/core';
import {
  escapeSearchLike,
  findPage,
  parseSearchQuery,
  planSearch,
  SEARCH_ORDER,
  SEARCH_TIMEOUT_MS,
  SearchTimeoutError,
  type SearchWords,
} from '@plimail/imap';
import { type RawBuilder, sql } from 'kysely';
import { hasKeyword } from '../labels/sql.ts';
import { foldName, listLabels } from '../labels/store.ts';
import type { SemanticService } from '../semantic/service.ts';
import { fuseRanks } from '../semantic/vector.ts';
import { ROW_COLUMNS } from './lists.ts';
import { enabledAccounts } from './store.ts';

// The engine's, re-exported: the route answers 503 on this error, tests lower the timeout.
export { SEARCH_TIMEOUT_MS, SearchTimeoutError };

export type SearchOptions = {
  userId: string;
  q: string;
  accountId?: string;
  folder?: string;
  limit: number;
  offset: number;
  /** Only messages with an attachment whose name holds each of these words. */
  attachment?: string;
  /** Default SEARCH_TIMEOUT_MS of @plimail/imap. */
  timeoutMs?: number;
  /** Leaves the spam folders out unless the query names one: for a search the user does not run themselves. */
  withoutSpam?: boolean;
  /** Aborted when nobody waits for the answer any more: QueryStoppedError, the query cancelled in PostgreSQL. */
  signal?: AbortSignal;
  /** Search by meaning (specs/search-semantic.md): its hits join the full-text ones. Absent: full-text only. */
  semantic?: SemanticService;
};

/** Hits each leg of the hybrid search contributes at most, the page included. */
const LEG_MAX = 300;

const LABEL_FILTER = /(-?)\blabel:(?:"([^"]*)"|(\S+))/gi;

/**
 * `label:name` (or `label:"two words"`, `-label:name`) filters on one of the user's labels by name. The
 * engine's query language does not know it, so it is taken out of the query here and handed to the plan as
 * a condition of its own.
 */
export function takeLabelFilters(raw: string): {
  q: string;
  labels: Array<{ name: string; negate: boolean }>;
} {
  const labels: Array<{ name: string; negate: boolean }> = [];
  const q = raw.replace(LABEL_FILTER, (_all, neg: string, quoted?: string, bare?: string) => {
    const name = (quoted ?? bare ?? '').replace(/\s+/g, ' ').trim();
    if (name) labels.push({ name, negate: neg === '-' });
    return ' ';
  });
  return { q, labels };
}

/** The user's own labels as conditions of the plan (`label:`), the words of the query left. */
async function planOf(db: Database, o: SearchOptions, skipTerms: boolean) {
  const { q, labels } = takeLabelFilters(o.q);
  const mine = labels.length > 0 ? await listLabels(db, o.userId) : [];
  const names = (o.attachment ?? '').split(/\s+/).filter(Boolean).slice(0, 6);
  const plan = await planSearch(db, {
    userId: o.userId,
    q,
    accountId: o.accountId,
    folder: o.folder,
    skipTerms,
    withoutSpam: o.withoutSpam,
    extra: [
      ...labels.map((l) => {
        // A name the user has no label for matches nothing (and its negation everything).
        const on = hasKeyword(mine.find((x) => foldName(x.name) === foldName(l.name))?.keyword ?? null);
        return l.negate ? sql`NOT ${on}` : on;
      }),
      ...(names.length
        ? [
            sql`m.has_attachments = true AND EXISTS (SELECT 1 FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(m.attachments) = 'array' THEN m.attachments ELSE '[]'::jsonb END) x
              WHERE ${sql.join(
                names.map(
                  (n) =>
                    sql`public.plimail_fold(x->>'filename') LIKE '%' || public.plimail_fold(${escapeSearchLike(n)}::text) || '%'`,
                ),
                sql` AND `,
              )})`,
          ]
        : []),
    ],
  });
  return { plan, q };
}

/**
 * One page of search results, newest first, as message rows. The query language, the scope (the user's
 * enabled accounts only) and the WHERE clause are the engine's (`planSearch` of @plimail/imap).
 * `null`: the user has no account in scope. `[]` with no condition: nothing to search for.
 * Throws SearchTimeoutError when Postgres takes longer than the timeout.
 * With `semantic` (and its model available) the page comes from the full-text and the by-meaning hits fused
 * by rank (specs/search-semantic.md#hybrid-ranking); otherwise it is the full-text search alone.
 */
export async function searchMessages(
  db: Database,
  o: SearchOptions,
): Promise<Record<string, unknown>[] | null> {
  const { plan, q } = await planOf(db, o, false);
  if (plan.kind === 'no_account') return null;
  const until = performance.now() + (o.timeoutMs ?? SEARCH_TIMEOUT_MS);
  // One time for the whole search, whatever its parts.
  const left = () => {
    throwIfStopped(o.signal);
    const ms = Math.trunc(until - performance.now());
    if (ms < 1) throw new SearchTimeoutError();
    return ms;
  };
  const text = o.semantic?.enabled
    ? parseSearchQuery(q.trim())
        .terms.filter((t) => !t.negate)
        .map((t) => t.value)
        .join(' ')
    : '';
  if (!text) return plan.kind === 'empty' ? [] : await page(db, plan, o.limit, o.offset, left(), o.signal);

  // Both legs read up to the end of the requested page; the fused list is cut at the page.
  const need = Math.min(o.offset + o.limit, LEG_MAX);
  const lexical = plan.kind === 'empty' ? [] : await page(db, plan, need, 0, left(), o.signal);
  throwIfStopped(o.signal);
  const scope = (await planOf(db, o, true)).plan;
  let meaning: string[] | null = null;
  if (scope.kind === 'ready') {
    try {
      meaning = await o.semantic!.rank({
        where: scope.where,
        text,
        limit: need,
        timeoutMs: left(),
        signal: o.signal,
      });
    } catch (err) {
      const late = err instanceof SearchTimeoutError || (err as { code?: string }).code === '57014';
      if (!late) throw err;
      // What the words found is there: better than nothing.
      if (lexical.length === 0) throw new SearchTimeoutError();
    }
  }
  if (meaning === null) return lexical.slice(o.offset, o.offset + o.limit);
  const rows = new Map(lexical.map((r) => [String(r.id), r]));
  const fused = fuseRanks([lexical.map((r) => String(r.id)), meaning]).slice(o.offset, o.offset + o.limit);
  const missing = fused.filter((id) => !rows.has(id));
  if (missing.length > 0) {
    const more = await byIds(db, missing, left(), o.signal);
    for (const r of more) rows.set(String(r.id), r);
  }
  return fused.map((id) => rows.get(id)).filter((r): r is Record<string, unknown> => r !== undefined);
}

async function page(
  db: Database,
  plan: { where: RawBuilder<unknown>; words?: SearchWords },
  limit: number,
  offset: number,
  timeout: number,
  signal: AbortSignal | undefined,
): Promise<Record<string, unknown>[]> {
  try {
    return await stoppable(db, { signal, timeoutMs: timeout }, async (trx, next) => {
      const ids = plan.words ? await findPage(trx, next, plan.words, limit, offset) : null;
      await next();
      const where = ids ? sql`m.id = ANY(${ids}::uuid[])` : plan.where;
      const { rows } = await sql<Record<string, unknown>>`
        SELECT ${ROW_COLUMNS}, m.thread_id
        FROM messages m JOIN email_accounts a ON a.id = m.account_id
        WHERE ${where}
        ORDER BY ${SEARCH_ORDER}
        LIMIT ${limit} OFFSET ${ids ? 0 : offset}`.execute(trx);
      return rows;
    });
  } catch (err) {
    if ((err as { code?: string }).code === '57014') throw new SearchTimeoutError();
    throw err;
  }
}

/** The rows of messages the by-meaning leg found beyond the full-text ones (already in the user's scope). */
async function byIds(db: Database, ids: string[], timeout: number, signal: AbortSignal | undefined) {
  return page(db, { where: sql`m.id = ANY(${ids}::uuid[])` }, ids.length, 0, timeout, signal);
}

/** Suggestions come while the user types: later than this they are of no use, and the contacts alone will do. */
const SUGGEST_TIMEOUT_MS = 3_000;

const MACHINE_SENDER = /(^|[._+-])(no-?reply|donotreply|mailer-daemon|notifications?|bounces?[^@]*)@/i;

/** Up to 10 recipients for the composer: the user's contacts, then auto-collected ones, then senders. */
export async function suggestContacts(db: Database, userId: string, q: string, signal?: AbortSignal) {
  const accounts = await enabledAccounts(db, userId);
  if (accounts.length === 0) return [];
  const ids = accounts.map((a) => a.id);
  const like = `%${escapeSearchLike(q)}%`;
  const suggest = (withSenders: boolean) => sql<{ email: string; name: string | null; grp: number }>`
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
      WHERE ${withSenders} AND m.account_id = ANY(${ids}::uuid[]) AND m.from_email IS NOT NULL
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
    LIMIT 40`;
  const within = (withSenders: boolean) =>
    stoppable(db, { signal, timeoutMs: SUGGEST_TIMEOUT_MS }, (trx) => suggest(withSenders).execute(trx));
  const { rows } = await within(true).catch((err) => {
    if ((err as { code?: string }).code !== '57014') throw err;
    return within(false);
  });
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

/**
 * The searches under way that a newer one may replace: a window that searches again no longer waits for its previous
 * search. A window names itself (`window` of the request, a random id of the tab and of the place it searches from);
 * another tab, another place of the same page or a phone has another name, or none, and is left alone.
 */
export class WindowSearches {
  private readonly running = new Map<string, AbortController>();

  /**
   * Stops the search this window was running. `signal` aborts when this one is replaced or its request is gone. One whose
   * request is gone already (it waited behind the newer one) takes nobody's place.
   */
  begin(userId: string, window: string | undefined, gone: AbortSignal): { signal: AbortSignal; end(): void } {
    const mine = new AbortController();
    const leave = () => mine.abort();
    if (gone.aborted) leave();
    else gone.addEventListener('abort', leave, { once: true });
    const key = window ? `${userId} ${window}` : null;
    if (key && !gone.aborted) {
      this.running.get(key)?.abort();
      this.running.set(key, mine);
    }
    return {
      signal: mine.signal,
      end: () => {
        gone.removeEventListener('abort', leave);
        if (key && this.running.get(key) === mine) this.running.delete(key);
      },
    };
  }

  get size(): number {
    return this.running.size;
  }
}
