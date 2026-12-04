// The queries and actions of the sync status page and of the account dots.
import { ApiError, route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { api } from '../app/api.ts';
import { pushedStale, usePushUp } from '../app/push.ts';
import { type AccountSyncStatus, syncStatusRoute } from './routes.ts';

/** A route the server does not have yet answers 404: the page then shows only what the other routes say. */
export function isMissing(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404;
}

/** With the push up, a poll is only a safety net behind the events: this many times slower. */
const PUSHED_SLOWDOWN = 5;

/**
 * `accounts.list` read again every minute while a dot or the page is on screen. Events move `last_sync`
 * forward and carry errors, and a quiet account that stopped shows through the age of its last good time,
 * which the page computes. The poll stays as a safety net, every 5 minutes while the push is up.
 */
export function useLiveAccounts(intervalMs = 60_000) {
  const pushUp = usePushUp();
  return useQuery({
    queryKey: ['accounts.list'],
    queryFn: ({ signal }) => api.call(route('accounts.list'), {}, { signal }),
    staleTime: pushedStale,
    refetchInterval: pushUp ? intervalMs * PUSHED_SLOWDOWN : intervalMs,
  });
}

export type SyncStatusMap = { available: boolean; byAccount: Record<string, AccountSyncStatus> };

/**
 * What the engine says of each account, by id. `available` is false while the server has no such route,
 * so that the page says "Inconnu" instead of guessing.
 */
export function useSyncStatus(intervalMs = 60_000) {
  const pushUp = usePushUp();
  const every = pushUp ? intervalMs * 2 : intervalMs;
  const query = useQuery({
    queryKey: [syncStatusRoute.id],
    queryFn: ({ signal }) => api.call(syncStatusRoute, {}, { signal }),
    refetchInterval: (q) => (isMissing(q.state.error) ? false : every),
    retry: (count, err) => !isMissing(err) && count < 2,
  });
  const byAccount: Record<string, AccountSyncStatus> = {};
  for (const a of query.data?.accounts ?? []) byAccount[a.accountId] = a;
  const map: SyncStatusMap = { available: query.isSuccess, byAccount };
  return { ...query, map };
}

/**
 * Reads the engine's state again soon after the accounts change: an error, a reconnect or a sync moves
 * `accounts.list` (through `applyEvent`), and the engine's view moved with it. `accounts` is the list
 * itself, which keeps its identity when a refetch brings nothing new: the first answer and the polls that
 * change nothing do not ask again. At most once per `minGapMs`.
 */
export function useFollowAccounts(accounts: unknown, minGapMs = 5_000) {
  const queryClient = useQueryClient();
  const last = useRef(0);
  const first = useRef(true);
  useEffect(() => {
    if (accounts === undefined) return;
    if (first.current) {
      // The page asks `sync-status` on its own when it opens.
      first.current = false;
      return;
    }
    const wait = Math.max(0, last.current + minGapMs - Date.now());
    const timer = setTimeout(() => {
      last.current = Date.now();
      void queryClient.invalidateQueries({ queryKey: [syncStatusRoute.id] });
    }, wait);
    return () => clearTimeout(timer);
  }, [accounts, minGapMs, queryClient]);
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
