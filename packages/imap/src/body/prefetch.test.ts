import { describe, expect, it, vi } from 'vitest';
import { PREFETCH_MAX_CONSECUTIVE_ERRORS, prefetchRecentBodies, QUIET_WINDOW_MS } from './prefetch.ts';
import type { BodyRef } from './service.ts';

const refs: BodyRef[] = [1, 2, 3, 4, 5].map((n) => ({
  id: `m${n}`,
  accountId: 'a',
  folder: 'INBOX',
  uid: n,
}));
const log = { warn: vi.fn(), debug: vi.fn() };

function setup(fetchBody: (ref: BodyRef) => Promise<unknown>, activityAt = 0) {
  let clock = 1000;
  const sleeps: number[] = [];
  const deps = {
    db: {} as never,
    log,
    list: async () => refs,
    now: () => clock,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      clock += ms;
    },
    bodies: { fetchBody: fetchBody as never, lastUserActivity: () => activityAt },
  };
  return { deps, sleeps };
}

describe('prefetchRecentBodies', () => {
  it('waits out the quiet window after user activity before the first fetch', async () => {
    const { deps, sleeps } = setup(async () => ({}), 1000 - 3000);
    const out = await prefetchRecentBodies(deps, 'a');
    expect(sleeps).toEqual([QUIET_WINDOW_MS - 3000]);
    expect(out).toEqual({ fetched: 5, stopped: 'done' });
  });

  it('fetches in the background, never as user activity', async () => {
    const seen: unknown[] = [];
    const fetchBody = vi.fn(async (_r: BodyRef, o?: unknown) => seen.push(o));
    await prefetchRecentBodies(setup(fetchBody).deps, 'a');
    expect(seen).toEqual(Array(5).fill({ background: true }));
  });

  it('stops after 3 consecutive errors, and a success resets the count', async () => {
    let n = 0;
    const flaky = setup(async () => {
      if (++n !== 3) throw new Error('boom');
    });
    expect((await prefetchRecentBodies(flaky.deps, 'a')).fetched).toBe(1);
    expect(n).toBe(5);
    let m = 0;
    const dead = setup(async () => {
      m++;
      throw new Error('boom');
    });
    expect(await prefetchRecentBodies(dead.deps, 'a')).toEqual({ fetched: 0, stopped: 'errors' });
    expect(m).toBe(PREFETCH_MAX_CONSECUTIVE_ERRORS);
  });

  it('stops at once when the provider refuses and tells the caller', async () => {
    const onRefusal = vi.fn();
    const s = setup(async () => {
      throw new Error('Too many simultaneous connections');
    });
    expect(await prefetchRecentBodies({ ...s.deps, onRefusal }, 'a')).toEqual({
      fetched: 0,
      stopped: 'refusal',
    });
    expect(onRefusal).toHaveBeenCalledOnce();
  });

  it('stops when aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    expect(await prefetchRecentBodies(setup(async () => ({})).deps, 'a', { signal: ac.signal })).toEqual({
      fetched: 0,
      stopped: 'aborted',
    });
  });
});

describe('isProviderRefusal', () => {
  it('uses the connection layer classification', async () => {
    const { isProviderRefusal } = await import('./prefetch.ts');
    const { ProviderRefusingError } = await import('../conn/errors.ts');
    // Each of these is a refusal for the connection layer but did not match the old private regexp.
    expect(
      isProviderRefusal(Object.assign(new Error('Command failed'), { serverResponse: '[LIMIT] too busy' })),
    ).toBe(true);
    expect(isProviderRefusal(new Error('Connection not available'))).toBe(true);
    expect(isProviderRefusal(new ProviderRefusingError(Date.now() + 1000))).toBe(true);
    expect(isProviderRefusal(new Error('Too many connections'))).toBe(true);
    expect(isProviderRefusal(new Error('Command failed'))).toBe(false);
    expect(isProviderRefusal(new Error('socket hang up'))).toBe(false);
  });
});
