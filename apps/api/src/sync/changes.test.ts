// sync.changes (specs/api/sync.md#syncchanges) on the real schema: PGlite, or the lab Postgres with
// PLIMAIL_TEST_DATABASE_URL. Responses are checked against the contract (validateResponses).
import type { SyncChange } from '@plimail/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  createTestApp,
  createTestDeps,
  loginCookie,
  TEST_ENCRYPTION_KEY,
  type TestDeps,
} from '../testing.ts';
import {
  comparePositions,
  cursorKeys,
  decodeCursor,
  encodeCursor,
  FeedHorizonWatch,
  HELD_WARN_MS,
  type Position,
  pruneSyncChanges,
} from './changes.ts';

const KEYS = cursorKeys(TEST_ENCRYPTION_KEY);
const position = (cursor: string) => decodeCursor(cursor, KEYS) as Position;
const ordered = (cs: SyncChange[]) =>
  cs.every(
    (c, i) => i === 0 || comparePositions(position((cs[i - 1] as SyncChange).seq), position(c.seq)) < 0,
  );

type Body = { reset: boolean; cursor: string; hasMore: boolean; changes: SyncChange[] };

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

let n = 0;
async function user() {
  const [u] = await q('INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id', [
    `sync-changes-${++n}-${Date.now()}`,
    'x',
  ]);
  const userId = u.id as string;
  deps.users.add(userId);
  const [a] = await q(
    "INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'Work', 'w@example.org') RETURNING id",
    [userId],
  );
  const [f] = await q(
    "INSERT INTO folders (account_id, name, path) VALUES ($1, 'INBOX', 'INBOX') RETURNING id",
    [a.id],
  );
  const cookie = await loginCookie(deps, { userId });
  return { userId, accountId: a.id as string, folderId: f.id as string, cookie };
}

let uid = 0;
async function message(accountId: string, subject = 'Hello', extra = '') {
  const [m] = await q(
    `INSERT INTO messages (account_id, uid, folder, subject, message_id, from_email, date${extra ? ', is_read' : ''})
     VALUES ($1, $2, 'INBOX', $3, $4, 'a@example.org', NOW()${extra ? `, ${extra}` : ''}) RETURNING id`,
    [accountId, ++uid, subject, `<m${uid}@example.org>`],
  );
  return m.id as string;
}

async function changes(cookie: string, cursor?: string, limit?: number) {
  const qs = new URLSearchParams();
  if (cursor !== undefined) qs.set('cursor', cursor);
  if (limit !== undefined) qs.set('limit', String(limit));
  const res = await app.request(`/api/sync/changes?${qs}`, { headers: { cookie } });
  return { status: res.status, body: (await res.json()) as Body };
}

/**
 * Waits until every transaction that started before now has ended. On a shared Postgres (the lab) another
 * client's open transaction holds the feed back (specs/api/sync.md, "Ordering"); PGlite has no other client.
 */
