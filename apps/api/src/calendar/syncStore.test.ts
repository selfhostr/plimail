// The Kysely store of the CalDAV sync against the real schema (PGlite, or the lab Postgres): the guards of
// `upsertEvents` that the in-memory store of caldavSync.test.ts only imitates.
import type { CalendarRow, StoredEvent } from '@plimail/calendar';
import { kyselySyncStore } from '@plimail/calendar';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addUser, createPgliteDb, type PgliteDb } from './testDb.ts';

describe('kyselySyncStore.upsertEvents', () => {
  let pg: PgliteDb;
  let calendar: CalendarRow;
  let userId: string;
  const ev = (n: number, extra: Partial<StoredEvent> = {}): StoredEvent => ({
    href: `https://dav.example.org/e${n}.ics`,
    etag: `"e${n}"`,
    uid: `uid${n}`,
    ical: `BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n`,
    rangeStart: new Date('2030-01-01T10:00:00Z'),
    rangeEnd: n % 2 ? new Date('2030-01-01T11:00:00Z') : null,
    ...extra,
  });
  const rows = async () =>
    (
      await pg.pool.query(
        'SELECT href, etag, uid, range_start, range_end FROM calendar_events WHERE calendar_id = $1 ORDER BY href',
        [calendar.id],
      )
    ).rows;

  beforeAll(async () => {
    pg = await createPgliteDb();
    userId = await addUser(pg.db);
    const acc = await pg.db
      .insertInto('caldav_accounts')
      .values({
        user_id: userId,
        name: 'a',
        server_url: 'https://dav.example.org',
        username: 'u',
        password: 'x',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    calendar = (await pg.db
      .insertInto('calendars')
      .values({ account_id: acc.id, user_id: userId, url: 'https://dav.example.org/c', name: 'C' })
      .returning(['id', 'user_id', 'url', 'name', 'display_name', 'ctag', 'ignored'])
      .executeTakeFirstOrThrow()) as CalendarRow;
  });
  afterAll(() => pg.close());

  it('writes many events in one statement, nulls included, and updates them in place', async () => {
    const store = kyselySyncStore(pg.db);
    const started = new Date(Date.now() - 60_000);
    await store.upsertEvents(calendar, [ev(1), ev(2), ev(3, { etag: null, uid: null })], started);
    expect(await rows()).toMatchObject([
      { etag: '"e1"', uid: 'uid1', range_end: new Date('2030-01-01T11:00:00Z') },
      { etag: '"e2"', uid: 'uid2', range_end: null },
      { etag: null, uid: null },
    ]);
    // A later sync (a later start) takes the new version of a row
    await store.upsertEvents(calendar, [ev(1, { etag: '"e1b"' })], new Date());
    expect((await rows())[0]).toMatchObject({ etag: '"e1b"' });
    expect(await rows()).toHaveLength(3);
  });

  it('leaves a row alone that was written after this sync started, and writes nothing into an ignored calendar', async () => {
    const store = kyselySyncStore(pg.db);
    await store.upsertEvents(calendar, [ev(1, { etag: '"stale"' })], new Date(Date.now() - 3_600_000));
    expect((await rows())[0]).toMatchObject({ etag: '"e1b"' });
    await pg.db.updateTable('calendars').set({ ignored: true }).where('id', '=', calendar.id).execute();
    await store.upsertEvents(calendar, [ev(9)], new Date());
    expect(await rows()).toHaveLength(3);
    await store.upsertEvents(calendar, [], new Date());
  });
});
