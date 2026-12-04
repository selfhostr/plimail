import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { POLLED_STALE_MS, PUSHED_STALE_MS, pushedStale, setPushUp } from './push.ts';

afterEach(() => {
  setPushUp(false);
  vi.useRealTimers();
});

/** Mounts, unmounts and mounts again a query two minutes later: how many times it was fetched. */
async function fetchesOnRemount() {
  vi.useFakeTimers({ toFake: ['Date'] });
  const qc = new QueryClient();
  let fetches = 0;
  const options = {
    queryKey: ['mail.unreadCounts'],
    queryFn: async () => ++fetches,
    staleTime: pushedStale,
  };
  const first = new QueryObserver(qc, options);
  const off = first.subscribe(() => {});
  await new Promise((resolve) => setTimeout(resolve, 30));
  off();
  vi.setSystemTime(Date.now() + 120_000);
  const second = new QueryObserver(qc, options);
  second.subscribe(() => {});
  await new Promise((resolve) => setTimeout(resolve, 30));
  return fetches;
}

describe('pushedStale', () => {
  it('is long while /ws pushes, short while it does not', () => {
    expect(pushedStale()).toBe(POLLED_STALE_MS);
    setPushUp(true);
    expect(pushedStale()).toBe(PUSHED_STALE_MS);
    setPushUp(false);
    expect(pushedStale()).toBe(POLLED_STALE_MS);
  });

  it('a query that events keep fresh is not fetched again on a remount while the push is up', async () => {
    setPushUp(true);
    expect(await fetchesOnRemount()).toBe(1);
  });

  it('but it is fetched again without the push', async () => {
    expect(await fetchesOnRemount()).toBe(2);
  });

  it('an event still makes it stale while the push is up', async () => {
    setPushUp(true);
    const qc = new QueryClient();
    let fetches = 0;
    const options = {
      queryKey: ['mail.unreadCounts'],
      queryFn: async () => ++fetches,
      staleTime: pushedStale,
    };
    const off = new QueryObserver(qc, options).subscribe(() => {});
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(fetches).toBe(1);
    off();
    await qc.invalidateQueries({ queryKey: ['mail.unreadCounts'] });
    new QueryObserver(qc, options).subscribe(() => {});
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(fetches).toBe(2);
  });
});
