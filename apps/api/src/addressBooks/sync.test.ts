import { emptyContact, serializeVCard } from '@plimail/carddav';
import { encrypt } from '@plimail/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addUser, createPgliteDb, type PgliteDb } from '../calendar/testDb.ts';
import { createTestDeps } from '../testing.ts';
import { type FakeRemoteDav, fakeRemoteDav } from './fakeRemoteDav.ts';
import { loadAccount, tables } from './store.ts';
import { AddressBookSync, MAX_PARALLEL_SYNCS, SYNC_LIMITS } from './sync.ts';

const KEY = 'a'.repeat(64);
const vcard = (uid: string, fn = uid) => serializeVCard({ ...emptyContact(uid), formattedName: fn });

let pg: PgliteDb;
beforeAll(async () => {
  pg = await createPgliteDb();
});
afterAll(() => pg.close());

describe('AddressBookSync limits', () => {
  let dav: FakeRemoteDav;
  let userId: string;
  let accountId: string;

  beforeEach(async () => {
    await pg.pool.query('DELETE FROM carddav_accounts');
    dav = fakeRemoteDav();
    userId = await addUser(pg.db);
    const row = await tables(pg.db)
      .insertInto('carddav_accounts')
      .values({
        user_id: userId,
        name: 'dav',
        server_url: `${dav.origin}/`,
        username: 'ann',
        password: encrypt('pw', KEY) as string,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    accountId = row.id;
  });

  const run = async (limits: Partial<typeof SYNC_LIMITS> = {}) => {
    const sync = new AddressBookSync({
      db: pg.db,
      client: dav.clients.carddav,
      encryptionKey: KEY,
      allowPrivateHosts: async () => false,
      log: createTestDeps().log,
      limits: { ...SYNC_LIMITS, ...limits },
    });
    const account = await loadAccount(pg.db, userId, accountId);
    if (!account) throw new Error('no account');
    return sync.syncAccount(account);
  };
  const stored = async () =>
    (await pg.pool.query('SELECT vcard, summary FROM carddav_cards ORDER BY href')).rows as {
      vcard: string;
      summary: { invalid?: true; formattedName: string };
    }[];
  const book = async () =>
    (await pg.pool.query('SELECT name, last_error, sync_state FROM carddav_books')).rows[0];

  it('refuses a book with more cards than the cap, keeping nothing of the run', async () => {
    const url = dav.addBook('Big');
    for (let i = 0; i < 4; i++) dav.addCard(url, `c${i}`, vcard(`c${i}`));
    const outcome = await run({ cardsPerBook: 3 });
    expect(outcome).toEqual({
      ok: false,
      error: '1 address book not synced: Big: This address book has 4 cards; Plimail keeps at most 3',
      unread: [expect.any(String)],
    });
    expect(await stored()).toEqual([]);
    expect(await book()).toMatchObject({
      last_error: 'This address book has 4 cards; Plimail keeps at most 3',
      sync_state: null,
    });
  });

  it('refuses a book past the byte cap and rolls the run back', async () => {
    const url = dav.addBook('Heavy');
    for (let i = 0; i < 3; i++) dav.addCard(url, `c${i}`, vcard(`c${i}`, 'x'.repeat(300)));
    const outcome = await run({ bookBytes: 700 });
    expect(outcome.ok).toBe(false);
    expect(await stored()).toEqual([]);
    expect((await book()).sync_state).toBeNull();
  });

  it('keeps a vCard past its cap as a placeholder left out of lists, and says so', async () => {
    const url = dav.addBook('Friends');
    dav.addCard(url, 'a', vcard('a', 'Ann'));
    dav.addCard(url, 'b', vcard('b', 'y'.repeat(500)));
    const outcome = await run({ vcardBytes: 300 });
    expect(outcome).toEqual({
      ok: false,
      error: '1 address book not synced: Friends: 1 card larger than 0 MB left out',
      unread: [],
    });
    const rows = await stored();
    expect(rows.map((r) => [r.vcard === '', r.summary.invalid ?? false])).toEqual([
      [false, false],
      [true, true],
    ]);
    // The state is stored: the next run does not download it again.
    expect((await book()).sync_state).not.toBeNull();
  });

  it('runs at most MAX_PARALLEL_SYNCS account syncs at once in the process', async () => {
    const ids = [accountId];
    for (let i = 1; i < 4; i++) {
      const row = await tables(pg.db)
        .insertInto('carddav_accounts')
        .values({
          user_id: userId,
          name: `dav${i}`,
          server_url: `${dav.origin}/`,
          username: `ann${i}`,
          password: encrypt('pw', KEY) as string,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      ids.push(row.id);
    }
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    let inFlight = 0;
    let most = 0;
    const client = { ...dav.clients.carddav };
    client.discover = async (...args) => {
      inFlight++;
      most = Math.max(most, inFlight);
      try {
        await gate;
        return await dav.clients.carddav.discover(...args);
      } finally {
        inFlight--;
      }
    };
    const sync = new AddressBookSync({
      db: pg.db,
      client,
      encryptionKey: KEY,
      allowPrivateHosts: async () => false,
      log: createTestDeps().log,
    });
    const accounts = await Promise.all(ids.map((id) => loadAccount(pg.db, userId, id)));
    const runs = accounts.map((a) => {
      if (!a) throw new Error('no account');
      return sync.syncAccount(a);
    });
    await vi.waitFor(() => expect(inFlight).toBe(MAX_PARALLEL_SYNCS));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(most).toBe(MAX_PARALLEL_SYNCS);
    // A waiting run still counts as in progress: a second caller gets it.
    expect(ids.every((id) => sync.isSyncing(id))).toBe(true);
    open();
    expect(await Promise.all(runs)).toEqual(ids.map(() => ({ ok: true })));
  });

  it('removes and writes in chunks: a book of many cards syncs and empties', async () => {
    const url = dav.addBook('Many');
    for (let i = 0; i < 1200; i++) dav.addCard(url, `c${i}`, vcard(`c${i}`));
    expect(await run()).toEqual({ ok: true });
    expect((await pg.pool.query('SELECT COUNT(*)::int AS n FROM carddav_cards')).rows[0].n).toBe(1200);
    dav.books.get(url)?.cards.clear();
    expect(await run()).toEqual({ ok: true });
    expect((await pg.pool.query('SELECT COUNT(*)::int AS n FROM carddav_cards')).rows[0].n).toBe(0);
  });
});
