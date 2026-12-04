// sync.changes after a TRUNCATE (specs/api/sync.md#syncchanges, Resets): the old backend's backup restore
// empties the tables with TRUNCATE ... CASCADE and inserts them again, which fires no row trigger. Every cursor
// issued before must get a reset, for the users restored with the same ids too. Own database: a TRUNCATE here
// resets every user of it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { TEST_ENCRYPTION_KEY } from '../testing.ts';
import { cursorKeys, decodeCursor, type Position, readChanges, rebaseForeignPositions } from './changes.ts';

const KEYS = cursorKeys(TEST_ENCRYPTION_KEY);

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

const decode = (c: string) => decodeCursor(c, KEYS) as Position;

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
  const first = await readChanges(t.db, userId, undefined, 500, KEYS);
  return decode(first.cursor);
}

describe('sync.changes after a TRUNCATE', { timeout: 180_000 }, () => {
  it('a restore by TRUNCATE CASCADE then INSERT resets the cursors of the restored users', async () => {
    const { userId } = await seed();
    const before = await caughtUp(userId);
    expect((await readChanges(t.db, userId, before, 500, KEYS)).reset).toBe(false);

    // The old backend's restore: the same user id comes back, without the message the client already has.
    await q('TRUNCATE users CASCADE');
    await seed(userId);
    await settle();
    const after = await readChanges(t.db, userId, before, 500, KEYS);
    expect(after).toMatchObject({ reset: true, changes: [] });

    // From the cursor of the reset, the feed goes on.
    const resumed = await readChanges(t.db, userId, decode(after.cursor), 500, KEYS);
    expect(resumed.reset).toBe(false);
  });

  it('a TRUNCATE of one tracked table resets every user, the ones created later keep their own cursors', async () => {
    const ann = await seed();
    const annCursor = await caughtUp(ann.userId);
    await q('TRUNCATE folder_sync_exclusions');
    await settle();
    expect((await readChanges(t.db, ann.userId, annCursor, 500, KEYS)).reset).toBe(true);
    const bob = await seed();
    const bobCursor = await caughtUp(bob.userId);
    await q('UPDATE messages SET is_read = true WHERE account_id = $1', [bob.accountId]);
    await settle();
    const r = await readChanges(t.db, bob.userId, bobCursor, 500, KEYS);
    expect(r.reset).toBe(false);
    expect(r.changes.map((c) => c.kind)).toEqual(['message']);
  });

  it('plimail_sync_reset_all() resets by hand, and the next start keeps it', async () => {
    const { userId } = await seed();
    const cursor = await caughtUp(userId);
    await q('SELECT public.plimail_sync_reset_all()');
    await settle();
    expect((await readChanges(t.db, userId, cursor, 500, KEYS)).reset).toBe(true);
    for (const table of ['messages', 'folders', 'email_accounts', 'users']) {
      const [{ n }] = await q(
        `SELECT count(*)::int AS n FROM pg_trigger WHERE tgrelid = $1::regclass AND tgname = $2`,
        [table, `plimail_sync_${table}_truncate`],
      );
      expect(n, table).toBe(1);
    }
  });
});

describe('sync.changes after a logical restore (positions of another cluster)', { timeout: 180_000 }, () => {
  it('a foreign horizon is ignored, so a reset does not repeat; the start check removes it and resets once', async () => {
    const { userId } = await seed();
    const cursor = await caughtUp(userId);
    // What a pg_dump of an older, busier cluster brings: positions far above this cluster's counter.
    const [{ far }] = await q(
      'SELECT (pg_snapshot_xmax(pg_current_snapshot())::text::numeric + 1000000)::text AS far',
    );
    await q(
      `INSERT INTO sync_change_horizons (user_id, tx, seq) VALUES ($1, $2::xid8, 1), ($3, $2::xid8, 1)
       ON CONFLICT (user_id) DO UPDATE SET tx = EXCLUDED.tx, seq = EXCLUDED.seq`,
      [userId, far, '00000000-0000-0000-0000-000000000000'],
    );
    await q(
      "INSERT INTO sync_changes (user_id, kind, entity_id, op, tx) VALUES ($1, 'message', 'ghost', 'upsert', $2::xid8)",
      [userId, far],
    );
    await settle();
    const first = await readChanges(t.db, userId, cursor, 500, KEYS);
    expect(first.reset).toBe(false);
    const fresh = decode((await readChanges(t.db, userId, undefined, 500, KEYS)).cursor);
    expect((await readChanges(t.db, userId, fresh, 500, KEYS)).reset).toBe(false);
    expect((await readChanges(t.db, userId, fresh, 500, KEYS)).pending).toBe(false);

    const warned: object[] = [];
    expect(await rebaseForeignPositions(t.db, { warn: (o) => warned.push(o) })).toBe(3);
    expect(warned).toHaveLength(1);
    expect(await q("SELECT 1 FROM sync_changes WHERE entity_id = 'ghost'")).toHaveLength(0);
    await settle();
    expect((await readChanges(t.db, userId, fresh, 500, KEYS)).reset).toBe(true);
    const again = decode((await readChanges(t.db, userId, undefined, 500, KEYS)).cursor);
    expect((await readChanges(t.db, userId, again, 500, KEYS)).reset).toBe(false);
    expect(await rebaseForeignPositions(t.db, { warn: (o) => warned.push(o) })).toBe(0);
    expect(warned).toHaveLength(1);
  });

  it('the start check finds a foreign feed row alone (no horizon), through the per-user index probe', async () => {
    const { userId } = await seed();
    const [{ far }] = await q(
      'SELECT (pg_snapshot_xmax(pg_current_snapshot())::text::numeric + 1000000)::text AS far',
    );
    await q(
      "INSERT INTO sync_changes (user_id, kind, entity_id, op, tx) VALUES ($1, 'message', 'ghost2', 'upsert', $2::xid8)",
      [userId, far],
    );
    const warned: object[] = [];
    expect(await rebaseForeignPositions(t.db, { warn: (o) => warned.push(o) })).toBe(1);
    expect(await q("SELECT 1 FROM sync_changes WHERE entity_id = 'ghost2'")).toHaveLength(0);
    expect(warned).toHaveLength(1);
  });
});
