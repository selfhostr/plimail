import { randomUUID } from 'node:crypto';
import { createLogger } from '@plimail/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type BootAccount, enabledAccounts, startAccounts } from './engineBoot.ts';
import { createTestDb, type TestDb } from './testing/db.ts';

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
      [acc('a', 'mail.purelymail.com'), acc('b'), acc('c')],
      log,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual(['a']);
    await vi.advanceTimersByTimeAsync(1343);
    expect(started).toEqual(['a']);
    await vi.advanceTimersByTimeAsync(1);
    expect(started).toEqual(['a', 'b']);
    await vi.advanceTimersByTimeAsync(560);
    expect(started).toEqual(['a', 'b', 'c']);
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

describe('enabledAccounts', () => {
  // The PGlite boot and schema load take seconds on a busy machine: in the hook, which has 60 s.
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });

  it('lists the enabled IMAP accounts only, as connectUser does', async () => {
    const user = randomUUID();
    await t.pool.query(`INSERT INTO users (id, username) VALUES ($1, 'boot')`, [user]);
    const add = async (email: string, enabled: boolean | null, protocol = 'imap') => {
      const { rows } = await t.pool.query(
        'INSERT INTO email_accounts (user_id, name, email_address, enabled, protocol) VALUES ($1, $2, $2, $3, $4) RETURNING id',
        [user, email, enabled, protocol],
      );
      return (rows[0] as { id: string }).id;
    };
    const on = await add('on@x.org', true);
    await add('off@x.org', false);
    await add('null@x.org', null);
    await add('pop@x.org', true, 'pop3');
    expect((await enabledAccounts(t.db)).map((a) => a.id)).toEqual([on]);
  });
});
