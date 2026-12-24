import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { suggestContacts } from './search.ts';

let t: TestDb;
let userId = '';
beforeAll(async () => {
  t = await createTestDb();
  userId = (
    await t.pool.query(`INSERT INTO users (username, password_hash) VALUES ('sug', 'x') RETURNING id`)
  ).rows[0].id;
  const account = (
    await t.pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'S', 's@example.org') RETURNING id`,
      [userId],
    )
  ).rows[0].id;
  await t.pool.query(
    `WITH book AS (INSERT INTO address_books (user_id, name) VALUES ($1, 'B') RETURNING id)
     INSERT INTO contacts (address_book_id, user_id, uid, vcard, etag, display_name, primary_email)
     SELECT id, $1, gen_random_uuid(), '', 'e', 'Bob Known', 'bob@known.example' FROM book`,
    [userId],
  );
  await t.pool.query(
    `INSERT INTO messages (account_id, uid, folder, subject, from_name, from_email, date)
     VALUES ($1, 1, 'INBOX', 'x', 'Bob Sender', 'bob@sender.example', now())`,
    [account],
  );
});
afterAll(() => t?.close());

describe('suggestContacts', () => {
  it('answers with the address book alone when the search in the mail takes too long', async () => {
    const all = await suggestContacts(t.db, userId, 'bob');
    expect(all.map((c) => c.email)).toEqual(['bob@known.example', 'bob@sender.example']);
    let transactions = 0;
    const slow = new Proxy(t.db, {
      get(target, prop) {
        if (prop === 'transaction' && ++transactions === 1)
          return () => ({
            execute: async () => {
              throw Object.assign(new Error('canceling statement due to statement timeout'), {
                code: '57014',
              });
            },
          });
        const v = Reflect.get(target, prop, target);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    expect((await suggestContacts(slow, userId, 'bob')).map((c) => c.email)).toEqual(['bob@known.example']);
    expect(transactions).toBe(2);
    // the short timeout is of its transaction only
    const { rows } = await sql<{ v: string }>`SELECT current_setting('statement_timeout') AS v`.execute(t.db);
    expect(rows[0]?.v).not.toBe('3s');
  });
});
