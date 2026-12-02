// scripts/backfill-is-deleted.sql against a concurrent soft delete by the old backend, on the lab Postgres.
// Under READ COMMITTED the batch's subquery picks a NULL row, then the UPDATE waits for that row's lock; if
// the other transaction sets is_deleted = true meanwhile, only the outer condition is re-checked, so without
// `AND is_deleted IS NULL` there the delete is rewritten to false. Needs a server (the lab Postgres, 5433).
import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';

const url = testDatabaseUrl();
const script = readFileSync(new URL('../scripts/backfill-is-deleted.sql', import.meta.url), 'utf8');
/** The batch UPDATE as written in the script (one statement, run here without the DO loop). */
const batch = /UPDATE messages SET is_deleted = false[\s\S]*?;/.exec(script)?.[0] ?? '';

const U = '00000000-0000-0000-0000-000000000001';
const ACC = '00000000-0000-0000-0000-0000000000aa';

describe.skipIf(!url)('backfill-is-deleted.sql (postgres)', () => {
  let t: TestDb | undefined;
  afterAll(() => t?.close());

  it('keeps a soft delete committed between the subquery and the row lock', async () => {
    expect(batch).toContain('LIMIT 10000');
    t = await createTestDb({ backend: 'postgres' });
    const { pool } = t;
    await pool.query('ALTER TABLE messages ALTER COLUMN is_deleted DROP NOT NULL');
    await pool.query("INSERT INTO users (id, username) VALUES ($1,'u1')", [U]);
    await pool.query(
      "INSERT INTO email_accounts (id, user_id, name, email_address) VALUES ($1,$2,'A','a@x.org')",
      [ACC, U],
    );
    for (const uid of [1, 2, 3]) {
      await pool.query(
        "INSERT INTO messages (account_id, uid, folder, message_id, is_deleted) VALUES ($1,$2,'INBOX',$3,NULL)",
        [ACC, uid, `<m${uid}@x>`],
      );
    }

    const pg = pool as unknown as { connect(): Promise<any> };
    const old = await pg.connect(); // the old backend: soft delete, not committed yet
    const migrator = await pg.connect(); // the backfill batch
    try {
      await old.query('BEGIN');
      await old.query('UPDATE messages SET is_deleted = true WHERE uid = 2');
      // The batch selects uid 2 (still NULL for its snapshot), then blocks on the row lock.
      const running = migrator.query(batch);
      let blocked = false;
      for (let i = 0; i < 100 && !blocked; i++) {
        await new Promise((r) => setTimeout(r, 50));
        const { rows } = await pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'UPDATE messages SET is_deleted = false%'",
        );
        blocked = rows.length > 0;
      }
      expect(blocked).toBe(true);
      await old.query('COMMIT');
      await running;
    } finally {
      old.release();
      migrator.release();
    }

    const { rows } = await pool.query('SELECT uid, is_deleted FROM messages ORDER BY uid');
    expect(rows.map((r) => r.is_deleted)).toEqual([false, true, false]);
  });
});
