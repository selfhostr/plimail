import { QueryClient } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bodyKey } from '../app/bodyRequest.ts';
import { flatList } from '../mocks/mailFixtures.ts';
import { server } from '../mocks/server.ts';
import { OFFLINE_DB } from '../pwa/swCore.ts';
import {
  hydrate,
  isKept,
  MAX_LISTS,
  MAX_THREADS,
  PRUNE_EVERY_MS,
  PRUNE_WRITES,
  RECENT,
  recentIds,
  renderKey,
  type StoredQuery,
  startPersistence,
  storeKey,
  toPrune,
  trimmed,
  WARM_DELAY_MS,
} from './persist.ts';
import { DB_NAME, DB_VERSION, memoryStore, wipeOffline } from './store.ts';

const page = (ids: string[]) => ({ messages: ids.map((id) => ({ id })), total: ids.length });
const listKey = (folder: string) => ['mail.listMessages', { folder, threaded: 'true' }];
const ids = (n: number, p = 'm') => Array.from({ length: n }, (_, i) => `${p}${i}`);

let online = true;
beforeEach(() => {
  online = true;
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
});
afterEach(() => vi.restoreAllMocks());

describe('what came before the copy is kept', () => {
  const saved = async (changed: boolean) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const kv = memoryStore();
    const qc = new QueryClient();
    qc.setQueryData(['auth.me'], { user: { id: 'u1' } });
    qc.setQueryData(['accounts.list'], [{ id: 'a' }]);
    qc.setQueryData(['search.messages', { q: 'x' }], {});
    const stop = startPersistence(qc, kv, 'u1', changed);
    await vi.advanceTimersByTimeAsync(1_000);
    stop();
    vi.useRealTimers();
    return (await kv.keys('queries')).sort();
  };

  it('is saved: the session has always come by then', async () => {
    expect(await saved(false)).toEqual(['["accounts.list"]', '["auth.me"]']);
  });

  it('is the session alone when someone else was here until now', async () => {
    expect(await saved(true)).toEqual(['["auth.me"]']);
  });
});

describe('what is kept', () => {
  it('keeps what reading needs, not searches nor settings', () => {
    expect(isKept(['mail.getBody', { id: 'a' }])).toBe(true);
    expect(isKept(listKey('INBOX'))).toBe(true);
    expect(isKept(['search.messages', { q: 'x' }])).toBe(false);
    expect(isKept(['calendar.listEvents', {}])).toBe(false);
  });

  it('keeps the first page of a list, and its newest messages', () => {
    const data = { pages: [page(ids(50)), page(ids(50, 'n'))], pageParams: [0, 50] };
    expect(trimmed(listKey('INBOX'), data)).toEqual({ pages: [page(ids(50))], pageParams: [0] });
    expect(recentIds(data)).toEqual(ids(RECENT));
    expect(trimmed(['mail.getBody', { id: 'a' }], data)).toBe(data);
  });

  it('drops the oldest lists, and messages no kept list holds beyond the loose ones', () => {
    const lists: StoredQuery[] = Array.from({ length: MAX_LISTS + 2 }, (_, i) => ({
      queryKey: listKey(`F${i}`),
      data: { pages: [page([`f${i}`])], pageParams: [0] },
      updatedAt: 1000 - i,
      userId: 'u',
    }));
    const kept: StoredQuery = {
      queryKey: ['mail.getBody', { id: 'f0' }],
      data: {},
      updatedAt: 1,
      userId: 'u',
    };
    const orphan: StoredQuery = {
      queryKey: ['mail.getBody', { id: `f${MAX_LISTS + 1}` }],
      data: {},
      updatedAt: 1,
      userId: 'u',
    };
    const drop = toPrune([...lists, kept, orphan], ['f0:dark', 'zz:dark']);
    expect(drop.queries).toEqual([
      storeKey(listKey(`F${MAX_LISTS}`)),
      storeKey(listKey(`F${MAX_LISTS + 1}`)),
    ]);
    // The orphan is among the loose ones kept; a render with no stored message at all goes.
    expect(drop.renders).toEqual(['zz:dark']);
  });
});

