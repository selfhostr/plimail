import type { Database, Logger } from '@plimail/core';
import { sql } from 'kysely';
import {
  extractImapError,
  isAuthFailure,
  isConnectionRefusal,
  ProviderRefusingError,
} from '../conn/errors.ts';
import type { BodyRef, BodyService } from './service.ts';

/** Prefetching starts only after the user has been idle this long. */
export const QUIET_WINDOW_MS = 8000;
export const PREFETCH_MAX_CONSECUTIVE_ERRORS = 3;
export const PREFETCH_DEFAULT_LIMIT = 20;

/** The server saying it will not take more connections from us: the one classification the connection layer uses. */
export const isProviderRefusal = (err: unknown): boolean =>
  err instanceof ProviderRefusingError || isConnectionRefusal(extractImapError(err));

export interface PrefetchDeps {
  db: Database;
  bodies: Pick<BodyService, 'fetchBody' | 'lastUserActivity'>;
  log: Pick<Logger, 'warn' | 'debug'>;
  /** Called when the provider refused: the caller backs the account off. */
  onRefusal?: (accountId: string, err: unknown) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  isRefusal?: (err: unknown) => boolean;
  /** Which messages to warm; defaults to the account's recent unread mail without a body. */
  list?: (accountId: string, limit: number) => Promise<BodyRef[]>;
}

export interface PrefetchResult {
  fetched: number;
  stopped: 'done' | 'refusal' | 'errors' | 'aborted';
}

/** Unread messages without a stored body, newest first. */
export async function recentUnreadWithoutBody(
  db: Database,
  accountId: string,
  limit: number,
): Promise<BodyRef[]> {
  const rows = await db
    .selectFrom('messages')
    .select(['id', 'account_id', 'folder', 'uid'])
    .where('account_id', '=', accountId)
    .where('is_read', '=', false)
    .where('is_deleted', '=', false)
    .where(sql<boolean>`body_html IS NULL AND body_text IS NULL`)
    .orderBy('date', (ob) => ob.desc().nullsLast())
    .limit(limit)
    .execute();
  return rows.map((r) => ({ id: r.id, accountId: r.account_id, folder: r.folder, uid: r.uid }));
}

/** Warms the body cache of recent unread mail without ever getting in the way of what the user is doing. */
export async function prefetchRecentBodies(
  deps: PrefetchDeps,
  accountId: string,
  opts: { limit?: number; signal?: AbortSignal } = {},
): Promise<PrefetchResult> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const refusal = deps.isRefusal ?? isProviderRefusal;
  const limit = opts.limit ?? PREFETCH_DEFAULT_LIMIT;
  const refs = await (deps.list ?? ((a, n) => recentUnreadWithoutBody(deps.db, a, n)))(accountId, limit);
  let fetched = 0;
  let errors = 0;

  for (const ref of refs) {
    for (;;) {
      if (opts.signal?.aborted) return { fetched, stopped: 'aborted' };
      const wait = QUIET_WINDOW_MS - (now() - deps.bodies.lastUserActivity());
      if (wait <= 0) break;
      await sleep(wait);
    }
    try {
      await deps.bodies.fetchBody(ref, { background: true });
      fetched++;
      errors = 0;
    } catch (err) {
      if (refusal(err)) {
        deps.log.warn({ accountId, err }, 'body prefetch stopped: the provider is refusing connections');
        deps.onRefusal?.(accountId, err);
        return { fetched, stopped: 'refusal' };
      }
      if (++errors >= PREFETCH_MAX_CONSECUTIVE_ERRORS) {
        deps.log.warn({ accountId, err }, 'body prefetch stopped after repeated errors');
        return { fetched, stopped: 'errors' };
      }
    }
  }
  return { fetched, stopped: 'done' };
}

// ---- backfill: bodies a purge or an old sync left empty (opt-in, PLIMAIL_BODY_BACKFILL=1)

/** One body at a time per account, this far apart: the provider sees a slow reader, never a burst. */
export const BACKFILL_PACE_MS = 2000;
/** After an auth or connection refusal the account is left alone this long, then tried again. */
export const BACKFILL_PAUSE_MS = 15 * 60 * 1000;
/** Pauses after a refusal before the job gives up (so 3 attempts in all). */
export const BACKFILL_MAX_RETRIES = 2;
export const BACKFILL_BATCH = 50;

/**
 * A `messages` row (unaliased) that is not a draft (`\\Draft`, or in the account's Drafts folder) and not in
 * Trash or Junk (by special-use or the usual names): the bodies worth fetching in the background.
 */
export const NOT_DRAFT_TRASH_JUNK = sql<boolean>`NOT (coalesce(messages.flags ? '\\Draft', false) OR EXISTS (
  SELECT 1 FROM folders f WHERE f.account_id = messages.account_id AND f.path = messages.folder
    AND (f.special_use IN ('\\Drafts', '\\Trash', '\\Junk')
      OR lower(f.name) IN ('drafts', 'draft', 'trash', 'deleted', 'deleted items', 'deleted messages',
        'corbeille', 'éléments supprimés', 'spam', 'junk', 'junk e-mail', 'bulk mail', 'courrier indésirable',
        'indésirables', 'pourriel', 'pourriels'))))`;

