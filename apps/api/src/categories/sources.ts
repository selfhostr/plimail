// Category sources (specs/api/categories.md): the user's lists of social senders in
// `category_list_sources`, the checks of a new one, and the fetch of a URL list. The engine reads the
// enabled rows when it classifies (packages/imap/src/categories); every write here is followed by
// `MailEngine.invalidateCategories(userId)` in the routes.
import type { Database } from '@plimail/core';
import { BUILTIN_SOCIAL_SETS } from '@plimail/imap';
import { sql } from 'kysely';
import { resolveHostSystem } from '../accounts/deps.ts';
import type { HostResolver } from '../accounts/hosts.ts';
import { validateHost } from '../accounts/hosts.ts';
import { type FetchOutcome, fetchTextChecked } from '../accounts/safeFetch.ts';

export const LIST_TIMEOUT_MS = 8000;
export const LIST_MAX_BYTES = 512 * 1024;
const MAX_DOMAIN_LENGTH = 253;

const DOMAIN = /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/;
const ADDRESS = /^[a-z0-9][a-z0-9._%+-]*@[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/;

/** What the source routes reach outside the database. Tests inject both. */
export type CategoryListDeps = {
  /** HTTPS GET of a list, every hop checked against private addresses. */
  fetchList(url: string): Promise<FetchOutcome>;
  resolveHost: HostResolver;
};

export function systemCategoryListDeps(): CategoryListDeps {
  return {
    fetchList: (url) =>
      fetchTextChecked(url, {
        allowPrivate: false,
        timeoutMs: LIST_TIMEOUT_MS,
        maxBytes: LIST_MAX_BYTES,
        headers: { Accept: 'text/plain, */*;q=0.5', 'User-Agent': 'plimail-category-list' },
      }),
    resolveHost: resolveHostSystem,
  };
}

export const builtinSetNames = (): string[] => Object.keys(BUILTIN_SOCIAL_SETS);

export const isBuiltinSet = (name: string): boolean => Object.hasOwn(BUILTIN_SOCIAL_SETS, name);

/** A manual source: one domain or one address, lowercase. */
export const isDomainOrAddress = (value: string): boolean => ADDRESS.test(value) || DOMAIN.test(value);

/** Why a list URL is refused, or null. The host is checked again at fetch time, hop by hop. */
export async function checkListUrl(raw: string, resolveHost: HostResolver): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'Invalid URL';
  }
  if (url.protocol !== 'https:') return 'URL must use HTTPS';
  return (await validateHost(url.hostname, resolveHost)) ? 'URL host not allowed' : null;
}

/** The domains of a fetched list: one per line, `#` comments dropped, lowercase, plausible domains only. */
export function parseDomainList(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const d = line.replace(/#.*$/, '').trim().toLowerCase();
    if (d.length > 0 && d.length <= MAX_DOMAIN_LENGTH && DOMAIN.test(d)) out.push(d);
  }
  return out;
}

/** Fetches a list and parses it: the domains, or none and the reason. */
export async function fetchDomainList(
  deps: CategoryListDeps,
  url: string,
): Promise<{ domains: string[]; error: string | null }> {
  // Checked again: the URL may have been stored long ago, and the host may resolve elsewhere now.
  const refused = await checkListUrl(url, deps.resolveHost);
  if (refused) return { domains: [], error: refused };
  const out = await deps.fetchList(url);
  return out.ok ? { domains: parseDomainList(out.text), error: null } : { domains: [], error: out.error };
}

const iso = (v: unknown): string | null =>
  v === null || v === undefined
    ? null
    : v instanceof Date
      ? v.toISOString()
      : new Date(String(v)).toISOString();

type Row = Record<string, unknown>;

function sourceOf(r: Row) {
  return {
    id: r.id as string,
    source_type: r.source_type as string,
    value: r.value as string,
    label: (r.label as string | null) ?? null,
    enabled: r.enabled as boolean,
    last_fetched_at: iso(r.last_fetched_at),
    fetch_ok: (r.fetch_ok as boolean | null) ?? null,
    fetch_error: (r.fetch_error as string | null) ?? null,
  };
}