async function settle() {
  const [{ x }] = await q('SELECT pg_current_xact_id()::text AS x');
  for (let i = 0; i < 3000; i++) {
    const [{ ok }] = await q('SELECT pg_snapshot_xmin(pg_current_snapshot()) > $1::xid8 AS ok', [x]);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('a transaction of another client stayed open for 60 s (a test database being migrated?)');
}

/** Every page from `cursor` to the end; the changes and the last cursor. */
async function drain(cookie: string, cursor: string, limit = 500) {
  await settle();
  const all: SyncChange[] = [];
  for (;;) {
    const { status, body } = await changes(cookie, cursor, limit);
    expect(status).toBe(200);
    expect(body.reset).toBe(false);
    all.push(...body.changes);
    cursor = body.cursor;
    if (!body.hasMore) return { changes: all, cursor };
  }
}

/** A fresh cursor once every write so far is visible, so the setup rows of the test stay before it. */
const start = async (cookie: string) => {
  await settle();
  return (await changes(cookie)).body.cursor;
};

describe('cursor', () => {
  it('round-trips sealed, shows no counter, and refuses anything else', () => {
    const p = { tx: 123n, seq: 45n };
    const c = encodeCursor(p, KEYS);
    expect(c).toMatch(/^v2\.[A-Za-z0-9_-]{32}$/);
    expect(c).not.toContain('123');
    expect(decodeCursor(c, KEYS)).toEqual(p);
    expect(decodeCursor(encodeCursor({ tx: 2n ** 64n - 1n, seq: 0n }, KEYS), KEYS)).toEqual({
      tx: 2n ** 64n - 1n,
      seq: 0n,
    });
    for (const bad of ['', 'v1.1', 'v2.1.2', 'v1.-1.2', 'v1.1.2.3', 'abc', 'v2.abc', `${c}A`])
      expect(decodeCursor(bad, KEYS), bad).toBeUndefined();
  });
  it('answers every v1 cursor with a reset, never reading its position (no xmax to bisect)', () => {
    for (const v1 of ['v1.123.45', 'v1.0.0', 'v1.99999999999999999999.1'])
      expect(decodeCursor(v1, KEYS), v1).toBeNull();
  });
  it('a v2 cursor of another key or altered is not ours (null: a reset), not a bad request', () => {
    const c = encodeCursor({ tx: 7n, seq: 8n }, KEYS);
    const other = cursorKeys('ff'.repeat(32));
    expect(decodeCursor(c, other)).toBeNull();
    const flipped = `v2.${c.slice(3, 10)}${c[10] === 'A' ? 'B' : 'A'}${c.slice(11)}`;
    expect(decodeCursor(flipped, KEYS)).toBeNull();
  });
  it('orders by transaction, then sequence', () => {
    expect(comparePositions({ tx: 1n, seq: 9n }, { tx: 2n, seq: 1n })).toBe(-1);
    expect(comparePositions({ tx: 2n, seq: 1n }, { tx: 2n, seq: 1n })).toBe(0);
    expect(comparePositions({ tx: 2n, seq: 3n }, { tx: 2n, seq: 1n })).toBe(1);
  });
});

// On a shared Postgres, settle() may wait for another file's migration transaction.
describe('sync.changes', { timeout: 180_000 }, () => {
  it('starts with a reset and a cursor, and rejects a bad cursor or limit', async () => {
    const u = await user();
    const first = await changes(u.cookie);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ reset: true, hasMore: false, changes: [] });
    expect((await changes(u.cookie, 'nope')).status).toBe(400);
    expect((await changes(u.cookie, first.body.cursor, 0)).status).toBe(400);
    expect((await changes(u.cookie, first.body.cursor, 501)).status).toBe(400);
    const res = await app.request('/api/sync/changes');
    expect(res.status).toBe(401);
  });

  it('limits a user to 120 pages a minute, with Retry-After, and not the others', async () => {
    const u = await user();
    for (let i = 0; i < 120; i++) expect((await changes(u.cookie, 'nope')).status).toBe(400);
    const res = await app.request('/api/sync/changes', { headers: { cookie: u.cookie } });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await res.json()).toEqual({
      error: 'Too many sync requests, try again in a minute',
      code: 'rate_limited',
    });
    expect((await changes((await user()).cookie)).status).toBe(200);
  });

  it('gives new rows with the payloads of the list routes', async () => {
    const u = await user();
    const cursor = await start(u.cookie);
    const id = await message(u.accountId, 'First');
    await q("INSERT INTO folders (account_id, name, path) VALUES ($1, 'Sent', 'Sent')", [u.accountId]);
    await q("UPDATE email_accounts SET name = 'Job' WHERE id = $1", [u.accountId]);
    const { changes: got } = await drain(u.cookie, cursor);
    const msg = got.find((c) => c.kind === 'message');
    expect(msg).toMatchObject({
      op: 'upsert',
      id,
      payload: { subject: 'First', thread_id: id, account_name: 'Job' },
    });
    const folder = got.find((c) => c.kind === 'folder');
    expect(folder).toMatchObject({ op: 'upsert', payload: { path: 'Sent', synced: true } });
    expect(got.find((c) => c.kind === 'account')).toMatchObject({
      op: 'upsert',
      id: u.accountId,
      payload: { name: 'Job', aliases: [] },
    });
  });

  it('a flag change comes again, a change the client does not see does not, a row comes once per page', async () => {
    const u = await user();
    const id = await message(u.accountId);
    let cursor = (await drain(u.cookie, await start(u.cookie))).cursor;
    await q('UPDATE messages SET synced_at = NOW(), body_text = $2 WHERE id = $1', [id, 'cached body']);
    await q("UPDATE folders SET server_counts_at = NOW() - interval '1 hour' WHERE id = $1", [u.folderId]);
    await q('UPDATE folders SET server_counts_at = NOW() WHERE id = $1', [u.folderId]);
    await q('UPDATE email_accounts SET last_sync = NOW() WHERE id = $1', [u.accountId]);
    let r = await drain(u.cookie, cursor);
    // The first STATUS answer makes the counts known: one folder change; the next timestamp alone is none.
    expect(r.changes.map((c) => c.kind)).toEqual(['folder']);
    cursor = r.cursor;
    await q('UPDATE messages SET is_read = true WHERE id = $1', [id]);
    await q('UPDATE messages SET is_starred = true WHERE id = $1', [id]);
    r = await drain(u.cookie, cursor);
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0]).toMatchObject({
      kind: 'message',
      op: 'upsert',
      payload: { is_read: true, is_starred: true },
    });
    cursor = r.cursor;
    // The verdict on the sender (0102), written after the message: a trigger of its own.
    await q('UPDATE messages SET sender_verified = true WHERE id = $1', [id]);
    r = await drain(u.cookie, cursor);
    expect(r.changes.map((c) => [c.kind, c.id])).toEqual([['message', id]]);
  });

  it('a deleted, soft-deleted or placeholder message is a delete', async () => {
    const u = await user();
    const gone = await message(u.accountId, 'Gone');
    const soft = await message(u.accountId, 'Soft');
    const cursor = (await drain(u.cookie, await start(u.cookie))).cursor;
    await q('DELETE FROM messages WHERE id = $1', [gone]);
    await q('UPDATE messages SET is_deleted = true WHERE id = $1', [soft]);
    const [p] = await q(
      "INSERT INTO messages (account_id, uid, folder) VALUES ($1, 999999, 'INBOX') RETURNING id",
      [u.accountId],
    );
    const { changes: got } = await drain(u.cookie, cursor);
    expect(got.map((c) => [c.id, c.op]).sort()).toEqual(
      [
        [gone, 'delete'],
        [soft, 'delete'],
        [p.id, 'delete'],
      ].sort(),
    );
  });

  it('pages in order without repeating or skipping', async () => {
    const u = await user();
    const cursor = await start(u.cookie);
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push(await message(u.accountId, `M${i}`));
    await settle();
    const first = await changes(u.cookie, cursor, 3);
    expect(first.body.hasMore).toBe(true);
    expect(first.body.changes).toHaveLength(3);
    const { changes: got } = await drain(u.cookie, cursor, 3);
    expect(got.map((c) => c.id)).toEqual(ids);
    expect(ordered(got)).toBe(true);
    // The seq of a change is a cursor: resuming from it gives what follows.
    const resumed = await drain(u.cookie, (got[3] as SyncChange).seq, 2);
    expect(resumed.changes.map((c) => c.id)).toEqual(ids.slice(4));
  });

  it('pages the rows of one transaction in number order, across a change of digit count', async () => {
    const u = await user();
    const cursor = await start(u.cookie);
    await q("SELECT setval('plimail_sync_seq', greatest(nextval('plimail_sync_seq'), 95))");
    const ids = (
      await q(
        `INSERT INTO messages (account_id, uid, folder, subject, message_id, date)
         SELECT $1, 500000 + i, 'INBOX', 'Bulk ' || i, '<bulk' || i || '-' || $2 || '@example.org>', NOW()
         FROM generate_series(1, 12) i ORDER BY i RETURNING id`,
        [u.accountId, Date.now()],
      )
    ).map((r) => r.id as string);
    const { changes: got } = await drain(u.cookie, cursor, 5);
    expect(got.map((c) => c.id).sort()).toEqual([...ids].sort());
    expect(ordered(got)).toBe(true);
  });

  it('never shows another user their rows', async () => {
    const ann = await user();
    const bob = await user();
    const annStart = await start(ann.cookie);
    const bobStart = await start(bob.cookie);
    const annMsg = await message(ann.accountId, 'Ann');
    await q('UPDATE messages SET is_read = true WHERE id = $1', [annMsg]);
    await q('DELETE FROM messages WHERE id = $1', [annMsg]);
    const bobSees = await drain(bob.cookie, bobStart);
    expect(JSON.stringify(bobSees.changes)).not.toContain(annMsg);
    expect(JSON.stringify(bobSees.changes)).not.toContain(ann.accountId);
    expect((await drain(ann.cookie, annStart)).changes.map((c) => c.id)).toContain(annMsg);
  });

  it('an account deleted is one tombstone; a deleted user takes their rows along', async () => {
    const u = await user();
    await message(u.accountId);
    const cursor = (await drain(u.cookie, await start(u.cookie))).cursor;
    await q('DELETE FROM email_accounts WHERE id = $1', [u.accountId]);
    const { changes: got } = await drain(u.cookie, cursor);
    expect(got.map((c) => [c.kind, c.op, c.id])).toEqual([['account', 'delete', u.accountId]]);
    await q('DELETE FROM users WHERE id = $1', [u.userId]);
    expect(await q('SELECT 1 FROM sync_changes WHERE user_id = $1', [u.userId])).toHaveLength(0);
  });

  it('a rename that moves an excluded folder sends synced: false again once the exclusion follows', async () => {
    const u = await user();
    await q("INSERT INTO folders (account_id, name, path) VALUES ($1, 'Old', 'Old')", [u.accountId]);
    await q("INSERT INTO folder_sync_exclusions (account_id, path) VALUES ($1, 'Old')", [u.accountId]);
    let cursor = (await drain(u.cookie, await start(u.cookie))).cursor;
    // mail/folders.ts renameFolder: the folder first, the exclusion after, in separate statements.
    await q("UPDATE folders SET path = 'New', name = 'New' WHERE account_id = $1 AND path = 'Old'", [
      u.accountId,
    ]);
    let r = await drain(u.cookie, cursor);
    expect(r.changes).toMatchObject([{ kind: 'folder', payload: { path: 'New', synced: true } }]);
    cursor = r.cursor;
    await q("UPDATE folder_sync_exclusions SET path = 'New' WHERE account_id = $1 AND path = 'Old'", [
      u.accountId,
    ]);
    r = await drain(u.cookie, cursor);
    expect(r.changes).toMatchObject([{ kind: 'folder', payload: { path: 'New', synced: false } }]);
  });

  it('an alias, the push folders or the synced folders change their account or folder', async () => {
    const u = await user();
    const cursor = (await drain(u.cookie, await start(u.cookie))).cursor;
    await q("INSERT INTO account_aliases (account_id, name, email) VALUES ($1, 'Me', 'me@example.org')", [
      u.accountId,
    ]);
    await q("INSERT INTO account_notification_folders (account_id, folders) VALUES ($1, '{INBOX}')", [
      u.accountId,
    ]);
    await q("INSERT INTO folders (account_id, name, path) VALUES ($1, 'Old', 'Old')", [u.accountId]);
    const mid = (await drain(u.cookie, cursor)).cursor;
    await q("INSERT INTO folder_sync_exclusions (account_id, path) VALUES ($1, 'Old')", [u.accountId]);
    const { changes: got } = await drain(u.cookie, mid);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ kind: 'folder', op: 'upsert', payload: { path: 'Old', synced: false } });
    const all = (await drain(u.cookie, cursor)).changes;
    expect(all.find((c) => c.kind === 'account')).toMatchObject({
      payload: { aliases: [{ email: 'me@example.org' }] },
    });
  });

  it('a cursor from before pruned rows gets a reset; one after them goes on', async () => {
    const u = await user();
    const old = await start(u.cookie);
    await message(u.accountId, 'Old');
    const after = (await drain(u.cookie, old)).cursor;
    await q("UPDATE sync_changes SET changed_at = NOW() - interval '40 days' WHERE user_id = $1", [u.userId]);
    expect(await pruneSyncChanges(t.db, 30, 1)).toBeGreaterThanOrEqual(1);
    expect(await q('SELECT 1 FROM sync_changes WHERE user_id = $1', [u.userId])).toHaveLength(0);
    const r = await changes(u.cookie, old);
    expect(r.body).toMatchObject({ reset: true, changes: [] });
    const fresh = await message(u.accountId, 'Fresh');
    expect((await drain(u.cookie, after)).changes.map((c) => c.id)).toEqual([fresh]);
    expect((await drain(u.cookie, r.body.cursor)).changes.map((c) => c.id)).toEqual([fresh]);
  });

  it('a cursor from a transaction this server has not reached is a reset', async () => {
    const u = await user();
    const r = await changes(u.cookie, encodeCursor({ tx: 2n ** 62n, seq: 1n }, KEYS));
    expect(r.body.reset).toBe(true);
  });

  it('a v1 cursor is a reset whatever position it names; a v2 cursor of another key is a reset', async () => {
    const u = await user();
    const v2 = await start(u.cookie);
    const { tx, seq } = position(v2);
    await message(u.accountId, 'After the cursor');
    await settle();
    // The same position as a valid v2 cursor, one far past xmax, one at 0: always the same reset.
    for (const v1 of [`v1.${tx}.${seq}`, `v1.${2n ** 62n}.0`, 'v1.0.0']) {
      const body = (await changes(u.cookie, v1)).body;
      expect(body, v1).toMatchObject({ reset: true, hasMore: false, changes: [] });
      expect(body.cursor).toMatch(/^v2\./);
    }
    expect((await changes(u.cookie, v2)).body.reset).toBe(false);
    const foreign = encodeCursor({ tx, seq }, cursorKeys('ee'.repeat(32)));
    expect((await changes(u.cookie, foreign)).body).toMatchObject({ reset: true, changes: [] });
  });
});

