// Contact search over the jsonb `emails` and `phones` (migration 0021): same answers as the EXISTS it replaced,
// and every branch of the search is indexable.
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { listContacts } from './store.ts';

let t: TestDb;
let user = '';
const find = async (q: string) =>
  (await listContacts(t.db, user, { q, limit: 50, offset: 0, isAuto: null })).contacts
    .map((c) => c.uid)
    .sort();

beforeAll(async () => {
  t = await createTestDb();
  user = (await t.pool.query("INSERT INTO users (username, password_hash) VALUES ('c', 'x') RETURNING id"))
    .rows[0].id;
  const book = (await t.pool.query('INSERT INTO address_books (user_id) VALUES ($1) RETURNING id', [user]))
    .rows[0].id;
  const add = (uid: string, emails: unknown, phones: unknown) =>
    t.pool.query(
      `INSERT INTO contacts (address_book_id, user_id, uid, display_name, emails, phones) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)`,
      [book, user, uid, `Name ${uid}`, JSON.stringify(emails), JSON.stringify(phones)],
    );
  await add(
    'a',
    [{ value: 'Work.Mail@Example.org', type: 'work' }, { value: 'x@y.z' }],
    [{ value: '+41 79 555 01 01' }],
  );
  await add('b', [{ value: 'other@example.net' }], []);
  await add('c', { value: 'not-an-array@example.org' }, 'oops');
  await add('d', [{ value: null }, { type: 'value' }, 5], [{ value: '0791234567' }]);
});
afterAll(() => t.close());

describe('contact search in emails and phones', () => {
  it('finds a value anywhere in the array, ignoring case', async () => {
    expect(await find('work.mail@EXAMPLE')).toEqual(['a']);
    expect(await find('y.z')).toEqual(['a']);
    expect(await find('example.')).toEqual(['a', 'b']);
    expect(await find('555 01')).toEqual(['a']);
    expect(await find('1234567')).toEqual(['d']);
  });

  it('matches values only: not the keys, not a non-array', async () => {
    expect(await find('work')).toEqual(['a']);
    expect(await find('type')).toEqual([]);
    expect(await find('value')).toEqual([]);
    expect(await find('not-an-array')).toEqual([]);
    expect(await find('oops')).toEqual([]);
  });

  it('can use an index for the search of every field', async () => {
    const plan = await t.db.connection().execute(async (conn) => {
      await sql`SELECT set_config('enable_seqscan', 'off', false)`.execute(conn);
      try {
        const { rows } = await sql<{ 'QUERY PLAN': string }>`EXPLAIN SELECT id FROM contacts c WHERE (
          c.display_name ILIKE ${'%q%'} OR c.primary_email ILIKE ${'%q%'} OR c.organization ILIKE ${'%q%'}
          OR public.plimail_json_values(c.emails) ILIKE ${'%q%'} OR public.plimail_json_values(c.phones) ILIKE ${'%q%'})`.execute(
          conn,
        );
        return rows.map((r) => r['QUERY PLAN']).join('\n');
      } finally {
        await sql`SELECT set_config('enable_seqscan', 'on', false)`.execute(conn);
      }
    });
    expect(plan).toMatch(/contacts_emails_values_trgm/);
    expect(plan).toMatch(/contacts_phones_values_trgm/);
  });
});
