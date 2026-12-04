// sync.changes for the kinds of migration 0061_sync_more_kinds (specs/api/sync.md#syncchanges): calendars,
// events, address books and contacts. PGlite, or a Postgres with PLIMAIL_TEST_DATABASE_URL. Responses are
// checked against the contract (validateResponses).
import type { SyncChange } from '@plimail/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INVALID_SUMMARY, summaryOf } from '../addressBooks/store.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import { expireAddressProofs } from './changes.ts';

type Body = { reset: boolean; cursor: string; hasMore: boolean; pending: boolean; changes: SyncChange[] };

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
beforeAll(async () => {
  t = await createTestDb();
  deps = createTestDeps({}, t.db);
  app = createTestApp(deps).app;
});
afterAll(async () => {
  await t?.close();
});

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;
const one = async (text: string, values: unknown[] = []) => (await q(text, values))[0].id as string;

let n = 0;
async function user() {
  const userId = await one('INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id', [
    `sync-more-${++n}-${Date.now()}`,
    'x',
  ]);
  deps.users.add(userId);
  return { userId, cookie: await loginCookie(deps, { userId }) };
}

async function calendarSetup(userId: string) {
  const accountId = await one(
    `INSERT INTO caldav_accounts (user_id, name, server_url, username, password)
     VALUES ($1, 'Cal', 'https://dav.example.org/', 'me', 'enc') RETURNING id`,
    [userId],
  );
  const calendarId = await one(
    `INSERT INTO calendars (account_id, user_id, url, name, server_color)
     VALUES ($1, $2, '/cal/home/', 'Home', '#112233') RETURNING id`,
    [accountId, userId],
  );
  return { accountId, calendarId };
}

const ICAL = (summary: string) =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:ev-1\r\nDTSTART:20261210T090000Z\r\nDTEND:20261210T100000Z\r\nSUMMARY:${summary}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;

async function event(userId: string, calendarId: string, summary = 'Standup') {
  return one(
    `INSERT INTO calendar_events (calendar_id, user_id, href, etag, uid, ical, range_start, range_end)
     VALUES ($1, $2, '/cal/home/' || gen_random_uuid() || '.ics', '"e1"', 'ev-1', $3,
       '2026-12-10T09:00:00Z', '2026-12-10T10:00:00Z') RETURNING id`,
    [calendarId, userId, ICAL(summary)],
  );
}

const VCARD = (fn: string) =>
  `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:card-${fn}\r\nFN:${fn}\r\nEMAIL:${fn.toLowerCase()}@example.org\r\nEND:VCARD\r\n`;

async function bookSetup(userId: string) {
  const accountId = await one(
    `INSERT INTO carddav_accounts (user_id, name, server_url, username, password)
     VALUES ($1, 'Cards', 'https://dav.example.org/', 'me-' || gen_random_uuid(), 'enc') RETURNING id`,
    [userId],
  );
  const bookId = await one(
    `INSERT INTO carddav_books (account_id, user_id, url, name) VALUES ($1, $2, '/ab/', 'Friends') RETURNING id`,
    [accountId, userId],
  );
  return { accountId, bookId };
}

async function card(userId: string, bookId: string, fn: string) {
  return one(
    `INSERT INTO carddav_cards (book_id, user_id, href, href_key, etag, vcard, summary)
     VALUES ($1, $2, $3, $3, '"c1"', $4, $5) RETURNING id`,
    [bookId, userId, `/ab/${fn}.vcf`, VCARD(fn), JSON.stringify(summaryOf(VCARD(fn)))],
  );
}

async function contact(userId: string, name: string) {
  const book = await one('INSERT INTO address_books (user_id) VALUES ($1) RETURNING id', [userId]);
  return one(
    `INSERT INTO contacts (address_book_id, user_id, uid, display_name, primary_email, emails)
     VALUES ($1, $2, gen_random_uuid()::text, $3, $4, $5) RETURNING id`,
    [
      book,
      userId,
      name,
      `${name.toLowerCase()}@example.org`,
      JSON.stringify([{ value: `${name}@example.org` }]),
    ],
  );
}

