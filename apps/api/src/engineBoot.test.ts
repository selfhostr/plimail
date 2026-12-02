import { createLogger } from '@plimail/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type BootAccount, startAccounts } from './engineBoot.ts';

const log = createLogger({ logLevel: 'silent' });
const acc = (id: string, host = 'imap.example.org'): BootAccount => ({ id, host, oauthProvider: null });

describe('startAccounts', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('starts every account, spaced by the provider stagger', async () => {
    const started: string[] = [];
    // generic host: 500 ms, x(1 + 3/25) for three accounts = 560 ms; purelymail: 1200 x 1.12 = 1344 ms
    const run = startAccounts(
      { start: async (id) => void started.push(id) },
      [acc('a', 'mail.purelymail.com'), acc('b', 'mail.purelymail.com'), acc('c')],
      log,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual(['a', 'c']); // another host: no wait
    await vi.advanceTimersByTimeAsync(1343);
    expect(started).toEqual(['a', 'c']);
    await vi.advanceTimersByTimeAsync(1);
    expect(started).toEqual(['a', 'c', 'b']);
    await run.done;
  });

  it('spaces accounts of one host and not those of different hosts', async () => {
    const started: string[] = [];
    const run = startAccounts(
      { start: async (id) => void started.push(id) },
      [acc('a', 'x.example.org'), acc('b', 'X.example.org'), acc('c', 'y.example.org')],
      log,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual(['a', 'c']);
    await vi.advanceTimersByTimeAsync(560);
    expect(started).toEqual(['a', 'c', 'b']);
    await run.done;
  });

  it('does not let a slow or failing account hold back the next one', async () => {
    const started: string[] = [];
    const error = vi.spyOn(log, 'error');
    const run = startAccounts(
      {
        start: (id) => {
          started.push(id);
          if (id === 'a') return new Promise(() => {}); // never settles
          if (id === 'b') return Promise.reject(new Error('boom'));
          return Promise.resolve();
        },
      },
      [acc('a'), acc('b'), acc('c')],
      log,
    );
    await vi.advanceTimersByTimeAsync(2000);
    expect(started).toEqual(['a', 'b', 'c']);
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'b' }),
      'mail account did not start at boot',
    );
    run.cancel();
  });

  it('drops the starts not yet due when cancelled', async () => {
    const started: string[] = [];
    const run = startAccounts({ start: async (id) => void started.push(id) }, [acc('a'), acc('b')], log);
    await vi.advanceTimersByTimeAsync(0);
    run.cancel();
    await vi.advanceTimersByTimeAsync(10_000);
    await run.done;
    expect(started).toEqual(['a']);
  });
});
