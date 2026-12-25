// The offline mode of the app, wired together: the store and the flag queue of the signed-in user, the copy of
// what reading needs, and what happens when the network comes back (queued flags first, then a refetch).
import { ApiError, route } from '@plimail/client';
import type { QueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';
import { api } from '../app/api.ts';
import { clearHow, forgetOthers, type How, LAST_USER, noteHow } from '../app/storedKeys.ts';
import { hydrate, newestCopy, startPersistence } from './persist.ts';
import { createFlagQueue, type FlagQueue, type QueuedFlag } from './queue.ts';
import { type KV, offlineStore, wipeOffline } from './store.ts';
import { ot } from './strings.ts';

/** A session unused for this long is dead (the server's own limit): its copy is not opened any more, network or not. */
export const COPY_MAX_AGE_MS = 7 * 86_400_000;

let queue: FlagQueue | null = null;
/** Whose copy this page is writing, and how to stop it. */
let running: { user: string; stop: () => void } | null = null;

export function flagQueue(kv: KV = offlineStore()): FlagQueue {
  queue ??= createFlagQueue(kv);
  return queue;
}

/** For tests. */
export function resetOffline() {
  queue = null;
  running?.stop();
  running = null;
}

export function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

export function lastUser(): string | null {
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
  // Not wiped here: without a network nobody can say that the session ended.
  const newest = await newestCopy(kv, user).catch(() => 0);
  if (Date.now() - newest > COPY_MAX_AGE_MS) return;
  await hydrate(qc, kv, user).catch(() => 0);
  await flagQueue(kv)
    .load(user)
    .catch(() => undefined);
}

/** The longest a browser whose store does not answer may hold back a sign-out. */
const WIPE_MS = 3_000;

/**
 * Forgets the stored copy and the queue of `user`: the session is dead, or someone else signed in. When the browser
 * already remembers someone else (another tab signed them in), their copy stays.
 */
export async function forgetOffline(
  user: string | null = lastUser(),
  kv: KV = offlineStore(),
  how: How = 'keep',
) {
  const now = lastUser();
  const stays = user !== null && now !== user ? now : null;
  if (running && running.user !== stays) {
    running.stop();
    running = null;
  }
  const wipe = stays
    ? wipeOffline(kv, stays)
    : Promise.all([
        flagQueue(kv)
          .clear()
          .catch(() => undefined),
        wipeOffline(kv),
      ]);
  await Promise.race([wipe, new Promise((resolve) => setTimeout(resolve, WIPE_MS))]);
  // Last: the other tabs watch it (app/leave.ts), and a page closed half way starts again at its next load.
  if (stays) return;
  noteHow(how);
  try {
    localStorage.removeItem(LAST_USER);
  } catch {}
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
      const changed = previous !== null && previous !== userId;
      if (changed) await forgetOffline(previous, kv, 'drop');
      forgetOthers(userId, changed);
      try {
        localStorage.setItem(LAST_USER, userId);
      } catch {}
      // Someone is in: how the last one left is over.
      clearHow();
      await flagQueue(kv)
        .load(userId)
        .catch(() => undefined);
      if (cancelled) return;
      stop = startPersistence(qc, kv, userId, changed);
      running = { user: userId, stop };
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