export function createSourceStore(db: Database) {
  return {
    async list(userId: string) {
      const { rows } = await sql<Row>`
        SELECT id, source_type, value, label, enabled, array_length(resolved_domains, 1) AS domain_count,
               last_fetched_at, fetch_ok, fetch_error, created_at
        FROM category_list_sources WHERE user_id = ${userId}
        ORDER BY source_type, created_at, id`.execute(db);
      return rows.map((r) => ({
        ...sourceOf(r),
        domain_count: r.domain_count === null ? null : Number(r.domain_count),
        created_at: iso(r.created_at) as string,
      }));
    },

    /** Inserts the source, or turns an existing one with the same type and value back on. */
    async add(userId: string, sourceType: string, value: string, label: string | null) {
      const { rows } = await sql<Row>`
        INSERT INTO category_list_sources (user_id, source_type, value, label)
        VALUES (${userId}, ${sourceType}, ${value}, ${label})
        ON CONFLICT (user_id, source_type, value) DO UPDATE SET enabled = true
        RETURNING id, source_type, value, label, enabled, last_fetched_at, fetch_ok, fetch_error, created_at`.execute(
        db,
      );
      const r = rows[0] as Row;
      return { ...sourceOf(r), created_at: iso(r.created_at) as string };
    },

    async setEnabled(userId: string, id: string, enabled: boolean) {
      const { rows } = await sql<Row>`
        UPDATE category_list_sources SET enabled = ${enabled}
        WHERE id = ${id} AND user_id = ${userId}
        RETURNING id, source_type, value, label, enabled, last_fetched_at, fetch_ok, fetch_error`.execute(db);
      return rows[0] ? sourceOf(rows[0]) : null;
    },

    async remove(userId: string, id: string): Promise<boolean> {
      const r = await db
        .deleteFrom('category_list_sources')
        .where('id', '=', id)
        .where('user_id', '=', userId)
        .executeTakeFirst();
      return Number(r.numDeletedRows) > 0;
    },

    async find(userId: string, id: string) {
      return db
        .selectFrom('category_list_sources')
        .select(['id', 'source_type', 'value'])
        .where('id', '=', id)
        .where('user_id', '=', userId)
        .executeTakeFirst();
    },

    /** The user's URL sources other than `value` (re-adding an existing one adds no row). */
    async countUrlSourcesBesides(userId: string, value: string): Promise<number> {
      const { rows } = await sql<{ n: number }>`
        SELECT count(*)::int AS n FROM category_list_sources
        WHERE user_id = ${userId} AND source_type = 'url' AND value <> ${value}`.execute(db);
      return rows[0]?.n ?? 0;
    },

    /** The user's manual and built-in sources other than `(sourceType, value)` (re-adding one adds no row). */
    async countListedSourcesBesides(userId: string, sourceType: string, value: string): Promise<number> {
      const { rows } = await sql<{ n: number }>`
        SELECT count(*)::int AS n FROM category_list_sources
        WHERE user_id = ${userId} AND source_type IN ('manual', 'builtin')
          AND NOT (source_type = ${sourceType} AND value = ${value})`.execute(db);
      return rows[0]?.n ?? 0;
    },

    async storeFetch(id: string, domains: string[], error: string | null): Promise<void> {
      await sql`UPDATE category_list_sources
        SET resolved_domains = ${domains}::text[], last_fetched_at = now(), fetch_ok = ${error === null},
            fetch_error = ${error}
        WHERE id = ${id}`.execute(db);
    },

    /** The account is the user's and categorization is on for it (its flag or the user's preference). */
    async canRecategorize(userId: string, accountId: string): Promise<boolean> {
      const { rows } = await sql`
        SELECT 1 FROM email_accounts a JOIN users u ON u.id = a.user_id
        WHERE a.id = ${accountId} AND a.user_id = ${userId}
          AND (a.categorization_enabled = true OR u.preferences->>'categorizationEnabled' = 'true')`.execute(
        db,
      );
      return rows.length > 0;
    },
  };
}

export type SourceStore = ReturnType<typeof createSourceStore>;
