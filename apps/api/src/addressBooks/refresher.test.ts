import { emptyContact, serializeVCard } from '@plimail/carddav';
import { encrypt } from '@plimail/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addUser, createPgliteDb, type PgliteDb } from '../calendar/testDb.ts';
import { createTestDeps } from '../testing.ts';
import { type FakeRemoteDav, fakeRemoteDav } from './fakeRemoteDav.ts';
import {
  BACKOFF_MAX_MS,
  CARDDAV_SYNC_MS,
  CarddavRefresher,
  type CarddavRefresherDeps,
  START_SPREAD_MS,
} from './refresher.ts';
import { tables } from './store.ts';
import { AddressBookSync, type SyncOutcome } from './sync.ts';

const KEY = 'a'.repeat(64);
const vcard = (uid: string) => serializeVCard({ ...emptyContact(uid), formattedName: uid });

let pg: PgliteDb;
beforeAll(async () => {
  pg = await createPgliteDb();
});
afterAll(() => pg.close());

describe('CarddavRefresher', () => {
  let dav: FakeRemoteDav;
  let userId: string;
  // The test clock starts at the real time: the sync stamps `last_sync_at` with the real clock, and the
  // refresher compares it with its own. Never a fixed calendar date.
  let T0: number;
  let clock: number;
  let sync: AddressBookSync;

  const addAccount = async (username = 'ann', lastSyncAt: Date | null = null) =>
    (
      await tables(pg.db)
        .insertInto('carddav_accounts')
        .values({
          user_id: userId,
          name: 'dav',
          server_url: `${dav.origin}/`,
          username,
          password: encrypt('pw', KEY) as string,
          last_sync_at: lastSyncAt,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
  // random 0.5: no jitter, so the waits are exact.
  const refresher = (over: Partial<CarddavRefresherDeps> = {}) =>
    new CarddavRefresher({
      db: pg.db,
      sync,
      log: createTestDeps().log,
      now: () => clock,
      random: () => 0.5,
      ...over,
    });
  const cards = async () =>
    (await pg.pool.query('SELECT href FROM carddav_cards ORDER BY href')).rows.map((r) => r.href as string);
  const syncsOf = () => dav.calls.filter((c) => c.method === 'DISCOVER').length;

  beforeEach(async () => {
    await pg.pool.query('DELETE FROM carddav_accounts');
    dav = fakeRemoteDav();
    userId = await addUser(pg.db);
    T0 = Date.now();
    clock = T0;
    sync = new AddressBookSync({
      db: pg.db,
      client: dav.clients.carddav,
      encryptionKey: KEY,
      allowPrivateHosts: async () => false,
      log: createTestDeps().log,
    });
  });

  it('syncs an account again once its interval has passed, picking up server-side changes', async () => {
    const book = dav.addBook('Friends');
    dav.addCard(book, 'a', vcard('a'));
    const id = await addAccount();
    const r = refresher();
    expect(await r.tick()).toEqual({ synced: 1, failed: 0 });
    expect(await cards()).toEqual([`${book}a.vcf`]);
    expect(r.dueAt(id)).toBe(T0 + CARDDAV_SYNC_MS);

    // Changed on the server (another client); nothing asked Plimail to sync.
    dav.addCard(book, 'b', vcard('b'));
    clock = T0 + CARDDAV_SYNC_MS - 1;
    expect(await r.tick()).toEqual({ synced: 0, failed: 0 });
    expect(syncsOf()).toBe(1);
    clock = T0 + CARDDAV_SYNC_MS;
    expect(await r.tick()).toEqual({ synced: 1, failed: 0 });
    expect(await cards()).toEqual([`${book}a.vcf`, `${book}b.vcf`]);
  });

  it('backs off after failures in a row, up to BACKOFF_MAX_MS, and goes back to the interval on success', async () => {
    dav.addBook('Friends');
    const id = await addAccount();
    const r = refresher();
    dav.state.failWith = 'Server unreachable';
    const waits: number[] = [];
    for (let i = 0; i < 6; i++) {
      expect(await r.tick()).toEqual({ synced: 0, failed: 1 });
      const due = r.dueAt(id) as number;
      waits.push(due - clock);
      clock = due;
    }
    expect(waits).toEqual([2, 4, 8, 16, 24, 24].map((n) => Math.min(BACKOFF_MAX_MS, n * CARDDAV_SYNC_MS)));
    const row = await tables(pg.db)
      .selectFrom('carddav_accounts')
      .select(['last_error', 'last_sync_at'])
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ last_error: 'Server unreachable', last_sync_at: null });
    dav.state.failWith = null;
    expect(await r.tick()).toEqual({ synced: 1, failed: 0 });
    expect(r.dueAt(id)).toBe(clock + CARDDAV_SYNC_MS);
  });

  it('spreads every wait by the jitter', async () => {
    dav.addBook('Friends');
    const low = await addAccount('low');
    const high = await addAccount('high');
    let n = 0;
    // The first sight of each account draws nothing (never synced: due now); the waits draw 0 then 0.999.
    const r = refresher({ random: () => (n++ === 0 ? 0 : 0.999) });
    await r.tick();
    const waits = [low, high].map((id) => (r.dueAt(id) as number) - T0).sort((a, b) => a - b);
    expect(waits[0]).toBe(Math.round(CARDDAV_SYNC_MS * 0.9));
    expect(waits[1]).toBeGreaterThan(CARDDAV_SYNC_MS * 1.09);
  });

  it('after a restart, spreads the accounts already due over START_SPREAD_MS', async () => {
    const id = await addAccount('ann', new Date(T0 - 2 * CARDDAV_SYNC_MS));
    const recent = await addAccount('bob', new Date(T0 - 60_000));
    const r = refresher({ random: () => 0.25 });
    await r.tick();
    expect(r.dueAt(id)).toBe(T0 + START_SPREAD_MS * 0.25);
    expect(r.dueAt(recent)).toBe(T0 - 60_000 + Math.round(CARDDAV_SYNC_MS * 0.95));
    expect(syncsOf()).toBe(0);
  });

  it('stops syncing an account once it is removed, even between the listing and the run', async () => {
    dav.addBook('Friends');
    const id = await addAccount();
    const r = refresher();
    await r.tick();
    await tables(pg.db).deleteFrom('carddav_accounts').where('id', '=', id).execute();
    clock += BACKOFF_MAX_MS;
    expect(await r.tick()).toEqual({ synced: 0, failed: 0 });
    expect(r.dueAt(id)).toBeUndefined();
    expect(syncsOf()).toBe(1);

    // Removed after the listing (while another account syncs): the run reads it again and skips it.
    const first = await addAccount('bob');
    const second = await addAccount('carl');
    const ran: string[] = [];
    const racing = refresher({
      sync: {
        isSyncing: () => false,
        syncAccount: async (a) => {
          ran.push(a.id);
          const other = a.id === first ? second : first;
          await tables(pg.db).deleteFrom('carddav_accounts').where('id', '=', other).execute();
          return { ok: true };
        },
      },
    });
    expect(await racing.tick()).toEqual({ synced: 1, failed: 0 });
    expect(ran).toHaveLength(1);
  });

  it('a sync the user asked for resets the schedule; a cleared error makes a failing account due now', async () => {
    dav.addBook('Friends');
    const id = await addAccount();
    const r = refresher();
    dav.state.failWith = 'Unauthorized';
    await r.tick();
    expect(r.dueAt(id)).toBe(T0 + 2 * CARDDAV_SYNC_MS);

    // The user enters the password again: the route clears last_error.
    clock = T0 + 60_000;
    await tables(pg.db).updateTable('carddav_accounts').set({ last_error: null }).execute();
    dav.state.failWith = null;
    expect(await r.tick()).toEqual({ synced: 1, failed: 0 });
    expect(r.dueAt(id)).toBe(clock + CARDDAV_SYNC_MS);

    // A manual sync later: the next scheduled one counts from it.
    clock = T0 + 5 * 60_000;
    // (last_sync_at is the database's clock, set by the route; any time after the scheduled run's will do.)
    const manual = new Date(clock + 4 * 60_000);
    await tables(pg.db).updateTable('carddav_accounts').set({ last_sync_at: manual }).execute();
    expect(await r.tick()).toEqual({ synced: 0, failed: 0 });
    expect(r.dueAt(id)).toBe(manual.getTime() + CARDDAV_SYNC_MS);
  });

  it('runs one scheduled sync at a time and skips an account the user is syncing', async () => {
    const ids = [await addAccount('a'), await addAccount('b'), await addAccount('c')];
    let inFlight = 0;
    let most = 0;
    const started: string[] = [];
    const fake = {
      isSyncing: (id: string) => id === ids[2],
      syncAccount: async (a: { id: string }): Promise<SyncOutcome> => {
        started.push(a.id);
        inFlight++;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight--;
        return { ok: true };
      },
    };
    const r = refresher({ sync: fake as unknown as CarddavRefresherDeps['sync'] });
    expect(await r.tick()).toEqual({ synced: 2, failed: 0 });
    expect(most).toBe(1);
    expect(started.sort()).toEqual([ids[0], ids[1]].sort());
  });

  it('does not double a tick, and starts nothing once stopped', async () => {
    await addAccount('a');
    await addAccount('b');
    let release: () => void = () => {};
    const calls: string[] = [];
    const fake = {
      isSyncing: () => false,
      syncAccount: async (a: { id: string }): Promise<SyncOutcome> => {
        calls.push(a.id);
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { ok: true };
      },
    };
    const r = refresher({ sync: fake as unknown as CarddavRefresherDeps['sync'] });
    const first = r.tick();
    expect(r.tick()).toBe(first);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    const stopped = r.stop();
    release();
    await stopped;
    expect(await first).toEqual({ synced: 1, failed: 0 });
    expect(calls).toHaveLength(1);
    expect(await r.tick()).toEqual({ synced: 0, failed: 0 });
  });
});
