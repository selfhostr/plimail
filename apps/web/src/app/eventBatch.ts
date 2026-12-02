// The `/ws` events applied in batches. A busy server sends hundreds of events a second (a backfill, a rules
// run, another client clearing a folder). Applied one at a time, each event re-renders the screen and
// restarts the refetch of every list it touches, so a long list never finishes loading while they last.
// Here the events of a short window are applied together: each one's cache writes and sync state in order,
// then one invalidation per query. A query whose fetch is running is not cancelled; it is refetched once that
// fetch ends, since its answer may predate the event. No event is dropped and no refetch is skipped: they are
// only grouped.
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
): EventBatcher {
  const queue: WsServerEvent[] = [];
  let timer: unknown = null;
  /** Queries to refetch once the fetch they are running ends. */
  const after = new Set<string>();

  const unsubscribe = queryClient.getQueryCache().subscribe((e) => {
    if (!after.has(e.query.queryHash)) return;
    if (e.type === 'removed') after.delete(e.query.queryHash);
    else if (e.type === 'updated' && e.query.state.fetchStatus !== 'fetching') {
      after.delete(e.query.queryHash);
      void queryClient.invalidateQueries({ queryKey: e.query.queryKey, exact: true });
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
      invalidateQueries: ((filters: InvalidateQueryFilters = {}, options?: InvalidateOptions) => {
        (options?.cancelRefetch === false ? keep : restart).push(filters);
        return Promise.resolve();
      }) as CacheClient['invalidateQueries'],
    };
    notifyManager.batch(() => {
      for (const event of events) {
        onEvent(event);
        // Its writes and invalidations happen before its first await.
        void applyEvent(cache, event);
      }
    });

    const now = new Set<Query>();
    const kept = new Set<Query>();
    for (const query of queryClient.getQueryCache().getAll()) {
      if (restart.some((f) => matchQuery(f, query))) {
        if (query.state.fetchStatus === 'fetching') after.add(query.queryHash);
        else now.add(query);
      } else if (keep.some((f) => matchQuery(f, query))) {
        kept.add(query);
      }
    }
    if (now.size > 0) void queryClient.invalidateQueries({ predicate: (q) => now.has(q) });
    // Events that come in bursts and are followed by one that refetches for real (`backfill_progress`).
    if (kept.size > 0) {
      void queryClient.invalidateQueries({ predicate: (q) => kept.has(q) }, { cancelRefetch: false });
    }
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
      unsubscribe();
    },
  };
}
