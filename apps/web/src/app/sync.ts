// The live sync state of the app: one store per QueryClient (so each test render gets its own), filled by
// the `/ws` connection (live.ts), and `useSyncState` to read it with the accounts' last sync and errors.
import { type BackfillProgress, createSyncStore, reconnectingIn, type SyncStore } from '@plimail/client';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useAccounts } from './api.ts';

const stores = new WeakMap<QueryClient, SyncStore>();

export function syncStoreFor(queryClient: QueryClient): SyncStore {
  let store = stores.get(queryClient);
  if (!store) {
    store = createSyncStore();
    stores.set(queryClient, store);
  }
  return store;
}

export type AccountSync = {
  /** ISO time of the last successful sync: the server's, moved forward by the events of later syncs. */
  lastSync: string | null;
  error: { message: string; code: string | null } | null;
  backfill: BackfillProgress | null;
};

export type SyncView = {
  /** The socket has been down for 5 s or more: live updates are not arriving. */
  reconnecting: boolean;
  accounts: Record<string, AccountSync>;
};

export function useSyncState(): SyncView {
  const store = syncStoreFor(useQueryClient());
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const accounts = useAccounts().data;
  // `now` is state, not a `Date.now()` read during render, which the React Compiler would memoize.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const wait = reconnectingIn(state, Date.now());
    if (wait === null) return;
    if (wait === 0) {
      setNow(Date.now());
      return;
    }
    const timer = setTimeout(() => setNow(Date.now()), wait);
    return () => clearTimeout(timer);
  }, [state]);

  const byAccount: Record<string, AccountSync> = {};
  for (const a of accounts ?? []) {
    byAccount[a.id] = {
      lastSync: a.last_sync,
      error: a.sync_error === null ? null : { message: a.sync_error, code: a.sync_error_code },
      backfill: state.backfill[a.id] ?? null,
    };
  }
  return { reconnecting: reconnectingIn(state, now) === 0, accounts: byAccount };
}
