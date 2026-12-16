// The periodic CardDAV sync (src/addressBooks/refresher.ts) against the lab's Radicale (port 5232) and
// Postgres, with the real client and pinned-IP transport: a card another client writes on the server shows up
// in Plimail once the interval has passed, with no sync asked for, and a wrong password backs off. Works in a
// collection of its own under the lab login u3. Without PLIMAIL_TEST_DATABASE_URL it is skipped.
import { randomUUID } from 'node:crypto';
import { CarddavClient, emptyContact, serializeVCard } from '@plimail/carddav';
import { encrypt } from '@plimail/core';
import { TasksClient } from '@plimail/tasks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveHostSystem } from '../src/accounts/deps.ts';
import { CARDDAV_SYNC_MS, CarddavRefresher } from '../src/addressBooks/refresher.ts';
import { tables } from '../src/addressBooks/store.ts';
import { carddavTransport } from '../src/addressBooks/transport.ts';
import { addUser } from '../src/calendar/testDb.ts';
import { listDavAccounts } from '../src/davHealth.ts';
import { davHealth } from '../src/health.ts';
import { addressBookRuntime } from '../src/routes/addressBooks.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import { createTestDeps } from '../src/testing.ts';

const SERVER = process.env.PLIMAIL_TEST_CARDDAV_URL ?? 'http://127.0.0.1:5232/';
const USER = 'u3';
const PASSWORD = 'test';
const AUTH = `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}`;
const run = randomUUID().slice(0, 8);
const bookUrl = new URL(`/${USER}/refresh-${run}/`, SERVER).href;
const url = testDatabaseUrl();

async function dav(method: string, target: string, body?: string, type = 'application/xml') {
  const res = await fetch(target, { method, headers: { Authorization: AUTH, 'Content-Type': type }, body });
  await res.arrayBuffer();
  return res.status;
}

describe.skipIf(!url)('periodic CardDAV sync against Radicale', () => {
  let t: TestDb;
  let refresher: CarddavRefresher;
  let clock = Date.now();
  let goodId: string;
  let badId: string;

  const hrefs = async () =>
    (
      await tables(t.db)
        .selectFrom('carddav_cards as c')
        .innerJoin('carddav_books as b', 'b.id', 'c.book_id')
        .select('c.href')
        .where('b.url', '=', bookUrl)
        .orderBy('c.href')
        .execute()
    ).map((r) => r.href);

  beforeAll(async () => {
    const made = await dav(
      'MKCOL',
      bookUrl,
      `<?xml version="1.0"?><d:mkcol xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav"><d:set><d:prop><d:resourcetype><d:collection/><c:addressbook/></d:resourcetype><d:displayname>Refresh ${run}</d:displayname></d:prop></d:set></d:mkcol>`,
    );
    if (made !== 201) throw new Error(`MKCOL ${bookUrl}: ${made}, is the lab Radicale up (pnpm lab:up)?`);
    t = await createTestDb();
    const deps = createTestDeps();
    deps.db = t.db;
    deps.calendar.privateHosts.allowed = true;
    deps.remoteDav = {
      carddav: new CarddavClient(carddavTransport(resolveHostSystem, async () => true)),
      tasks: new TasksClient(deps.calendar.transport),
    };
    const userId = await addUser(t.db);
    const account = (username: string, password: string) =>
      tables(t.db)
        .insertInto('carddav_accounts')
        .values({
          user_id: userId,
          name: 'Lab',
          server_url: SERVER,
          username,
          password: encrypt(password, deps.calendar.encryptionKey) as string,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
    goodId = (await account(USER, PASSWORD)).id;
    badId = (await account('u4', 'wrong-password')).id;
    refresher = new CarddavRefresher({
      db: t.db,
      sync: addressBookRuntime(deps).sync,
      log: deps.log,
      now: () => clock,
      random: () => 0.5,
    });
  });

  afterAll(async () => {
    await refresher?.stop();
    await dav('DELETE', bookUrl).catch(() => {});
    await t?.close();
  });

  it('picks up what another client wrote, once the interval has passed', async () => {
    expect(await refresher.tick()).toEqual({ synced: 1, failed: 1 });
    expect(await hrefs()).toEqual([]);

    const uid = `ext-${run}`;
    const card = new URL(`${uid}.vcf`, bookUrl).href;
    const put = await dav(
      'PUT',
      card,
      serializeVCard({ ...emptyContact(uid), formattedName: 'Other Client' }),
      'text/vcard',
    );
    expect(put).toBe(201);
    // Not due yet: nothing is asked of the server.
    expect(await refresher.tick()).toEqual({ synced: 0, failed: 0 });
    expect(await hrefs()).toEqual([]);

    clock += CARDDAV_SYNC_MS;
    expect(await refresher.tick()).toEqual({ synced: 1, failed: 0 });
    expect((await hrefs()).map((h) => new URL(h, bookUrl).href)).toEqual([card]);

    // Removed on the server: gone at the next scheduled sync (sync-collection reports it).
    expect(await dav('DELETE', card)).toBe(200);
    clock += CARDDAV_SYNC_MS;
    await refresher.tick();
    expect(await hrefs()).toEqual([]);
  });

  it('backs a failing account off and reports both in the health check', async () => {
    // The wrong password keeps failing (it already did in the test above, as many times as its schedule
    // allowed): each failure in a row doubles the wait.
    const waits: number[] = [];
    for (let i = 0; i < 2; i++) {
      const due = refresher.dueAt(badId) as number;
      clock = due;
      expect((await refresher.tick()).failed).toBe(1);
      waits.push((refresher.dueAt(badId) as number) - due);
    }
    expect(waits[1]).toBe(2 * (waits[0] as number));
    expect(waits[0]).toBeGreaterThanOrEqual(2 * CARDDAV_SYNC_MS);

    const health = davHealth(await listDavAccounts(t.db), Date.now(), Date.now());
    expect(health.find((a) => a.accountId === goodId)?.problem).toBeUndefined();
    expect(health.find((a) => a.accountId === badId)?.problem).toMatch(/^error: /);
  });
});
