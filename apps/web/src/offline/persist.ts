// Keeps a copy of what reading mail needs, so the app opens and reads without a network: the account and
// folder lists, the first page of each folder opened, and for its newest `RECENT` messages their header, body
// and rendered document. Written as the app fetches them, read back only when the browser is offline.
//
// Nothing here is ever shown instead of a fresh answer while online: offline, a query has no network to
// fetch from, and its stored copy (marked with the time it was fetched) stands in until the network returns.
import { route } from '@plimail/client';
import { RENDER_BODY_CSP } from '@plimail/contract';
import type { InfiniteData, Query, QueryClient, QueryKey } from '@tanstack/react-query';
import { api } from '../app/api.ts';
import { bodyKey, INLINE_IMAGES } from '../app/bodyRequest.ts';
import { keepInlineImages, pruneInlineImages } from './inlineImages.ts';
import type { KV } from './store.ts';

/** Newest messages of each opened folder kept for offline reading. */
export const RECENT = 15;
/** Folder lists kept, the most recently fetched first. */
export const MAX_LISTS = 30;
/** Messages kept beyond those of the kept lists (opened from search, a thread, a link). */
export const MAX_LOOSE = 60;
/** Conversations kept, the most recently fetched first: each opened mail stores the one it belongs to. */
export const MAX_THREADS = 60;

/** The queries kept, by the route id their key starts with. Searches are not: they are one-off. */
const KEPT = new Set([
  'auth.me',
  'accounts.list',
  'auth.getPreferences',
  'mail.unreadCounts',
  'mail.listFolders',
  'mail.listMessages',
  'mail.getMessage',
  'mail.getBody',
  'mail.getThread',
]);

export type StoredQuery = {
  queryKey: QueryKey;
  data: unknown;
  updatedAt: number;
  userId: string;
};

export type StoredRender = { html: string; csp: string; userId: string; savedAt: number };

export function storeKey(queryKey: QueryKey): string {
  return JSON.stringify(queryKey);
}

export function isKept(queryKey: QueryKey): boolean {
  return typeof queryKey[0] === 'string' && KEPT.has(queryKey[0]);
}

export function renderKey(messageId: string, theme: 'dark' | 'light'): string {
  return `${messageId}:${theme}`;
}

type ListPage = { messages: { id: string }[] };

/** A list keeps its first page only: what is newest, and what the server will answer first again. */
export function trimmed(queryKey: QueryKey, data: unknown): unknown {
  if (queryKey[0] !== 'mail.listMessages') return data;
  const d = data as InfiniteData<ListPage, unknown>;
  if (!d || !Array.isArray(d.pages)) return data;
  return { pages: d.pages.slice(0, 1), pageParams: d.pageParams.slice(0, 1) };
}

/** The ids of the newest messages of a stored list. */
export function recentIds(data: unknown, n = RECENT): string[] {
  const first = (data as InfiniteData<ListPage, unknown> | undefined)?.pages?.[0];
  return (first?.messages ?? []).slice(0, n).map((m) => m.id);
}

function messageIdOf(queryKey: QueryKey): string | null {
  const id = (queryKey[1] as { id?: unknown } | undefined)?.id;
  return (queryKey[0] === 'mail.getMessage' || queryKey[0] === 'mail.getBody') && typeof id === 'string'
    ? id
    : null;
}

/**
 * Which stored entries to drop: lists beyond `MAX_LISTS`, messages neither recent in a kept list nor recent,
 * conversations beyond `MAX_THREADS`.
 */
