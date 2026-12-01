import type { Database, Logger } from '@plimail/core';
import { sql } from 'kysely';
import { extractImapError, isConnectionRefusal, ProviderRefusingError } from '../conn/errors.ts';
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
