// The cached folder counts of a bulk action are written once per folder, not once per message: each folder
// write is a change feed row (migration 0056) and a WAL record (docs/GATES.md, G2 run 15). On the real schema
// (PGlite, or the lab Postgres with PLIMAIL_TEST_DATABASE_URL), with the feed triggers.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import { CountDeltas } from './store.ts';

const XRW = { 'X-Requested-With': 'Plimail' };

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
async function mailbox(count: number) {
  const [u] = await q('INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id', [
    `count-deltas-${++n}-${Date.now()}`,
    'x',
  ]);
  const userId = u.id as string;
  deps.users.add(userId);
  const [a] = await q(
    "INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'Work', 'w@example.org') RETURNING id",
    [userId],
  );
  const accountId = a.id as string;
  await q(
    `INSERT INTO folders (account_id, name, path, total_count, unread_count)
     VALUES ($1, 'INBOX', 'INBOX', $2, $2), ($1, 'Archive', 'Archive', 0, 0)`,
    [accountId, count],
  );
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const messageId = `<cd${n}-${i}@example.org>`;
    const uid = deps.engine.seed(accountId, 'INBOX', { messageId });
    const [m] = await q(
      `INSERT INTO messages (account_id, uid, folder, subject, message_id, from_email, date, is_read)
       VALUES ($1, $2, 'INBOX', 'Hello', $3, 'a@example.org', NOW(), false) RETURNING id`,
      [accountId, uid, messageId],
    );
    ids.push(m.id as string);
  }
  return { accountId, ids, cookie: await loginCookie(deps, { userId }) };
}

/** Feed rows written since `from`: every write takes a number of `plimail_sync_seq`, upsert or not. */
const seq = async () => BigInt((await q('SELECT last_value::text AS v FROM plimail_sync_seq'))[0].v);

const counts = async (accountId: string) =>
  Object.fromEntries(
    (
      await q('SELECT path, total_count, unread_count FROM folders WHERE account_id = $1 ORDER BY path', [
        accountId,
      ])
    ).map((r) => [r.path, [Number(r.total_count), Number(r.unread_count)]]),
  );

const post = (cookie: string, path: string, body: unknown) =>
  app.request(path, {
    method: 'POST',
    headers: { cookie, ...XRW, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('folder counts of a bulk action', () => {
  it('a bulk read and unread write the folder once: one feed row per message, plus one', async () => {
    const { accountId, ids, cookie } = await mailbox(6);
    let before = await seq();
    expect((await post(cookie, '/api/mail/messages/bulk-read', { ids, read: true })).status).toBe(200);
    expect(Number((await seq()) - before)).toBe(ids.length + 1);
    expect(await counts(accountId)).toEqual({ Archive: [0, 0], INBOX: [6, 0] });

    before = await seq();
    const some = ids.slice(0, 4);
    expect((await post(cookie, '/api/mail/messages/bulk-read', { ids: some, read: false })).status).toBe(200);
    expect(Number((await seq()) - before)).toBe(some.length + 1);
    expect(await counts(accountId)).toEqual({ Archive: [0, 0], INBOX: [6, 4] });
  });

  it('a bulk move writes each folder once: the message rows, plus two', async () => {
    const { accountId, ids, cookie } = await mailbox(5);
    await q('UPDATE messages SET is_read = true WHERE id = $1', [ids[0]]);
    await q("UPDATE folders SET unread_count = 4 WHERE account_id = $1 AND path = 'INBOX'", [accountId]);
    const before = await seq();
    const res = await post(cookie, '/api/mail/messages/bulk-move', { ids, folder: 'Archive' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { moved: string[] }).moved).toHaveLength(5);
    // A move re-inserts the row under a new id: a tombstone for the old id and an upsert for the new one.
    expect(Number((await seq()) - before)).toBe(2 * ids.length + 2);
    expect(await counts(accountId)).toEqual({ Archive: [5, 4], INBOX: [0, 0] });
  });

  it('a bulk delete of messages already in Trash writes the folder once', async () => {
    const { accountId, ids, cookie } = await mailbox(0);
    await q(
      "INSERT INTO folders (account_id, name, path, special_use, total_count, unread_count) VALUES ($1, 'Trash', 'Trash', '\\Trash', 3, 3)",
      [accountId],
    );
    for (let i = 0; i < 3; i++) {
      const messageId = `<trash${n}-${i}@example.org>`;
      const uid = deps.engine.seed(accountId, 'Trash', { messageId });
      const [m] = await q(
        `INSERT INTO messages (account_id, uid, folder, subject, message_id, date, is_read)
         VALUES ($1, $2, 'Trash', 'Old', $3, NOW(), false) RETURNING id`,
        [accountId, uid, messageId],
      );
      ids.push(m.id as string);
    }
    const before = await seq();
    const res = await post(cookie, '/api/mail/messages/bulk-delete', { ids });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { deleted: string[] }).deleted).toHaveLength(3);
    expect(Number((await seq()) - before)).toBe(ids.length + 1);
    expect((await counts(accountId)).Trash).toEqual([0, 0]);
  });
});

describe('CountDeltas', () => {
  it('sums per folder, skips a folder whose deltas cancel, and empties on flush', async () => {
    const { accountId } = await mailbox(0);
    await q(
      "UPDATE folders SET total_count = 10, unread_count = 5 WHERE account_id = $1 AND path = 'INBOX'",
      [accountId],
    );
    const d = new CountDeltas();
    d.add(accountId, 'INBOX', -1, -1);
    d.add(accountId, 'INBOX', -2, 0);
    d.add(accountId, 'Archive', 1, 0);
    d.add(accountId, 'Archive', -1, 0);
    const before = await seq();
    await d.flush(t.db);
    expect(Number((await seq()) - before)).toBe(1);
    expect(await counts(accountId)).toEqual({ Archive: [0, 0], INBOX: [7, 4] });
    await d.flush(t.db); // nothing left
    expect(await counts(accountId)).toEqual({ Archive: [0, 0], INBOX: [7, 4] });
  });
});