/**
 * Messages without any stored body, newest first: not drafts (`\Draft`, or in the account's Drafts folder), not
 * in Trash or Junk (by special-use or the usual names), not deleted, and not one of `skip` (already tried in this run, so an empty answer cannot loop).
 */
export async function missingBodies(
  db: Database,
  accountId: string,
  limit: number,
  skip: ReadonlySet<string>,
): Promise<BodyRef[]> {
  let q = db
    .selectFrom('messages')
    .select(['id', 'account_id', 'folder', 'uid'])
    .where('account_id', '=', accountId)
    .where('is_deleted', '=', false)
    .where(sql<boolean>`body_html IS NULL AND body_text IS NULL`)
    .where(NOT_DRAFT_TRASH_JUNK);
  if (skip.size > 0) q = q.where('id', 'not in', [...skip]);
  const rows = await q
    .orderBy('date', (ob) => ob.desc().nullsLast())
    .limit(limit)
    .execute();
  return rows.map((r) => ({ id: r.id, accountId: r.account_id, folder: r.folder, uid: r.uid }));
}

export interface BackfillDeps {
  db: Database;
  bodies: Pick<BodyService, 'fetchBody' | 'lastUserActivity'>;
  log: Pick<Logger, 'info' | 'warn' | 'debug'>;
  /** The engine's backoff for the account: no fetch while this is in the future. */
  cooldownUntil?: (accountId: string) => string | null | undefined;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** An auth or connection refusal: the job pauses instead of going on. */
  isRefusal?: (err: unknown) => boolean;
  list?: (accountId: string, limit: number, skip: ReadonlySet<string>) => Promise<BodyRef[]>;
}

export interface BackfillResult {
  fetched: number;
  stopped: 'done' | 'refusal' | 'errors' | 'aborted';
}

const abortableSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal?.addEventListener('abort', done);
  });

const isAuthOrRefusal = (err: unknown): boolean =>
  isProviderRefusal(err) || isAuthFailure(extractImapError(err));

/**
 * One pass over the account's empty bodies, through the same BodyService path as a hover (download with
 * BODY.PEEK, sanitize, store) at low priority: a body is never fetched while the user is active or the
 * engine backs the account off. Sequential, BACKFILL_PACE_MS apart. Stops on the first refusal.
 */
export async function backfillBodiesOnce(
  deps: BackfillDeps,
  accountId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<BackfillResult> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? abortableSleep;
  const refusal = deps.isRefusal ?? isAuthOrRefusal;
  const list = deps.list ?? ((a, n, skip) => missingBodies(deps.db, a, n, skip));
  const tried = new Set<string>();
  let fetched = 0;
  let errors = 0;
  for (;;) {
    const batch = await list(accountId, BACKFILL_BATCH, tried);
    if (batch.length === 0) return { fetched, stopped: 'done' };
    for (const ref of batch) {
      for (;;) {
        if (opts.signal?.aborted) return { fetched, stopped: 'aborted' };
        const until = deps.cooldownUntil?.(accountId);
        const cool = until ? Date.parse(until) - now() : 0;
        const quiet = QUIET_WINDOW_MS - (now() - deps.bodies.lastUserActivity());
        const wait = Math.max(cool > 0 ? cool : 0, quiet);
        if (wait <= 0) break;
        await sleep(wait, opts.signal);
      }
      tried.add(ref.id);
      try {
        await deps.bodies.fetchBody(ref, { background: true });
        fetched++;
        errors = 0;
        if (fetched <= 50 || fetched % 100 === 0) {
          deps.log.info({ accountId, fetched }, 'body backfill: stored a body');
        }
      } catch (err) {
        if (refusal(err)) {
          deps.log.warn({ accountId, fetched, err }, 'body backfill paused: auth or connection refused');
          return { fetched, stopped: 'refusal' };
        }
        if (++errors >= PREFETCH_MAX_CONSECUTIVE_ERRORS) {
          deps.log.warn({ accountId, fetched, err }, 'body backfill stopped after repeated errors');
          return { fetched, stopped: 'errors' };
        }
      }
      await sleep(BACKFILL_PACE_MS, opts.signal);
    }
  }
}

/** `backfillBodiesOnce`, with the pause after a refusal: 15 minutes, then again, at most twice. */
export async function backfillBodies(
  deps: BackfillDeps,
  accountId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<BackfillResult> {
  const sleep = deps.sleep ?? abortableSleep;
  let total = 0;
  for (let attempt = 0; ; attempt++) {
    const out = await backfillBodiesOnce(deps, accountId, opts);
    total += out.fetched;
    if (out.stopped !== 'refusal') {
      if (out.stopped === 'done') deps.log.info({ accountId, fetched: total }, 'body backfill finished');
      return { fetched: total, stopped: out.stopped };
    }
    if (attempt >= BACKFILL_MAX_RETRIES) {
      deps.log.warn({ accountId, fetched: total }, 'body backfill gave up: still refused after the pauses');
      return { fetched: total, stopped: 'refusal' };
    }
    await sleep(BACKFILL_PAUSE_MS, opts.signal);
    if (opts.signal?.aborted) return { fetched: total, stopped: 'aborted' };
  }
}
