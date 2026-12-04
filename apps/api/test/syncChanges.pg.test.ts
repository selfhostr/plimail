// sync.changes under concurrent writers (specs/api/sync.md#syncchanges, "Ordering"), on a real Postgres: a
// transaction that took a lower sequence number but commits later must never be skipped by a client that read
// in between. Runs only when PLIMAIL_TEST_DATABASE_URL is set (pnpm --filter @plimail/api test:db).
import type pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import {
  cursorKeys,
  decodeCursor,
  type Position,
  readChanges,
  rebaseForeignPositions,
} from '../src/sync/changes.ts';
import { TEST_ENCRYPTION_KEY } from '../src/testing.ts';

const KEYS = cursorKeys(TEST_ENCRYPTION_KEY);

import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';

const url = testDatabaseUrl();
const testDb: TestDb = url ? await createTestDb() : ({} as TestDb);

describe.skipIf(!url)('sync.changes with concurrent writers (postgres)', { timeout: 180_000 }, () => {
  const { db, close } = testDb;
  const pool = testDb.pool as unknown as pg.Pool;
  afterAll(async () => {
    await close?.();
  });

  const q = async (text: string, values: unknown[] = []) => (await pool.query(text, values)).rows;
  let n = 0;
  async function account() {
    const [u] = await q('INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id', [
      `sync-pg-${++n}-${Date.now()}`,
      'x',
    ]);
    const [a] = await q(
      "INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'W', 'w@example.org') RETURNING id",
      [u.id],
    );
    return { userId: u.id as string, accountId: a.id as string };
  }
  let uid = 0;
  const insertMessage = (c: pg.PoolClient | pg.Pool, accountId: string, subject: string) =>
    c
      .query(
        `INSERT INTO messages (account_id, uid, folder, subject, message_id, date)
         VALUES ($1, $2, 'INBOX', $3, $4, NOW()) RETURNING id`,
        [accountId, ++uid, subject, `<c${uid}-${Date.now()}@example.org>`],
      )
      .then((r) => r.rows[0].id as string);

  /** Until every transaction older than now has ended (another client of the lab may hold the feed back). */
  async function settle() {
    const [{ x }] = await q('SELECT pg_current_xact_id()::text AS x');
    for (let i = 0; i < 3000; i++) {
      const [{ ok }] = await q('SELECT pg_snapshot_xmin(pg_current_snapshot()) > $1::xid8 AS ok', [x]);
      if (ok) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('a transaction of another client stayed open for 60 s (a test database being migrated?)');
  }

  const start = async (userId: string): Promise<Position> => {
    await settle();
    const r = await readChanges(db, userId, undefined, 10, KEYS);
    return pos(r.cursor);
  };
  const pos = (cursor: string): Position => decodeCursor(cursor, KEYS) as Position;

  it('holds back a change committed after one that is still open, then gives both', async () => {
    const { userId, accountId } = await account();
    let cursor = await start(userId);
    const early = await pool.connect();
    const late = await pool.connect();
    try {
      await early.query('BEGIN');
      const a = await insertMessage(early, accountId, 'early'); // the lower sequence number
      await late.query('BEGIN');
      const b = await insertMessage(late, accountId, 'late');
      await late.query('COMMIT');
      const seqs = await q("SELECT entity_id FROM sync_changes WHERE user_id = $1 AND kind = 'message'", [
        userId,
      ]);
      expect(seqs.map((r) => r.entity_id)).toEqual([b]); // only the committed one is visible

      // `early` is open: the page must stop before `late`, whose number is higher but whose xid is too.
      const held = await readChanges(db, userId, cursor, 100, KEYS);
      expect(held.changes.map((c) => c.id)).not.toContain(b);
      cursor = pos(held.cursor);

      await early.query('COMMIT');
      const got: string[] = [];
      for (let i = 0; i < 100 && got.length < 2; i++) {
        const r = await readChanges(db, userId, cursor, 100, KEYS);
        got.push(...r.changes.filter((c) => c.kind === 'message').map((c) => c.id));
        cursor = pos(r.cursor);
        if (got.length < 2) await new Promise((r) => setTimeout(r, 50));
      }
      expect(got.sort()).toEqual([a, b].sort());
    } finally {
      early.release();
      late.release();
    }
  });

  it('a reader polling during many concurrent writers sees every change exactly once at the end', async () => {
    const { userId, accountId } = await account();
    let cursor = await start(userId);
    const seen = new Map<string, number>();
    let done = false;
    const reader = (async () => {
      for (;;) {
        const finished = done;
        const r = await readChanges(db, userId, cursor, 7, KEYS);
        for (const c of r.changes.filter((x) => x.kind === 'message'))
          seen.set(c.id, (seen.get(c.id) ?? 0) + 1);
        cursor = pos(r.cursor);
        // `done` was set before this read began, after settle(): an empty last page means the end.
        if (finished && !r.hasMore && r.changes.length === 0) return;
        await new Promise((r) => setTimeout(r, 5));
      }
    })();
    const ids: string[] = [];
    await Promise.all(
      Array.from({ length: 4 }, async (_, w) => {
        for (let i = 0; i < 10; i++) {
          const c = await pool.connect();
          try {
            await c.query('BEGIN');
            ids.push(await insertMessage(c, accountId, `w${w}-${i}-a`));
            await new Promise((r) => setTimeout(r, Math.random() * 15));
            ids.push(await insertMessage(c, accountId, `w${w}-${i}-b`));
            await c.query('COMMIT');
          } finally {
            c.release();
          }
        }
      }),
    );
    // Every transaction older than now has ended: the reader may finish.
    await settle();
    done = true;
    await reader;
    expect([...seen.keys()].sort()).toEqual([...ids].sort());
    // A row may come twice only if it changed again; these were written once.
    expect([...seen.values()].every((v) => v === 1)).toBe(true);
  }, 60_000);

  it('an update in flight does not hide the previous committed version, and comes after commit', async () => {
    const { userId, accountId } = await account();
    const id = await insertMessage(pool, accountId, 'v1');
    let cursor = await start(userId);
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('UPDATE messages SET is_read = true WHERE id = $1', [id]);
      const held = await readChanges(db, userId, cursor, 100, KEYS);
      expect(held.changes).toEqual([]);
      cursor = pos(held.cursor);
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    let got: unknown[] = [];
    for (let i = 0; i < 100 && got.length === 0; i++) {
      got = (await readChanges(db, userId, cursor, 100, KEYS)).changes;
      if (got.length === 0) await new Promise((r) => setTimeout(r, 50));
    }
    expect(got).toMatchObject([{ id, op: 'upsert', payload: { is_read: true } }]);
  });

  it('says pending while a committed change waits behind an older open transaction, then delivers it', async () => {
    const other = await account();
    const { userId, accountId } = await account();
    let cursor = await start(userId);
    const older = await pool.connect();
    try {
      await older.query('BEGIN');
      await insertMessage(older, other.accountId, 'another account, still open'); // the lower xid
      const id = await insertMessage(pool, accountId, 'committed after it');
      const held = await readChanges(db, userId, cursor, 100, KEYS);
      expect(held).toMatchObject({ reset: false, hasMore: false, pending: true, changes: [] });
      cursor = pos(held.cursor);
      await older.query('COMMIT');
      await settle();
      const r = await readChanges(db, userId, cursor, 100, KEYS);
      expect(r.pending).toBe(false);
      expect(r.changes.map((c) => c.id)).toContain(id);
    } finally {
      older.release();
    }
  });

  it('the start check keeps a write committed while it runs, and resets no one', async () => {
    const { userId, accountId } = await account();
    await settle();
    const warns: object[] = [];
    let id = '';
    const n = await rebaseForeignPositions(db, { warn: (o) => warns.push(o) }, async () => {
      id = await insertMessage(pool, accountId, 'committed during the start check');
    });
    expect(n).toBe(0);
    expect(warns).toEqual([]);
    expect(
      await q('SELECT 1 FROM sync_changes WHERE user_id = $1 AND entity_id = $2', [userId, id]),
    ).toHaveLength(1);
  });

  // Last: a reset of every user.
  it('a reset of every user while an older transaction is open does not reset again on every call', async () => {
    const { userId, accountId } = await account();
    await insertMessage(pool, accountId, 'before');
    const old = await start(userId);
    const older = await pool.connect();
    try {
      await older.query('BEGIN');
      await insertMessage(older, accountId, 'older, still open');
      await q('SELECT public.plimail_sync_reset_all()');
      const first = await readChanges(db, userId, undefined, 100, KEYS);
      expect(first.reset).toBe(true);
      for (let i = 0; i < 3; i++) {
        const again = await readChanges(db, userId, pos(first.cursor), 100, KEYS);
        expect(again.reset).toBe(false);
      }
      await older.query('COMMIT');
    } finally {
      older.release();
    }
    await settle();
    // Once the horizon is below xmin, a cursor from before the reset gets it.
    expect((await readChanges(db, userId, old, 100, KEYS)).reset).toBe(true);
    const fresh = await readChanges(db, userId, undefined, 100, KEYS);
    expect((await readChanges(db, userId, pos(fresh.cursor), 100, KEYS)).reset).toBe(false);
  });
});