async function changes(cookie: string, cursor?: string) {
  const qs = new URLSearchParams();
  if (cursor !== undefined) qs.set('cursor', cursor);
  qs.set('limit', '500');
  const res = await app.request(`/api/sync/changes?${qs}`, { headers: { cookie } });
  expect(res.status).toBe(200);
  return (await res.json()) as Body;
}

/** Until every transaction that started before now has ended (another client of a shared Postgres). */
async function settle() {
  const [{ x }] = await q('SELECT pg_current_xact_id()::text AS x');
  for (let i = 0; i < 3000; i++) {
    const [{ ok }] = await q('SELECT pg_snapshot_xmin(pg_current_snapshot()) > $1::xid8 AS ok', [x]);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('a transaction of another client stayed open for 60 s');
}

async function drain(cookie: string, cursor: string) {
  await settle();
  const all: SyncChange[] = [];
  for (;;) {
    const body = await changes(cookie, cursor);
    expect(body.reset).toBe(false);
    all.push(...body.changes);
    cursor = body.cursor;
    if (!body.hasMore) return { changes: all, cursor };
  }
}

const start = async (cookie: string) => {
  await settle();
  return (await changes(cookie)).cursor;
};

const summary = (cs: SyncChange[]) => cs.map((c) => [c.kind, c.op, c.id]);

describe('sync.changes: calendars and events', { timeout: 180_000 }, () => {
  it('a calendar comes as calendar.listCalendars shows it; CalDAV bookkeeping is no change', async () => {
    const u = await user();
    const cursor = await start(u.cookie);
    const { accountId, calendarId } = await calendarSetup(u.userId);
    let r = await drain(u.cookie, cursor);
    expect(r.changes).toMatchObject([
      {
        kind: 'calendar',
        op: 'upsert',
        id: calendarId,
        payload: {
          id: calendarId,
          accountId,
          accountName: 'Cal',
          name: 'Home',
          color: '#112233',
          ignored: false,
        },
      },
    ]);
    await q("UPDATE calendars SET ctag = 'x2', url = '/cal/home2/' WHERE id = $1", [calendarId]);
    await q("UPDATE caldav_accounts SET last_sync_at = NOW(), last_error = 'boom' WHERE id = $1", [
      accountId,
    ]);
    r = await drain(u.cookie, r.cursor);
    expect(r.changes).toEqual([]);
    await q("UPDATE calendars SET visible = false, display_name = 'Mine' WHERE id = $1", [calendarId]);
    await q("UPDATE caldav_accounts SET name = 'Work cal' WHERE id = $1", [accountId]);
    r = await drain(u.cookie, r.cursor);
    expect(r.changes).toMatchObject([
      { kind: 'calendar', payload: { visible: false, name: 'Mine', accountName: 'Work cal' } },
    ]);
  });

  it('an event comes as its stored resource; a rewrite of the same resource is no change; a delete is one', async () => {
    const u = await user();
    const { calendarId } = await calendarSetup(u.userId);
    let cursor = (await drain(u.cookie, await start(u.cookie))).cursor;
    const id = await event(u.userId, calendarId);
    let r = await drain(u.cookie, cursor);
    expect(r.changes).toMatchObject([
      {
        kind: 'event',
        op: 'upsert',
        id,
        payload: {
          id,
          calendarId,
          uid: 'ev-1',
          etag: '"e1"',
          ical: ICAL('Standup'),
          rangeStart: '2026-12-10T09:00:00.000Z',
          rangeEnd: '2026-12-10T10:00:00.000Z',
        },
      },
    ]);
    cursor = r.cursor;
    // A CalDAV sync upserting what the server still holds only moves updated_at.
    await q('UPDATE calendar_events SET updated_at = NOW() WHERE id = $1', [id]);
    expect((await drain(u.cookie, cursor)).changes).toEqual([]);
    await q(`UPDATE calendar_events SET ical = $2, etag = '"e2"' WHERE id = $1`, [id, ICAL('Retro')]);
    r = await drain(u.cookie, cursor);
    expect(r.changes).toMatchObject([
      { kind: 'event', op: 'upsert', payload: { etag: '"e2"', ical: ICAL('Retro') } },
    ]);
    await q('DELETE FROM calendar_events WHERE id = $1', [id]);
    expect(summary((await drain(u.cookie, r.cursor)).changes)).toEqual([['event', 'delete', id]]);
  });

  it('a calendar deleted with its account is one delete, its events go with it', async () => {
    const u = await user();
    const { accountId, calendarId } = await calendarSetup(u.userId);
    await event(u.userId, calendarId);
    await event(u.userId, calendarId, 'Other');
    const cursor = (await drain(u.cookie, await start(u.cookie))).cursor;
    await q('DELETE FROM caldav_accounts WHERE id = $1', [accountId]);
    expect(summary((await drain(u.cookie, cursor)).changes)).toEqual([['calendar', 'delete', calendarId]]);
  });
});

describe('sync.changes: address books and contacts', { timeout: 180_000 }, () => {
  it('a card comes as addressBooks.listContacts lists it, and its book again with the new count', async () => {
    const u = await user();
    const cursor = await start(u.cookie);
    const { accountId, bookId } = await bookSetup(u.userId);
    const ann = await card(u.userId, bookId, 'Ann');
    let r = await drain(u.cookie, cursor);
    expect(r.changes.find((c) => c.kind === 'contact')).toMatchObject({
      op: 'upsert',
      id: ann,
      payload: {
        id: ann,
        bookId,
        formattedName: 'Ann',
        emails: [{ value: 'ann@example.org' }],
        hasPhoto: false,
      },
    });
    expect(r.changes.find((c) => c.kind === 'addressBook')).toMatchObject({
      op: 'upsert',
      id: bookId,
      payload: {
        id: bookId,
        accountId,
        accountName: 'Cards',
        name: 'Friends',
        contactCount: 1,
        readOnly: false,
      },
    });
    // The same card written back by a sync (same etag and summary) is no change; the CardDAV state is none.
    await q('UPDATE carddav_cards SET vcard = vcard WHERE id = $1', [ann]);
    await q(`UPDATE carddav_books SET sync_state = '{"token":"t2"}' WHERE id = $1`, [bookId]);
    await q('UPDATE carddav_accounts SET last_sync_at = NOW() WHERE id = $1', [accountId]);
    r = await drain(u.cookie, r.cursor);
    expect(r.changes).toEqual([]);
    // Unreadable now: no longer listed, so a delete, and the count drops.
    await q('UPDATE carddav_cards SET summary = $2 WHERE id = $1', [ann, JSON.stringify(INVALID_SUMMARY)]);
    r = await drain(u.cookie, r.cursor);
    expect(r.changes).toMatchObject([
      { kind: 'contact', op: 'delete', id: ann },
      { kind: 'addressBook', op: 'upsert', payload: { contactCount: 0 } },
    ]);
    await q("UPDATE carddav_accounts SET name = 'Renamed' WHERE id = $1", [accountId]);
    r = await drain(u.cookie, r.cursor);
    expect(r.changes).toMatchObject([{ kind: 'addressBook', payload: { accountName: 'Renamed' } }]);
    await q('DELETE FROM carddav_accounts WHERE id = $1', [accountId]);
    expect(summary((await drain(u.cookie, r.cursor)).changes)).toEqual([['addressBook', 'delete', bookId]]);
  });

  it("a server contact comes as a contacts.list row; a delete is one; another user's never shows", async () => {
    const u = await user();
    const other = await user();
    const otherStart = await start(other.cookie);
    let cursor = await start(u.cookie);
    const id = await contact(u.userId, 'Zoe');
    let r = await drain(u.cookie, cursor);
    expect(r.changes).toMatchObject([
      {
        kind: 'contact',
        op: 'upsert',
        id,
        payload: {
          id,
          display_name: 'Zoe',
          primary_email: 'zoe@example.org',
          is_auto: false,
          has_contact_photo: false,
        },
      },
    ]);
    cursor = r.cursor;
    // A vCard rewrite (not in the payload) alone is no change; `updated_at` is in the payload, so it is one.
    await q("UPDATE contacts SET vcard = 'BEGIN:VCARD' WHERE id = $1", [id]);
    expect((await drain(u.cookie, cursor)).changes).toEqual([]);
    await q("UPDATE contacts SET updated_at = NOW() + interval '1 second' WHERE id = $1", [id]);
    r = await drain(u.cookie, cursor);
    expect(r.changes).toMatchObject([{ kind: 'contact', id, op: 'upsert' }]);
    cursor = r.cursor;
    await q("UPDATE contacts SET photo_data = 'data:image/png;base64,AAAA', send_count = 3 WHERE id = $1", [
      id,
    ]);
    r = await drain(u.cookie, cursor);
    expect(r.changes).toMatchObject([
      { kind: 'contact', payload: { has_contact_photo: true, send_count: 3 } },
    ]);
    await q('DELETE FROM contacts WHERE id = $1', [id]);
    expect(summary((await drain(u.cookie, r.cursor)).changes)).toEqual([['contact', 'delete', id]]);
    expect(JSON.stringify((await drain(other.cookie, otherStart)).changes)).not.toContain(id);
  });

  it('a deleted user takes every kind along', async () => {
    const u = await user();
    const { calendarId } = await calendarSetup(u.userId);
    await event(u.userId, calendarId);
    const { bookId } = await bookSetup(u.userId);
    await card(u.userId, bookId, 'Bo');
    await contact(u.userId, 'Cy');
    expect((await q('SELECT 1 FROM sync_changes WHERE user_id = $1', [u.userId])).length).toBeGreaterThan(0);
    await q('DELETE FROM users WHERE id = $1', [u.userId]);
    expect(await q('SELECT 1 FROM sync_changes WHERE user_id = $1', [u.userId])).toHaveLength(0);
  });
});

describe('sync.changes: verified of an account', { timeout: 180_000 }, () => {
  it('follows its address proof: made, address changed, expired; a code sent or tried alone is no change', async () => {
    const u = await user();
    const accountId = await one(
      "INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'W', 'w@example.org') RETURNING id",
      [u.userId],
    );
    let cursor = (await drain(u.cookie, await start(u.cookie))).cursor;
    // A code sent: no proof yet.
    await q(
      `INSERT INTO email_account_verifications (account_id, user_id, address, account_email, code_hash, code_expires_at)
       VALUES ($1, $2, 'w@example.org', 'w@example.org', 'h', NOW() + interval '1 hour')`,
      [accountId, u.userId],
    );
    await q('UPDATE email_account_verifications SET attempts = attempts + 1 WHERE account_id = $1', [
      accountId,
    ]);
    let r = await drain(u.cookie, cursor);
    expect(r.changes).toEqual([]);
    await q(
      'UPDATE email_account_verifications SET verified_at = NOW(), code_hash = NULL WHERE account_id = $1',
      [accountId],
    );
    r = await drain(u.cookie, r.cursor);
    expect(r.changes).toMatchObject([
      { kind: 'account', op: 'upsert', id: accountId, payload: { verified: true } },
    ]);
    await q("UPDATE email_accounts SET email_address = 'other@example.org' WHERE id = $1", [accountId]);
    r = await drain(u.cookie, r.cursor);
    expect(r.changes).toMatchObject([{ kind: 'account', payload: { verified: false } }]);
    await q("UPDATE email_accounts SET email_address = 'w@example.org' WHERE id = $1", [accountId]);
    cursor = (await drain(u.cookie, r.cursor)).cursor;
    // A year later the proof lapses with no write: the hourly check sends the account again.
    await q(
      "UPDATE email_account_verifications SET verified_at = NOW() - interval '366 days' WHERE account_id = $1",
      [accountId],
    );
    cursor = (await drain(u.cookie, cursor)).cursor;
    expect(await expireAddressProofs(t.db, new Date(Date.now() - 3 * 86_400_000))).toBeGreaterThanOrEqual(1);
    expect(await expireAddressProofs(t.db, new Date())).toBe(0);
    r = await drain(u.cookie, cursor);
    expect(r.changes).toMatchObject([{ kind: 'account', id: accountId, payload: { verified: false } }]);
    await q('DELETE FROM email_account_verifications WHERE account_id = $1', [accountId]);
    expect((await drain(u.cookie, r.cursor)).changes).toMatchObject([{ kind: 'account', id: accountId }]);
  });
});
