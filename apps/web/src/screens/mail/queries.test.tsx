import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { setPushUp } from '../../app/push.ts';
import { flatList } from '../../mocks/mailFixtures.ts';
import { MAX_PAGE_SIZE, PAGE_SIZE, pageSize, useMailActions } from './queries.ts';

describe('pageSize', () => {
  it('starts small, then grows with what is loaded, up to the server cap', () => {
    const sizes: number[] = [];
    let loaded = 0;
    while (loaded < 10_000) {
      const size = pageSize(loaded);
      sizes.push(size);
      loaded += size;
    }
    expect(sizes.slice(0, 6)).toEqual([PAGE_SIZE, 50, 100, 200, 400, MAX_PAGE_SIZE]);
    expect(Math.max(...sizes)).toBe(MAX_PAGE_SIZE);
    // 10 000 rows in 24 requests, not 200.
    expect(sizes).toHaveLength(24);
  });
});

describe('a flag change and the push', () => {
  const first = flatList(new Date(), { folder: 'INBOX' }).messages[0];
  const entry = { id: first?.id ?? '', accountId: 'a1', folder: 'INBOX', isRead: false, isStarred: false };

  /** Reads one message, with a list and the counts on screen: the calls to the list and the counts after it. */
  async function readOne(pushUp: boolean) {
    const { server } = await import('../../mocks/server.ts');
    const calls = { list: 0, counts: 0, folders: 0, thread: 0 };
    const calls2: string[] = [];
    // The mock server answers the PATCH; the calls that count are those of the queries on screen.
    server.events.on('request:start', ({ request }) => calls2.push(request.method));
    setPushUp(pushUp);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const empty = { pages: [{ messages: [], total: 0 }], pageParams: [0] };
    const watch = (key: unknown[], onFetch: () => void, delayMs = 0) =>
      new QueryObserver(qc, {
        queryKey: key,
        queryFn: async () => {
          onFetch();
          if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
          return empty;
        },
        staleTime: Number.POSITIVE_INFINITY,
      }).subscribe(() => {});
    const offs = [
      watch(['mail.listMessages', { folder: 'INBOX' }], () => calls.list++),
      watch(['mail.unreadCounts'], () => calls.counts++),
      watch(['mail.listFolders', { id: 'a1' }], () => calls.folders++),
      watch(['mail.listFolders', { id: 'a2' }], () => calls.folders++),
      // A thread still on its way when the message is read: the write cuts the fetch short.
      watch(['mail.getThread', { id: 't1' }], () => calls.thread++, 400),
    ];
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toEqual({ list: 1, counts: 1, folders: 2, thread: 1 });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useMailActions(), { wrapper });
    result.current.setRead([entry], true);
    await new Promise((r) => setTimeout(r, 900));
    expect(calls2).toContain('PATCH');
    server.events.removeAllListeners();
    for (const off of offs) off();
    setPushUp(false);
    return calls;
  }

  it('is left to the event while the push is up: nothing is fetched again', async () => {
    const calls = await readOne(true);
    // Only the thread whose fetch the write cut short is asked again: left cut, it would stay empty.
    expect(calls).toEqual({ list: 1, counts: 1, folders: 2, thread: 2 });
  });

  it("without the push, the counts, the list and only the message's own account are fetched again", async () => {
    const calls = await readOne(false);
    expect(calls).toEqual({ list: 2, counts: 2, folders: 3, thread: 2 });
  });
});
