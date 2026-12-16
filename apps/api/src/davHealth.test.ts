import { afterAll, beforeAll, expect, it } from 'vitest';
import { CARDDAV_SYNC_MS } from './addressBooks/refresher.ts';
import { addUser, createPgliteDb, type PgliteDb } from './calendar/testDb.ts';
import { listDavAccounts } from './davHealth.ts';

let pg: PgliteDb;
beforeAll(async () => {
  pg = await createPgliteDb();
});
afterAll(() => pg.close());

it('lists the CardDAV and CalDAV accounts with their interval and last outcome', async () => {
  const userId = await addUser(pg.db);
  const synced = new Date('2026-12-16T10:00:00Z');
  await pg.pool.query(
    `INSERT INTO carddav_accounts (user_id, name, server_url, username, password, last_sync_at, last_error)
     VALUES ($1, 'c', 'https://dav.example.org/', 'ann', 'x', $2, 'Unauthorized')`,
    [userId, synced],
  );
  await pg.pool.query(
    `INSERT INTO caldav_accounts (user_id, name, server_url, username, password, interval_min)
     VALUES ($1, 'k', 'https://cal.example.org/', 'ann', 'x', 30)`,
    [userId],
  );
  const rows = await listDavAccounts(pg.db);
  expect(rows.map(({ accountId, ...r }) => r)).toEqual([
    {
      kind: 'carddav',
      intervalMs: CARDDAV_SYNC_MS,
      lastSyncAt: synced.toISOString(),
      lastError: 'Unauthorized',
    },
    { kind: 'caldav', intervalMs: 30 * 60_000, lastSyncAt: null, lastError: null },
  ]);
});
