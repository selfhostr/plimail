// The read indexes of migration 0012 are partial or on an expression: the planner uses them only while the
// queries keep the exact predicate and expression they were built for. Without sequential and bitmap scans,
// a query that can no longer use its index falls back to another one (or a disabled sequential scan), and
// the plan no longer names it. The thread page reads `is_starred`, which only that index carries, so an
// index-only scan of it is the cheapest path whenever its predicate holds.
import { folderCounts } from '@plimail/imap';
import { type RawBuilder, sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { categoryCountsQuery } from './lists.ts';
import { NOT_PLACEHOLDER } from './store.ts';

const ACC = '00000000-0000-4000-8000-0000000000a1';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
  const { rows } = await t.pool.query(
    "INSERT INTO users (username, password_hash) VALUES ('idx', 'x') RETURNING id",
  );
  await t.pool.query(
    "INSERT INTO email_accounts (id, user_id, name, email_address) VALUES ($1, $2, 'w', 'w@example.test')",
    [ACC, rows[0].id],
  );
  await t.pool.query(
    `INSERT INTO messages (account_id, uid, folder, message_id, subject, date, is_read)
     SELECT $1, g, 'INBOX', '<' || g || '@Example.TEST>', 's' || g, now() - g * interval '1 hour', g % 10 <> 0
     FROM generate_series(1, 1000) g`,
    [ACC],
  );
  // Unread mail in another folder, as in a real mailbox: on PostgreSQL (not PGlite) the old
  // idx_messages_read (is_read alone) is otherwise as cheap as the folder's partial index. The sizes keep
  // every other path (idx_messages_read: 5100 unread rows; idx_messages_list: about 500 rows walked for 50
  // unread ones) far dearer than the partial index (100 rows), so the plan does not hinge on a close cost.
  await t.pool.query(
    `INSERT INTO messages (account_id, uid, folder, message_id, subject, date, is_read)
     SELECT $1, g, 'Archive', '<a' || g || '@Example.TEST>', 'a' || g, now() - g * interval '1 hour', false
     FROM generate_series(1, 5000) g`,
    [ACC],
  );
  // Statistics and the visibility map are what the planner reads: build them now rather than leave them to
  // autovacuum. Under 30000 rows, ANALYZE reads the whole table instead of a random sample, so the
  // statistics, and with them the plans, are the same on every run.
  await t.pool.query('VACUUM ANALYZE messages');
});
afterAll(() => t.close());

/** The plan of `query` without sequential and bitmap scans. */
async function planOf(query: RawBuilder<unknown>): Promise<string> {
  // One pinned connection with session settings (PGlite ignores SET LOCAL through the dialect).
  return t.db.connection().execute(async (conn) => {
    const off = ['enable_seqscan', 'enable_bitmapscan'];
    try {
      for (const name of off) await sql`SELECT set_config(${name}, 'off', false)`.execute(conn);
      const { rows } = await sql<{ 'QUERY PLAN': string }>`EXPLAIN ${query}`.execute(conn);
      return rows.map((r) => r['QUERY PLAN']).join('\n');
    } finally {
      for (const name of off) await sql`SELECT set_config(${name}, 'on', false)`.execute(conn);
    }
  });
}

describe('idx_messages_thread_page', () => {
  // The grouping step of threadedPage (mail/lists.ts): the conditions listMessages builds for one folder.
  const page = (unread: boolean) => sql`
    SELECT m.thread_key, count(*) FILTER (WHERE m.is_starred)::int AS starred, max(m.date) AS last_date
    FROM messages m
    WHERE m.is_deleted = false AND m.account_id = ${ACC} AND m.folder = ${'INBOX'}
      ${unread ? sql`AND m.is_read = false` : sql``} AND ${NOT_PLACEHOLDER}
    GROUP BY m.thread_key`;

  it('serves the grouping of a threaded list from the index alone', async () => {
    expect(await planOf(page(false))).toMatch(/Index Only Scan using idx_messages_thread_page/);
  });

  it('and with the unread filter', async () => {
    expect(await planOf(page(true))).toMatch(/Index Only Scan using idx_messages_thread_page/);
  });
});

describe('idx_messages_list_unread', () => {
  // The flat unread list (mail/lists.ts, unreadOnly): its filter must imply the index predicate
  // `is_deleted = false AND is_read = false`; `coalesce(is_read, false) = false` did not, and the planner
  // walked idx_messages_list and filtered every read message instead.
  it('serves the flat unread list of one folder', async () => {
    const plan = await planOf(sql`
      SELECT m.id FROM messages m
      WHERE m.is_deleted = false AND m.account_id = ${ACC} AND m.folder = ${'INBOX'} AND m.is_read = false
        AND ${NOT_PLACEHOLDER}
      ORDER BY m.date DESC NULLS FIRST, m.id
      LIMIT 50`);
    expect(plan).toMatch(/idx_messages_list_unread/);
  });

  it('answers the unread count of a folder at the end of a sync, for one folder and for a whole account', async () => {
    const one = folderCounts(sql`${ACC}`, sql`${'INBOX'}`);
    expect(await planOf(sql`SELECT ${one.unread_count}`)).toMatch(/idx_messages_list_unread/);
    const all = folderCounts(sql`f.account_id`, sql`f.path`);
    expect(await planOf(sql`SELECT ${all.unread_count} FROM folders f`)).toMatch(/idx_messages_list_unread/);
  });

  it('counts what the lists show: not the rows marked deleted, nor an unknown read state', async () => {
    const add = (uid: number, deleted: boolean, read: boolean | null) =>
      t.pool.query(
        `INSERT INTO messages (account_id, uid, folder, message_id, is_deleted, is_read)
         VALUES ($1, $2, 'Counted', $3, $4, $5)`,
        [ACC, uid, `<c${uid}@example.test>`, deleted, read],
      );
    await add(1, false, false);
    await add(2, false, true);
    await add(3, true, false);
    await add(4, false, null);
    const c = folderCounts(sql`${ACC}`, sql`${'Counted'}`);
    const { rows } = await sql<Record<string, unknown>>`
      SELECT ${c.total_count}::int AS total, ${c.unread_count}::int AS unread`.execute(t.db);
    expect(rows).toEqual([{ total: 3, unread: 1 }]);
  });
});

describe('idx_messages_account_message_id_lower', () => {
  it('answers the case-insensitive pass of mail.messageByMessageId', async () => {
    const plan = await planOf(sql`
      SELECT m.id FROM messages m
      WHERE m.account_id = ${ACC} AND lower(m.message_id) = ANY(${['<1@example.test>']}::text[])`);
    expect(plan).toMatch(/idx_messages_account_message_id_lower/);
  });
});

describe('idx_messages_inbox_category_counts', () => {
  // The category badges (mail/lists.ts categoryCounts): INBOX rows only, so the count must not read the other
  // folders. It was a scan of the whole table: `coalesce(is_deleted, false)` implies no partial index.
  it('answers the category badges from the index alone', async () => {
    const plan = await planOf(categoryCountsQuery([ACC]));
    expect(plan).toMatch(/Index Only Scan using idx_messages_inbox_category_counts/);
  });
});
