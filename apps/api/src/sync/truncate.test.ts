// sync.changes after a TRUNCATE (specs/api/sync.md#syncchanges, Resets): the old backend's backup restore
// empties the tables with TRUNCATE ... CASCADE and inserts them again, which fires no row trigger. Every cursor
// issued before must get a reset, for the users restored with the same ids too. Own database: a TRUNCATE here
// resets every user of it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { readChanges } from './changes.ts';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;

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

const decode = (c: string) => {
  const [, tx, seq] = c.split('.');
  return { tx: BigInt(tx as string), seq: BigInt(seq as string) };
};

async function seed(userId?: string) {
  const [u] = await q(
    `INSERT INTO users (id, username, password_hash) VALUES (coalesce($1::uuid, gen_random_uuid()), $2, 'x')
     RETURNING id`,
    [userId ?? null, `trunc-${Math.random().toString(36).slice(2)}`],
  );
  const [a] = await q(
    "INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'W', 'w@example.org') RETURNING id",
    [u.id],
  );
  await q(
    `INSERT INTO messages (account_id, uid, folder, subject, message_id, date)
     VALUES ($1, 1, 'INBOX', 'Hi', '<t-' || gen_random_uuid() || '@example.org>', NOW())`,
    [a.id],
  );
  return { userId: u.id as string, accountId: a.id as string };
}

/** A cursor that has read everything so far. */
async function caughtUp(userId: string) {
  await settle();
  const first = await readChanges(t.db, userId, undefined, 500);
  return decode(first.cursor);
}

describe('sync.changes after a TRUNCATE', { timeout: 180_000 }, () => {
  it('a restore by TRUNCATE CASCADE then INSERT resets the cursors of the restored users', async () => {
    const { userId } = await seed();
    const before = await caughtUp(userId);
    expect((await readChanges(t.db, userId, before, 500)).reset).toBe(false);

    // The old backend's restore: the same user id comes back, without the message the client already has.
    await q('TRUNCATE users CASCADE');
    await seed(userId);
    await settle();
    const after = await readChanges(t.db, userId, before, 500);
    expect(after).toMatchObject({ reset: true, changes: [] });

    // From the cursor of the reset, the feed goes on.
    const resumed = await readChanges(t.db, userId, decode(after.cursor), 500);
    expect(resumed.reset).toBe(false);
  });

  it('a TRUNCATE of one tracked table resets every user, the ones created later keep their own cursors', async () => {
    const ann = await seed();
    const annCursor = await caughtUp(ann.userId);
    await q('TRUNCATE folder_sync_exclusions');
    await settle();
    expect((await readChanges(t.db, ann.userId, annCursor, 500)).reset).toBe(true);
    const bob = await seed();
    const bobCursor = await caughtUp(bob.userId);
    await q('UPDATE messages SET is_read = true WHERE account_id = $1', [bob.accountId]);
    await settle();
    const r = await readChanges(t.db, bob.userId, bobCursor, 500);
    expect(r.reset).toBe(false);
    expect(r.changes.map((c) => c.kind)).toEqual(['message']);
  });

  it('plimail_sync_reset_all() resets by hand, and the next start keeps it', async () => {
    const { userId } = await seed();
    const cursor = await caughtUp(userId);
    await q('SELECT public.plimail_sync_reset_all()');
    await settle();
    expect((await readChanges(t.db, userId, cursor, 500)).reset).toBe(true);
    for (const table of ['messages', 'folders', 'email_accounts', 'users']) {
      const [{ n }] = await q(
        `SELECT count(*)::int AS n FROM pg_trigger WHERE tgrelid = $1::regclass AND tgname = $2`,
        [table, `plimail_sync_${table}_truncate`],
      );
      expect(n, table).toBe(1);
    }
  });
});
