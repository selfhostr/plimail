// The offline mode of the app, wired together: the store and the flag queue of the signed-in user, the copy of
// what reading needs, and what happens when the network comes back (queued flags first, then a refetch).
import { ApiError, route } from '@plimail/client';
import type { QueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';
import { api } from '../app/api.ts';
import { hydrate, startPersistence } from './persist.ts';
import { createFlagQueue, type FlagQueue, type QueuedFlag } from './queue.ts';
import { type KV, offlineStore, wipeOffline } from './store.ts';
import { ot } from './strings.ts';

/** Remembered so that an app opened offline knows whose copy to show before `auth.me` can answer. */
const LAST_USER = 'plimail-offline-user';

let queue: FlagQueue | null = null;

export function flagQueue(kv: KV = offlineStore()): FlagQueue {
  queue ??= createFlagQueue(kv);
  return queue;
}

/** For tests. */
export function resetOffline() {
  queue = null;
}

export function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function lastUser(): string | null {
  try {
    return localStorage.getItem(LAST_USER);
  } catch {
    return null;
  }
}

/** True when this browser has been signed in: the app opens with a session, so its first calls can start at once. */
export function knownUser(): boolean {
  return lastUser() !== null;
}

/** Before the first render: an app opened without a network starts from its stored copy. */
export async function prepareOffline(qc: QueryClient, kv: KV = offlineStore()) {
  const user = lastUser();
  if (!user || !isOffline()) return;
  await hydrate(qc, kv, user).catch(() => 0);
  await flagQueue(kv)
    .load(user)
    .catch(() => undefined);
}

/** Forgets the stored copy and the queue: the session is dead, or someone else signed in. */
export async function forgetOffline(kv: KV = offlineStore()) {
  try {
    localStorage.removeItem(LAST_USER);
  } catch {}
  await flagQueue(kv)
    .clear()
    .catch(() => undefined);
  await wipeOffline(kv);
}

export async function sendFlag(item: QueuedFlag) {
  const id = item.messageId;
  if (item.flag === 'read')
    await api.call(route('mail.setRead'), { params: { id }, body: { read: item.value } });
  else await api.call(route('mail.setStar'), { params: { id }, body: { starred: item.value } });
}

export function describeRefusal(item: QueuedFlag, err: unknown): string {
  const what = ot.flag[item.flag][item.value ? 'on' : 'off'];
  if (err instanceof ApiError && err.status === 404) return ot.refused.gone(what);
  return ot.refused.other(what);
}

/** Sends the queued flags, then refetches what they changed and what moved while offline. */
export async function replay(qc: QueryClient, kv: KV = offlineStore()) {
  const q = flagQueue(kv);
  if (q.list().every((i) => i.state !== 'pending')) return;
  const sent = await q.flush(sendFlag, describeRefusal);
  if (sent.length === 0 && q.list().every((i) => i.state === 'pending')) return;
  await Promise.all([
    qc.invalidateQueries({ queryKey: ['mail.listMessages'] }),
    qc.invalidateQueries({ queryKey: ['mail.getThread'] }),
    qc.invalidateQueries({ queryKey: ['mail.getMessage'] }),
    qc.invalidateQueries({ queryKey: ['mail.unreadCounts'] }),
  ]).catch(() => undefined);
}

/**
 * For the signed-in user: loads their queue, keeps the offline copy up to date, and replays the queue when the
 * network returns (and every 30 s while some of it waits, for a server that was down with the network up).
 */
export function useOfflineMode(qc: QueryClient, userId: string | undefined, kv: KV = offlineStore()) {
  useEffect(() => {
    if (!userId) return;
    let stop = () => {};
    let cancelled = false;
    void (async () => {
      const previous = lastUser();
      if (previous && previous !== userId) await forgetOffline(kv);
      try {
        localStorage.setItem(LAST_USER, userId);
      } catch {}
      await flagQueue(kv)
        .load(userId)
        .catch(() => undefined);
      if (cancelled) return;
      stop = startPersistence(qc, kv, userId);
      if (!isOffline()) void replay(qc, kv);
    })();
    const onOnline = () => void replay(qc, kv);
    window.addEventListener('online', onOnline);
    const timer = setInterval(() => {
      if (!isOffline()) void replay(qc, kv);
    }, 30_000);
    return () => {
      cancelled = true;
      stop();
      window.removeEventListener('online', onOnline);
      clearInterval(timer);
    };
  }, [qc, userId, kv]);
}

export function usePendingFlags(): readonly QueuedFlag[] {
  const q = flagQueue();
  return useSyncExternalStore(q.subscribe, q.list, q.list);
}
