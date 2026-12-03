import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OFFLINE_DB } from '../pwa/swCore.ts';
import {
  hydrate,
  isKept,
  MAX_LISTS,
  RECENT,
  recentIds,
  type StoredQuery,
  startPersistence,
  storeKey,
  toPrune,
  trimmed,
} from './persist.ts';
import { DB_NAME, DB_VERSION, memoryStore } from './store.ts';

const page = (ids: string[]) => ({ messages: ids.map((id) => ({ id })), total: ids.length });
const listKey = (folder: string) => ['mail.listMessages', { folder, threaded: 'true' }];
const ids = (n: number, p = 'm') => Array.from({ length: n }, (_, i) => `${p}${i}`);

let online = true;
beforeEach(() => {
  online = true;
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
});
afterEach(() => vi.restoreAllMocks());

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
