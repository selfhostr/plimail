// The health of every account, for the dots of the left column and the status page.
import { useEffect, useState } from 'react';
import type { Account } from '../app/api.ts';
import { useSyncState } from '../app/sync.ts';
import { type AccountHealth, accountHealth } from './health.ts';
import { type SyncStatusMap, useFollowAccounts, useLiveAccounts, useSyncStatus } from './queries.ts';

/** The current time, moved forward every `everyMs`: "il y a 3 min" and the stale check follow the clock. */
export function useNow(everyMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

export type Healths = {
  accounts: Account[] | undefined;
  accountsError: boolean;
  health: Record<string, AccountHealth>;
  status: SyncStatusMap;
  sync: ReturnType<typeof useSyncState>;
  now: Date;
};

export function useAccountHealths(intervalMs = 60_000): Healths {
  const accounts = useLiveAccounts(intervalMs);
  const status = useSyncStatus(intervalMs);
  useFollowAccounts(accounts.dataUpdatedAt);
  const sync = useSyncState();
  const now = useNow();
  const health: Record<string, AccountHealth> = {};
  for (const a of accounts.data ?? []) {
    health[a.id] = accountHealth({
      account: a,
      status: status.map.byAccount[a.id] ?? null,
      backfill: sync.accounts[a.id]?.backfill ?? null,
      liveDown: sync.reconnecting,
      now,
    });
  }
  return {
    accounts: accounts.data,
    accountsError: accounts.isError,
    health,
    status: status.map,
    sync,
    now,
  };
}
