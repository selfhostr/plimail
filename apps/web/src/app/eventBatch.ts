// The `/ws` events applied in batches. A busy server sends hundreds of events a second (a backfill, a rules
// run, another client clearing a folder). Applied one at a time, each event re-renders the screen and
// restarts the refetch of every list it touches, so a long list never finishes loading while they last.
// Here the events of a short window are applied together: each one's cache writes and sync state in order,
// then one invalidation per query. A running fetch is restarted, since its answer may predate the event and
// would put the old rows back, but only once: a fetch this batcher started is left to finish and the query
// is refetched after it, so that a list keeps loading while the events last. No event is dropped and no
// refetch is skipped: they are only grouped.
import { applyEvent, type CacheClient } from '@plimail/client';
import type { WsServerEvent } from '@plimail/contract';
import {
  type InvalidateOptions,
  type InvalidateQueryFilters,
  matchQuery,
  notifyManager,
  type Query,
  type QueryClient,
} from '@tanstack/react-query';
import { shortenLists } from './longLists.ts';

/** How long events wait for others before they are applied. */
export const BATCH_MS = 50;

export type EventBatcher = {
  push(event: WsServerEvent): void;
  /** Applies the waiting events now. */
  flush(): void;
  /** Drops the waiting events and stops watching the cache (logout, unmount). */
  stop(): void;
};

type Timers = {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

const realTimers: Timers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
};

export function createEventBatcher(
  queryClient: QueryClient,
  /** Each event, in order, before its cache effects: the sync state's reducer plugs in here. */
  onEvent: (event: WsServerEvent) => void,
  timers: Timers = realTimers,
  /** True for a `message_flags` that only repeats a change this client made and wrote to its cache. */
  isOwnEcho: (event: WsServerEvent) => boolean = () => false,
): EventBatcher {
  const queue: WsServerEvent[] = [];
  let timer: unknown = null;
  /** Queries whose running fetch this batcher started. */
  const ours = new Set<string>();
  /** Queries to refetch once the fetch they are running ends. */
  const after = new Set<string>();

  /** Queries marked stale while the page was hidden, to be read again when it shows. */
  const held = new Set<Query>();
  const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
  const onVisible = () => {
    if (hidden() || held.size === 0) return;
    const queries = new Set([...held].filter((q) => queryClient.getQueryCache().get(q.queryHash) === q));
    held.clear();
    invalidate(queries);
  };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);

  const invalidate = (queries: Set<Query>, cancelRefetch = true) => {
    if (queries.size === 0) return;
    if (hidden()) {
      void queryClient.invalidateQueries({ predicate: (q) => queries.has(q), refetchType: 'none' });
      for (const q of queries) held.add(q);
      return;
    }
    if (cancelRefetch) shortenLists(queryClient, (q) => queries.has(q));
    void queryClient.invalidateQueries({ predicate: (q) => queries.has(q) }, { cancelRefetch });
    for (const q of queries) if (q.state.fetchStatus === 'fetching') ours.add(q.queryHash);
  };

  const unsubscribe = queryClient.getQueryCache().subscribe((e) => {
    const hash = e.query.queryHash;
    if (e.type === 'removed') {
      ours.delete(hash);
      after.delete(hash);
    } else if (e.type === 'updated' && e.query.state.fetchStatus !== 'fetching') {
      ours.delete(hash);
      if (after.delete(hash)) invalidate(new Set([e.query]));
    }
  });

  const flush = () => {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
    const events = queue.splice(0);
    if (events.length === 0) return;

    // The cache as `applyEvent` sees it: writes go through, invalidations are collected.
    const restart: InvalidateQueryFilters[] = [];
    const keep: InvalidateQueryFilters[] = [];
    const cache: CacheClient = {
      setQueryData: queryClient.setQueryData.bind(queryClient),
      setQueriesData: queryClient.setQueriesData.bind(queryClient),
      resetQueries: queryClient.resetQueries.bind(queryClient),
      invalidateQueries: ((filters: InvalidateQueryFilters = {}, options?: InvalidateOptions) => {
        (options?.cancelRefetch === false ? keep : restart).push(filters);
        return Promise.resolve();
      }) as CacheClient['invalidateQueries'],
    };
    notifyManager.batch(() => {
      for (const event of events) {
        onEvent(event);
        // Its writes and invalidations happen before its first await.
        void applyEvent(cache, event, { own: isOwnEcho(event) });
      }
    });

    const now = new Set<Query>();
    const kept = new Set<Query>();
    for (const query of queryClient.getQueryCache().getAll()) {
      if (restart.some((f) => matchQuery(f, query))) {
        if (ours.has(query.queryHash)) after.add(query.queryHash);
        else now.add(query);
      } else if (keep.some((f) => matchQuery(f, query))) {
        kept.add(query);
      }
    }
    invalidate(now);
    // Events that come in bursts and are followed by one that refetches for real (`backfill_progress`).
    invalidate(kept, false);
  };

  return {
    push(event) {
      queue.push(event);
      timer ??= timers.setTimeout(flush, BATCH_MS);
    },
    flush,
    stop() {
      if (timer !== null) timers.clearTimeout(timer);
      timer = null;
      queue.length = 0;
      after.clear();
      ours.clear();
      held.clear();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
      unsubscribe();
    },
  };
}