describe('old entries', () => {
  const thread = (i: number, userId = 'u1'): StoredQuery => ({
    queryKey: ['mail.getThread', { id: `t${i}` }],
    data: { messages: [] },
    updatedAt: i,
    userId,
  });

  it('keeps the newest conversations only', () => {
    const all = Array.from({ length: MAX_THREADS + 2 }, (_, i) => thread(i + 1));
    expect(toPrune(all, []).queries).toEqual([
      storeKey(all[1]?.queryKey ?? []),
      storeKey(all[0]?.queryKey ?? []),
    ]);
  });

  it('goes over them once in a while, without reading again the mails it knows', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'requestIdleCallback'] });
    const kv = memoryStore();
    // From earlier visits, and a conversation of someone else, which is not this user's to drop.
    for (let i = 1; i <= MAX_THREADS + 5; i++)
      await kv.put('queries', storeKey(thread(i).queryKey), thread(i));
    const theirs = { ...thread(0, 'u2'), queryKey: ['mail.getThread', { id: 'x' }] };
    await kv.put('queries', storeKey(theirs.queryKey), theirs);
    const get = vi.spyOn(kv, 'get');
    const all = vi.spyOn(kv, 'getAll');
    const qc = new QueryClient();
    const stop = startPersistence(qc, kv, 'u1');
    const write = async (from: number) => {
      for (let i = from; i < from + PRUNE_WRITES; i++)
        qc.setQueryData(['mail.getThread', { id: `n${i}` }], {});
      await vi.advanceTimersByTimeAsync(40_000);
    };
    const threads = async () => (await kv.keys('queries')).filter((k) => k !== storeKey(theirs.queryKey));
    await write(0);
    expect(await threads()).toHaveLength(MAX_THREADS);
    expect(await kv.keys('queries')).toContain(storeKey(theirs.queryKey));
    get.mockClear();
    await write(100);
    expect(await threads()).toHaveLength(MAX_THREADS + PRUNE_WRITES);
    vi.setSystemTime(Date.now() + PRUNE_EVERY_MS);
    await write(200);
    expect(await threads()).toHaveLength(MAX_THREADS);
    // The mails it keeps are not read, only those about to go, to see that no other tab used them since.
    expect(get).toHaveBeenCalledTimes(2 * PRUNE_WRITES);
    expect(all).not.toHaveBeenCalled();
    stop();
    vi.useRealTimers();
  });
});

describe('persistence', () => {
  it('saves kept answers as they arrive, and puts them back for an app opened offline', async () => {
    vi.useFakeTimers();
    const kv = memoryStore();
    const qc = new QueryClient();
    const stop = startPersistence(qc, kv, 'u1');
    online = false; // no render warm-up in this test
    qc.setQueryData(['accounts.list'], [{ id: 'acc' }]);
    qc.setQueryData(['search.messages', { q: 'x' }], { messages: [] });
    await vi.advanceTimersByTimeAsync(500);
    stop();
    vi.useRealTimers();
    expect((await kv.keys('queries')).sort()).toEqual([storeKey(['accounts.list'])]);

    const fresh = new QueryClient();
    expect(await hydrate(fresh, kv, 'u1')).toBe(1);
    expect(fresh.getQueryData(['accounts.list'])).toEqual([{ id: 'acc' }]);
    // Never another user's copy.
    expect(await hydrate(new QueryClient(), kv, 'u2')).toBe(0);
  });

  it('fills a query that starts offline from its stored copy, and only then', async () => {
    const kv = memoryStore();
    await kv.put('queries', storeKey(['mail.getMessage', { id: 'a' }]), {
      queryKey: ['mail.getMessage', { id: 'a' }],
      data: { id: 'a', subject: 'gardé' },
      updatedAt: 5,
      userId: 'u1',
    });
    const qc = new QueryClient();
    const stop = startPersistence(qc, kv, 'u1');
    online = true;
    qc.getQueryCache().build(qc, { queryKey: ['mail.getMessage', { id: 'a' }] });
    await new Promise((r) => setTimeout(r, 0));
    expect(qc.getQueryData(['mail.getMessage', { id: 'a' }])).toBeUndefined();

    online = false;
    qc.getQueryCache().clear();
    qc.getQueryCache().build(qc, { queryKey: ['mail.getMessage', { id: 'a' }] });
    await vi.waitFor(() =>
      expect(qc.getQueryData(['mail.getMessage', { id: 'a' }])).toEqual({ id: 'a', subject: 'gardé' }),
    );
    expect(qc.getQueryState(['mail.getMessage', { id: 'a' }])?.dataUpdatedAt).toBe(5);
    stop();
  });
});

describe('the service worker reads the same database', () => {
  it('names it and its render store as the page does', () => {
    expect(OFFLINE_DB).toEqual({ name: DB_NAME, version: DB_VERSION, renders: 'renders' });
  });
});