export function toPrune(entries: StoredQuery[], renders: string[]): { queries: string[]; renders: string[] } {
  const lists = entries
    .filter((e) => e.queryKey[0] === 'mail.listMessages')
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const dropLists = lists.slice(MAX_LISTS);
  const kept = new Set(lists.slice(0, MAX_LISTS).flatMap((l) => recentIds(l.data)));
  const loose = entries
    .filter((e) => {
      const id = messageIdOf(e.queryKey);
      return id !== null && !kept.has(id);
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const threads = entries
    .filter((e) => e.queryKey[0] === 'mail.getThread')
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const looseKept = new Set(loose.slice(0, MAX_LOOSE).map((e) => messageIdOf(e.queryKey)));
  const keep = (id: string) => kept.has(id) || looseKept.has(id);
  return {
    queries: [
      ...dropLists.map((e) => storeKey(e.queryKey)),
      ...loose.slice(MAX_LOOSE).map((e) => storeKey(e.queryKey)),
      ...threads.slice(MAX_THREADS).map((e) => storeKey(e.queryKey)),
    ],
    renders: renders.filter((k) => !keep(k.split(':')[0] ?? '')),
  };
}

/**
 * Saving bodies ahead only helps when a service worker can answer the render route from them offline; without
 * one (first visit, a browser that refused it), nothing is fetched ahead.
 */
function canServeOffline(): boolean {
  return !offline() && typeof navigator !== 'undefined' && !!navigator.serviceWorker?.controller;
}

function offline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/** Puts the stored copy of a query in the cache if the cache has nothing for it. */
async function restore(qc: QueryClient, kv: KV, userId: string, queryKey: QueryKey): Promise<boolean> {
  const hit = await kv.get<StoredQuery>('queries', storeKey(queryKey)).catch(() => undefined);
  if (!hit || hit.userId !== userId || qc.getQueryData(queryKey) !== undefined) return false;
  qc.setQueryData(queryKey, hit.data, { updatedAt: hit.updatedAt });
  return true;
}

/** Fills the cache from the store at start, when the app opens without a network. */
export async function hydrate(qc: QueryClient, kv: KV, userId: string): Promise<number> {
  const all = await kv.getAll<StoredQuery>('queries').catch(() => [] as StoredQuery[]);
  let n = 0;
  for (const e of all) {
    if (e.userId !== userId || qc.getQueryData(e.queryKey) !== undefined) continue;
    qc.setQueryData(e.queryKey, e.data, { updatedAt: e.updatedAt });
    n++;
  }
  return n;
}

/** When the newest of `userId`'s stored answers was fetched; 0 when there is none. */
export async function newestCopy(kv: KV, userId: string): Promise<number> {
  const all = await kv.getAll<StoredQuery>('queries');
  return Math.max(0, ...all.filter((e) => e.userId === userId).map((e) => e.updatedAt));
}

/** The saved page's HTML, null when none is saved. */
async function savedRender(kv: KV, id: string): Promise<string | null> {
  for (const theme of ['dark', 'light'] as const) {
    const hit = await kv.get<StoredRender>('renders', renderKey(id, theme)).catch(() => undefined);
    if (hit) return hit.html ?? '';
  }
  return null;
}

/**
 * Saves the rendered documents of a list's newest messages, so the reading pane can show them offline (the
 * service worker answers the render route from them when the network is gone). One at a time, only online,
 * only what is not saved yet.
 */
async function saveRenders(
  qc: QueryClient,
  kv: KV,
  userId: string,
  ids: string[],
  /** False once the user is gone: nothing is written after the wipe. */
  alive: () => boolean,
) {
  for (const id of ids) {
    if (offline() || !alive()) return;
    try {
      // Saved by an earlier visit: a message does not change, so there is nothing to fetch for it again.
      const saved = await savedRender(kv, id);
      if (saved) {
        // Its pictures may have been lost with the network the last time: only the missing ones are fetched.
        await keepInlineImages(saved, undefined, alive);
        continue;
      }
      const body = await qc.fetchQuery({
        queryKey: bodyKey(id),
        // The reading pane's request, so that this fills its cache and is not a second fetch of the same body.
        queryFn: ({ signal }) =>
          api.call(
            route('mail.getBody'),
            { params: { id }, query: { prefetch: '1', ...INLINE_IMAGES } },
            { signal },
          ),
        staleTime: Number.POSITIVE_INFINITY,
      });
      await qc.prefetchQuery({
        queryKey: ['mail.getMessage', { id }],
        queryFn: ({ signal }) => api.call(route('mail.getMessage'), { params: { id } }, { signal }),
      });
      const theme = body?.lightOnly ? 'light' : 'dark';
      const key = renderKey(id, theme);
      if (await kv.get('renders', key).catch(() => undefined)) continue;
      const html = await api.call(route('mail.renderBody'), {
        params: { id },
        query: { theme, ...INLINE_IMAGES },
      });
      if (!alive()) return;
      if (typeof html !== 'string') continue;
      const stored: StoredRender = { html, csp: RENDER_BODY_CSP, userId, savedAt: Date.now() };
      await kv.put('renders', key, stored);
      await keepInlineImages(html, undefined, alive);
    } catch {
      // A body the server cannot give now is simply not available offline; reading it online still works.
    }
  }
  // The size bound holds as soon as pictures are added, not only at the next prune.
  if (alive()) await pruneInlineImages(kv);
}

/** How long after a list arrives its newest messages are saved for offline reading. */
export const WARM_DELAY_MS = 10_000;

/** Writes before old entries are looked for again, and the least time between two such passes. */
export const PRUNE_WRITES = 20;
export const PRUNE_EVERY_MS = 5 * 60_000;

const isList = (e: StoredQuery) => e.queryKey[0] === 'mail.listMessages';

const whenIdle = (fn: () => void) =>
  typeof requestIdleCallback === 'function'
    ? requestIdleCallback(fn, { timeout: 30_000 })
    : setTimeout(fn, 1);

/**
 * Starts saving the kept queries as they arrive, and restoring them when a query starts offline. What came before it
 * starts is saved too: the session itself always did, and without it an app opened offline shows nothing. Not when
 * someone else was here until now (`changed`): then only the session is known to be this user's.
 */
export function startPersistence(qc: QueryClient, kv: KV, userId: string, changed = false): () => void {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const warmed = new Set<string>();
  let writes = 0;
  let prunedAt = 0;
  /** What is stored besides the lists, by key, without the contents: a mail is read once, not at each pass. */
  const stored = new Map<string, StoredQuery>();
  let stopped = false;
  const alive = () => !stopped;

  const prune = async () => {
    const keys = new Set(await kv.keys('queries'));
    for (const k of stored.keys()) if (!keys.has(k)) stored.delete(k);
    const lists: StoredQuery[] = [];
    for (const k of keys) {
      if (stored.has(k)) continue;
      const e = await kv.get<StoredQuery>('queries', k);
      if (e && isList(e)) lists.push(e);
      else if (e) stored.set(k, { ...e, data: null });
    }
    const entries = [...stored.values(), ...lists].filter((e) => e.userId === userId);
    const drop = toPrune(entries, await kv.keys('renders'));
    const seen = new Map(entries.map((e) => [storeKey(e.queryKey), e.updatedAt]));
    for (const k of drop.queries) {
      stored.delete(k);
      // Another tab may have read it since: it is not old any more.
      const now = await kv.get<StoredQuery>('queries', k);
      if (now && now.updatedAt === seen.get(k)) await kv.delete('queries', k);
    }
    for (const k of drop.renders) await kv.delete('renders', k);
    await pruneInlineImages(kv);
  };

  const save = (query: Query) => {
    const key = storeKey(query.queryKey);
    clearTimeout(timers.get(key));
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        const data = query.state.data;
        if (data === undefined) return;
        const entry: StoredQuery = {
          queryKey: query.queryKey,
          data: trimmed(query.queryKey, data),
          updatedAt: query.state.dataUpdatedAt,
          userId,
        };
        void kv
          .put('queries', key, entry)
          .then(async () => {
            if (stopped) return;
            if (!isList(entry)) stored.set(key, { ...entry, data: null });
            if (++writes >= PRUNE_WRITES && Date.now() - prunedAt >= PRUNE_EVERY_MS) {
              writes = 0;
              prunedAt = Date.now();
              whenIdle(() => {
                if (alive()) void prune().catch(() => undefined);
              });
            }
            if (query.queryKey[0] === 'mail.listMessages' && !warmed.has(key) && canServeOffline()) {
              warmed.add(key);
              // Not while the screen is still loading: this is for a later offline moment, not for now.
              await new Promise((resolve) => setTimeout(resolve, WARM_DELAY_MS));
              await saveRenders(qc, kv, userId, recentIds(entry.data), alive);
            }
          })
          .catch(() => undefined);
      }, 400),
    );
  };

  if (!offline()) {
    for (const query of qc.getQueryCache().getAll()) {
      if (!isKept(query.queryKey) || query.state.data === undefined) continue;
      const session = query.queryKey[0] === 'auth.me';
      if (session && (query.state.data as { user?: { id?: string } }).user?.id !== userId) continue;
      if (session || !changed) save(query);
    }
  }
  const unsubscribe = qc.getQueryCache().subscribe((event) => {
    const { query } = event;
    if (!isKept(query.queryKey)) return;
    if (event.type === 'updated' && event.action.type === 'success') save(query);
    if (
      (event.type === 'added' || event.type === 'observerAdded') &&
      offline() &&
      query.state.data === undefined
    ) {
      void restore(qc, kv, userId, query.queryKey);
    }
  });
  return () => {
    stopped = true;
    unsubscribe();
    for (const t of timers.values()) clearTimeout(t);
  };
}
