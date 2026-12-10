// Message search and recipient autocomplete (specs/api/mail-read.md#searchmessages, #searchcontacts).
import type { Database } from '@plimail/core';
import {
  escapeSearchLike,
  planSearch,
  SEARCH_ORDER,
  SEARCH_TIMEOUT_MS,
  SearchTimeoutError,
} from '@plimail/imap';
import { sql } from 'kysely';
import { hasKeyword } from '../labels/sql.ts';
import { foldName, listLabels } from '../labels/store.ts';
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
  /** Default SEARCH_TIMEOUT_MS of @plimail/imap. */
  timeoutMs?: number;
};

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

/**
 * One page of search results, newest first, as message rows. The query language, the scope (the user's
 * enabled accounts only) and the WHERE clause are the engine's (`planSearch` of @plimail/imap).
 * `null`: the user has no account in scope. `[]` with no condition: nothing to search for.
 * Throws SearchTimeoutError when Postgres takes longer than the timeout.
 */
export async function searchMessages(
  db: Database,
  o: SearchOptions,
): Promise<Record<string, unknown>[] | null> {
  const { q, labels } = takeLabelFilters(o.q);
  const mine = labels.length > 0 ? await listLabels(db, o.userId) : [];
  const plan = await planSearch(db, {
    userId: o.userId,
    q,
    accountId: o.accountId,
    folder: o.folder,
    extra: labels.map((l) => {
      // A name the user has no label for matches nothing (and its negation everything).
      const on = hasKeyword(mine.find((x) => foldName(x.name) === foldName(l.name))?.keyword ?? null);
      return l.negate ? sql`NOT ${on}` : on;
    }),
  });
  if (plan.kind === 'no_account') return null;
  if (plan.kind === 'empty') return [];
  const timeout = Math.max(1, Math.trunc(o.timeoutMs ?? SEARCH_TIMEOUT_MS));
  try {
    return await db.transaction().execute(async (trx) => {
      await sql`SELECT set_config('statement_timeout', ${String(timeout)}, true)`.execute(trx);
      const { rows } = await sql<Record<string, unknown>>`
        SELECT ${ROW_COLUMNS}, m.thread_id
        FROM messages m JOIN email_accounts a ON a.id = m.account_id
        WHERE ${plan.where}
        ORDER BY ${SEARCH_ORDER}
        LIMIT ${o.limit} OFFSET ${o.offset}`.execute(trx);
      return rows;
    });
  } catch (err) {
    if ((err as { code?: string }).code === '57014') throw new SearchTimeoutError();
    throw err;
  }
}

const MACHINE_SENDER = /(^|[._+-])(no-?reply|donotreply|mailer-daemon|notifications?|bounces?[^@]*)@/i;

/** Up to 10 recipients for the composer: the user's contacts, then auto-collected ones, then senders. */
export async function suggestContacts(db: Database, userId: string, q: string) {
  const accounts = await enabledAccounts(db, userId);
  if (accounts.length === 0) return [];
  const ids = accounts.map((a) => a.id);
  const like = `%${escapeSearchLike(q)}%`;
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
