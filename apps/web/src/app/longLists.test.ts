import type { WsServerEvent } from '@plimail/contract';
import { InfiniteQueryObserver, QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEventBatcher } from './eventBatch.ts';
import { registerLongList } from './longLists.ts';

const ACCOUNT = '00000000-0000-4000-8000-000000000101';
const KEY = ['mail.listMessages', { accountId: ACCOUNT, folder: 'INBOX' }];
const newMail: WsServerEvent = {
  type: 'new_messages',
  accountId: ACCOUNT,
  folder: 'INBOX',
  messages: [],
  count: 1,
  alertMessages: [],
  alertCount: 0,
};

afterEach(() => vi.restoreAllMocks());

/** A list of 6 pages on screen, and the pages asked for since. */
async function longList() {
  const qc = new QueryClient();
  const asked: number[] = [];
  const observer = new InfiniteQueryObserver(qc, {
    queryKey: KEY,
    queryFn: ({ pageParam }) => {
      asked.push(pageParam as number);
      return { messages: [`row${pageParam}`] };
    },
    initialPageParam: 0,
    getNextPageParam: (_last, all) => all.length,
  });
  const stop = observer.subscribe(() => {});
  await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
  for (let i = 0; i < 5; i++) await observer.fetchNextPage();
  asked.length = 0;
  const batcher = createEventBatcher(qc, () => {});
  const mail = async () => {
    batcher.push(newMail);
    batcher.flush();
    await vi.waitFor(() => expect(observer.getCurrentResult().isFetching).toBe(false));
  };
  const pages = () => observer.getCurrentResult().data?.pages.length;
  const end = () => {
    batcher.stop();
    stop();
  };
  return { asked, mail, pages, end };
}

describe('a list scrolled far', () => {
  it('asks for its first pages only once the reader is back at the top', async () => {
    const { asked, mail, pages, end } = await longList();
    let top = false;
    const forget = registerLongList({ queryKey: KEY, pages: 2, atStart: () => top });
    await mail();
    expect(asked).toEqual([0, 1, 2, 3, 4, 5]);
    asked.length = 0;
    top = true;
    await mail();
    expect(asked).toEqual([0, 1]);
    expect(pages()).toBe(2);
    forget();
    end();
  });

  it('keeps all it has when there is no network to read it again', async () => {
    const { mail, pages, end } = await longList();
    const forget = registerLongList({ queryKey: KEY, pages: 2, atStart: () => true });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await mail();
    expect(pages()).toBe(6);
    forget();
    end();
  });
});