describe('saving the newest messages for offline reading', () => {
  const list = flatList(new Date(), { folder: 'INBOX', limit: 3 }).messages;
  const key = ['mail.listMessages', { folder: 'INBOX', threaded: 'true' }];
  const data = { pages: [{ messages: list, total: list.length }], pageParams: [0] };

  /** The calls for a message's body, header and render that start while the list sits in the cache. */
  async function callsAfterList(kv: ReturnType<typeof memoryStore>, waitMs: number) {
    Object.defineProperty(navigator, 'serviceWorker', { value: { controller: {} }, configurable: true });
    const calls: string[] = [];
    const listener = ({ request }: { request: Request }) => {
      const path = new URL(request.url).pathname;
      if (/\/api\/mail\/messages\/[^/]+(\/|$)/.test(path)) calls.push(path);
    };
    server.events.on('request:start', listener);
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const qc = new QueryClient();
    const stop = startPersistence(qc, kv, 'u1');
    qc.setQueryData(key, data);
    await vi.advanceTimersByTimeAsync(waitMs);
    vi.useRealTimers();
    await new Promise((r) => setTimeout(r, 300));
    stop();
    server.events.removeListener('request:start', listener);
    return calls;
  }

  it('waits until the screen is done loading, then saves them', async () => {
    expect(list.length).toBeGreaterThan(0);
    expect(await callsAfterList(memoryStore(), WARM_DELAY_MS - 1_000)).toEqual([]);
    expect((await callsAfterList(memoryStore(), WARM_DELAY_MS + 1_000)).length).toBeGreaterThan(0);
  });

  it('writes nothing once the user is gone, not even what was on its way', async () => {
    Object.defineProperty(navigator, 'serviceWorker', { value: { controller: {} }, configurable: true });
    const kv = memoryStore();
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const qc = new QueryClient();
    const stop = startPersistence(qc, kv, 'u1');
    qc.setQueryData(key, data);
    // The first page is asked for when the user leaves: its answer comes after the wipe.
    let asked = () => {};
    const rendering = new Promise<void>((resolve) => {
      asked = resolve;
    });
    let answer = () => {};
    server.use(
      http.get('*/api/mail/messages/:id/render', async () => {
        asked();
        await new Promise<void>((resolve) => {
          answer = resolve;
        });
        return HttpResponse.html('<p>privé</p>');
      }),
    );
    await vi.advanceTimersByTimeAsync(WARM_DELAY_MS + 1_000);
    vi.useRealTimers();
    await rendering;
    stop();
    await wipeOffline(kv);
    answer();
    await new Promise((r) => setTimeout(r, 300));
    expect(await kv.keys('renders')).toEqual([]);
    expect(await kv.keys('queries')).toEqual([]);
  });

  it('asks nothing for a message it saved on an earlier visit', async () => {
    const kv = memoryStore();
    for (const m of list) {
      await kv.put('renders', renderKey(m.id, 'dark'), {
        html: '<p>x</p>',
        csp: '',
        userId: 'u1',
        savedAt: 1,
      });
    }
    expect(await callsAfterList(kv, WARM_DELAY_MS + 1_000)).toEqual([]);
  });
});

describe('what the offline copy asks for, and keeps', () => {
  const list = flatList(new Date(), { folder: 'INBOX', limit: 2 }).messages;
  const key = ['mail.listMessages', { folder: 'INBOX', threaded: 'true' }];

  it('asks for the pictures as URLs, under the key the reading pane uses, and keeps the ones the page names', async () => {
    Object.defineProperty(navigator, 'serviceWorker', { value: { controller: {} }, configurable: true });
    const asked: { path: string; inline: string | null }[] = [];
    const listener = ({ request }: { request: Request }) => {
      const u = new URL(request.url);
      if (/\/messages\/[^/]+\/(body|render)$/.test(u.pathname))
        asked.push({
          path: u.pathname.split('/').pop() as string,
          inline: u.searchParams.get('inlineImages'),
        });
    };
    server.events.on('request:start', listener);
    const fetched: string[] = [];
    const store = {
      open: async () => ({
        match: async () => undefined,
        put: async (k: string) => void fetched.push(k),
        delete: async () => true,
        keys: async () => [],
      }),
      delete: async () => true,
    };
    vi.stubGlobal('caches', store);
    const kv = memoryStore();
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const qc = new QueryClient();
    const stop = startPersistence(qc, kv, 'u1');
    qc.setQueryData(key, { pages: [{ messages: list, total: list.length }], pageParams: [0] });
    await vi.advanceTimersByTimeAsync(WARM_DELAY_MS + 1_000);
    vi.useRealTimers();
    await new Promise((r) => setTimeout(r, 300));
    stop();
    server.events.removeListener('request:start', listener);
    vi.unstubAllGlobals();
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((a) => a.inline === 'url')).toBe(true);
    expect(asked.map((a) => a.path)).toContain('render');
    // The body is cached under the key of the reading pane's query, not under one of its own.
    expect(qc.getQueryData(bodyKey(list[0]?.id ?? ''))).toBeTruthy();
  });
});
