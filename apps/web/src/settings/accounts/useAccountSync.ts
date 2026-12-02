// The sync state of each account. Same shape as `AccountSync` of `app/sync.ts` (PR #220), computed from
// `accounts.list` alone (no live backfill); at integration this file gives way to `useSyncState().accounts`.
import { useMemo } from 'react';
import { useAccounts } from '../../app/api.ts';

export type AccountSync = {
  lastSync: string | null;
  error: { message: string; code: string | null } | null;
  backfill: { synced: number; total: number | null } | null;
};

export function useAccountSync(): Record<string, AccountSync> {
  const accounts = useAccounts().data;
  return useMemo(() => {
    const out: Record<string, AccountSync> = {};
    for (const acc of accounts ?? []) {
      out[acc.id] = {
        lastSync: acc.last_sync,
        error: acc.sync_error === null ? null : { message: acc.sync_error, code: acc.sync_error_code },
        backfill: null,
      };
    }
    return out;
  }, [accounts]);
}
