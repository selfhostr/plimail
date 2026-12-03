// The queries and actions of the sync status page and of the account dots.
import { ApiError, route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { api } from '../app/api.ts';
import { type AccountSyncStatus, syncStatusRoute } from './routes.ts';

/** A route the server does not have yet answers 404: the page then shows only what the other routes say. */
export function isMissing(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404;
}

/**
 * `accounts.list` read again every minute while a dot or the page is on screen. Events move `last_sync`
 * forward, but a quiet account sends none: without a refetch an account that stopped would keep its last
 * good time, and its dot would stay green.
 */
export function useLiveAccounts(intervalMs = 60_000) {
  return useQuery({
    queryKey: ['accounts.list'],
    queryFn: ({ signal }) => api.call(route('accounts.list'), {}, { signal }),
    refetchInterval: intervalMs,
  });
}

export type SyncStatusMap = { available: boolean; byAccount: Record<string, AccountSyncStatus> };

/**
 * What the engine says of each account, by id. `available` is false while the server has no such route,
 * so that the page says "Inconnu" instead of guessing.
 */
export function useSyncStatus(intervalMs = 60_000) {
  const query = useQuery({
    queryKey: [syncStatusRoute.id],
    queryFn: ({ signal }) => api.call(syncStatusRoute, {}, { signal }),
    refetchInterval: (q) => (isMissing(q.state.error) ? false : intervalMs),
    retry: (count, err) => !isMissing(err) && count < 2,
  });
  const byAccount: Record<string, AccountSyncStatus> = {};
  for (const a of query.data?.accounts ?? []) byAccount[a.accountId] = a;
  const map: SyncStatusMap = { available: query.isSuccess, byAccount };
  return { ...query, map };
}

/**
 * Reads the engine's state again soon after the accounts change: an error, a reconnect or a sync moves
 * `accounts.list` (through `applyEvent`), and the engine's view moved with it. At most once per `minGapMs`.
 */
export function useFollowAccounts(accountsUpdatedAt: number, minGapMs = 5_000) {
  const queryClient = useQueryClient();
  const last = useRef(0);
  useEffect(() => {
    if (!accountsUpdatedAt) return;
    const wait = Math.max(0, last.current + minGapMs - Date.now());
    const timer = setTimeout(() => {
      last.current = Date.now();
      void queryClient.invalidateQueries({ queryKey: [syncStatusRoute.id] });
    }, wait);
    return () => clearTimeout(timer);
  }, [accountsUpdatedAt, minGapMs, queryClient]);
}

/** Tries the connection again now and waits for the answer. */
export function useReconnect(accountId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api.call(route('accounts.reconnect'), { params: { id: accountId }, query: { wait: '1' } }),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ['accounts.list'] }),
        queryClient.invalidateQueries({ queryKey: [syncStatusRoute.id] }),
      ]),
  });
}

/** Asks the engine to sync the account now; the result arrives as `/ws` events. */
export function useSyncNow(accountId: string) {
  return useMutation({
    mutationFn: () => api.call(route('mail.syncNow'), { body: { accountId } }),
  });
}

/** Asks the engine to sync one folder from scratch. */
export function useSyncFolder(accountId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (folder: string) => api.call(route('mail.syncFolder'), { body: { accountId, folder } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['mail.listFolders', { id: accountId }] }),
  });
}
