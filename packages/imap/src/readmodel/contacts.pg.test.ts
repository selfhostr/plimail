import { createDb } from '@plimail/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { autoContactVCard, collectAutoContacts } from './contacts.ts';

const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

describe('autoContactVCard', () => {
  it('escapes and folds like the old vCard writer', () => {
    const card = autoContactVCard('u-1', 'Doe, Jane; CEO', 'jane@x.example');
    expect(card).toBe(
      'BEGIN:VCARD\r\nVERSION:3.0\r\nUID:u-1\r\nFN:Doe\\, Jane\\; CEO\r\nEMAIL;TYPE=OTHER:jane@x.example\r\nEND:VCARD\r\n',
    );
    const long = autoContactVCard('u', 'é'.repeat(60), 'a@b');
    for (const line of long.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
  });
});

describe.skipIf(!url)('auto-contacts (postgres)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let userId = '';
  let accountId = '';
  const contacts = async () =>
    (
      await pool.query(
        `SELECT c.display_name, c.primary_email, c.is_auto, c.emails, c.etag = md5(c.vcard) AS etag_ok
           FROM contacts c WHERE c.user_id = $1 ORDER BY c.primary_email`,
        [userId],
      )
    ).rows;
  const token = async () =>
    (
      await pool.query(`SELECT sync_token FROM address_books WHERE user_id = $1 AND name = 'Personal'`, [
        userId,
      ])
    ).rows[0]?.sync_token;

  beforeAll(async () => {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('contacts-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    userId = u.rows[0].id;
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 't', 't@e.test') RETURNING id`,
      [userId],
    );
    accountId = a.rows[0].id;
  });
  beforeEach(async () => {
    await pool.query('DELETE FROM contacts WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM address_books WHERE user_id = $1', [userId]);
  });
  afterAll(async () => {
    await pool.end();
  });

  it('adds new people, skips robots and bulk mail, and leaves existing contacts alone', async () => {
    const book = await pool.query(
      `INSERT INTO address_books (user_id, name) VALUES ($1, 'Personal') RETURNING id`,
      [userId],
    );
    await pool.query(
      `INSERT INTO contacts (address_book_id, user_id, uid, display_name, primary_email)
       VALUES ($1, $2, 'manual', 'Robert', 'bob@p.example')`,
      [book.rows[0].id, userId],
    );
    const before = await token();

    const added = await collectAutoContacts(db, accountId, [
      { fromEmail: 'Anna@P.example', fromName: ' Anna ', isBulk: false },
      { fromEmail: 'anna@p.example', fromName: 'Other', isBulk: false },
      { fromEmail: 'bob@p.example', fromName: 'Bob', isBulk: false },
      { fromEmail: 'carol@p.example', fromName: '', isBulk: null },
      { fromEmail: 'news@list.example', fromName: 'News', isBulk: true },
      { fromEmail: 'no-reply@shop.example', fromName: 'Shop', isBulk: false },
      { fromEmail: 'notifications@github.example', fromName: 'GH', isBulk: false },
      { fromEmail: 'bounces-123@mail.example', fromName: 'B', isBulk: false },
      { fromEmail: '', fromName: 'Nobody', isBulk: false },
    ]);
    expect(added).toBe(2);
    expect(await contacts()).toEqual([
      {
        display_name: 'Anna',
        primary_email: 'anna@p.example',
        is_auto: true,
        emails: [{ value: 'anna@p.example', type: 'other', primary: true }],
        etag_ok: true,
      },
      { display_name: 'Robert', primary_email: 'bob@p.example', is_auto: false, emails: [], etag_ok: null },
      {
        display_name: 'carol@p.example',
        primary_email: 'carol@p.example',
        is_auto: true,
        emails: [{ value: 'carol@p.example', type: 'other', primary: true }],
        etag_ok: true,
      },
    ]);
    const after = await token();
    expect(after).not.toBe(before);

    expect(
      await collectAutoContacts(db, accountId, [
        { fromEmail: 'anna@p.example', fromName: 'A', isBulk: false },
      ]),
    ).toBe(0);
    expect(await token()).toBe(after);
  });

  it('creates the Personal book when the user has none', async () => {
    expect(
      await collectAutoContacts(db, accountId, [
        { fromEmail: 'dan@p.example', fromName: 'Dan', isBulk: false },
      ]),
    ).toBe(1);
    expect(await token()).toBeTruthy();
  });
});