describe('FeedHorizonWatch', () => {
  it('warns once when xmin stays on one open transaction, and says when the feed flows again', async () => {
    let snap = { xmin: '100', xmax: '140' };
    const watch = new FeedHorizonWatch(async () => snap);
    const warns: string[] = [];
    const infos: string[] = [];
    const log = {
      warn: (_o: object, m: string) => warns.push(m),
      info: (_o: object, m: string) => infos.push(m),
    };
    const t0 = 1_000_000;
    await watch.sample(t.db, log, t0);
    expect(watch.heldSinceMs).toBeNull(); // one sample proves nothing
    await watch.sample(t.db, log, t0 + 60_000);
    expect(watch.heldSinceMs).toBe(t0);
    await watch.sample(t.db, log, t0 + HELD_WARN_MS - 1);
    expect(warns).toEqual([]);
    snap = { xmin: '100', xmax: '180' };
    await watch.sample(t.db, log, t0 + HELD_WARN_MS);
    await watch.sample(t.db, log, t0 + HELD_WARN_MS + 60_000);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatch(/held back/);
    snap = { xmin: '181', xmax: '181' }; // nothing open
    await watch.sample(t.db, log, t0 + HELD_WARN_MS + 120_000);
    expect(watch.heldSinceMs).toBeNull();
    expect(infos).toEqual(['sync feed flows again']);
  });

  it('a moving xmin is a flowing feed, however busy', async () => {
    let n = 100;
    const watch = new FeedHorizonWatch(async () => ({ xmin: String(n++), xmax: String(n + 50) }));
    const warns: string[] = [];
    const log = { warn: (_o: object, m: string) => warns.push(m), info() {} };
    for (let i = 0; i < 20; i++) await watch.sample(t.db, log, i * HELD_WARN_MS);
    expect(warns).toEqual([]);
    expect(watch.heldSinceMs).toBeNull();
  });
});
