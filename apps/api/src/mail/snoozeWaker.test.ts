// The snooze wake-up on a real schema (PGlite, or Postgres with PLIMAIL_TEST_DATABASE_URL) and the fake engine.
import { randomUUID } from 'node:crypto';
import type { WsServerEvent } from '@plimail/contract';
import { createLogger, encrypt } from '@plimail/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeMailEngine } from '../fakeEngine.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { TEST_ENCRYPTION_KEY } from '../testing.ts';
import { imapReadOnly, SnoozeWaker } from './snoozeWaker.ts';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});

type Row = Record<string, unknown>;
const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows as Row[];
const log = createLogger({ logLevel: 'silent' });

/** One user, one account with INBOX, Projects and Snoozed, and a waker on the fake engine. */
async function world(env: NodeJS.ProcessEnv = {}) {
  // The sweep spans every account: records an earlier test left (on another fake engine) would fail here.
  await q('DELETE FROM snoozed_messages');
  const tag = randomUUID().slice(0, 8);
  const [user] = await q('INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id', [
    tag,
    'x',
  ]);
  const userId = user?.id as string;
  const [account] = await q(
    `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, smtp_host, smtp_port,
       auth_user, auth_pass) VALUES ($1, 'a', $2, 'imap.example.org', 993, 'smtp.example.org', 465, $2, $3)
     RETURNING id`,
    [userId, `${tag}@example.org`, encrypt('pw', TEST_ENCRYPTION_KEY)],
  );
  const accountId = account?.id as string;
  const engine = new FakeMailEngine();
  for (const path of ['INBOX', 'Projects', 'Snoozed']) {
    await q(
      `INSERT INTO folders (account_id, name, path, delimiter, total_count, unread_count)
       VALUES ($1, $2, $2, '/', 5, 2)`,
      [accountId, path],
    );
    engine.addFolder(accountId, path);
  }
  const events: Array<{ userId: string; event: WsServerEvent }> = [];
  const waker = new SnoozeWaker({
    db: t.db,
    engine,
    log,
    env,
    notify: (uid, event) => events.push({ userId: uid, event }),
  });

  /** A message read in `from`, snoozed into Snoozed until `minutes` from now (negative: due). */
  async function snoozed(from: string, minutes: number, isRead = true) {
    const messageId = `${randomUUID()}@example.org`;
    const uid = engine.seed(accountId, 'Snoozed', { messageId, flags: isRead ? ['\\Seen'] : [] });
    const [m] = await q(
      `INSERT INTO messages (account_id, folder, uid, message_id, subject, date, is_read)
       VALUES ($1, 'Snoozed', $2, $3, 'hi', now(), $4) RETURNING id`,
      [accountId, uid, messageId, isRead],
    );
    const [s] = await q(
      `INSERT INTO snoozed_messages (user_id, account_id, message_id_header, original_folder, snoozed_folder,
         snooze_until) VALUES ($1, $2, $3, $4, 'Snoozed', now() + $5 * interval '1 minute') RETURNING id`,
      [userId, accountId, messageId, from, minutes],
    );
    return { rowId: m?.id as string, snoozeId: s?.id as string, messageId };
  }

  const row = async (id: string) =>
    (await q('SELECT folder, uid, is_read FROM messages WHERE id = $1', [id]))[0];
  const record = async (id: string) =>
    (await q('SELECT snooze_until FROM snoozed_messages WHERE id = $1', [id]))[0] as
      | { snooze_until: Date }
      | undefined;
  const counts = async (path: string) =>
    (
      await q('SELECT total_count, unread_count FROM folders WHERE account_id = $1 AND path = $2', [
        accountId,
        path,
      ])
    )[0];
  return { userId, accountId, engine, waker, events, snoozed, row, record, counts };
}

describe('snooze wake-up', () => {
  it('moves a due message back to its folder, unread, and tells the user; later ones stay', async () => {
    const w = await world();
    const due = await w.snoozed('Projects', -1);
    const later = await w.snoozed('INBOX', 60);

    expect(await w.waker.tick()).toEqual({ woken: 1, failed: 0, skipped: false });
    await w.waker.idle();

    const [moved] = w.engine.messages(w.accountId, 'Projects');
    expect(moved?.messageId).toBe(due.messageId);
    expect(moved?.flags.has('\\Seen')).toBe(false);
    expect(await w.row(due.rowId)).toEqual({ folder: 'Projects', uid: String(moved?.uid), is_read: false });
    expect(await w.record(due.snoozeId)).toBeUndefined();
    expect(w.events).toEqual([
      { userId: w.userId, event: { type: 'snooze_wakeup', accountId: w.accountId } },
    ]);
    // Read when snoozed: leaves Snoozed without touching its unread count, comes back unread.
    expect(await w.counts('Snoozed')).toEqual({ total_count: 4, unread_count: 2 });
    expect(await w.counts('Projects')).toEqual({ total_count: 6, unread_count: 3 });

    expect(await w.row(later.rowId)).toMatchObject({ folder: 'Snoozed' });
    expect(await w.record(later.snoozeId)).toBeDefined();
  });

  it('brings a message back to INBOX when its folder is gone', async () => {
    const w = await world();
    const due = await w.snoozed('Deleted folder', -1);
    await w.waker.tick();
    expect(await w.row(due.rowId)).toMatchObject({ folder: 'INBOX', is_read: false });
  });

  it('a failed move does not stop the others, and the record keeps its time for the next tick', async () => {
    const w = await world();
    const first = await w.snoozed('INBOX', -2);
    const second = await w.snoozed('INBOX', -1);
    const before = (await w.record(first.snoozeId))?.snooze_until;
    w.engine.failNext('move', new Error('connection lost'));

    expect(await w.waker.tick()).toEqual({ woken: 1, failed: 1, skipped: false });
    expect(await w.row(first.rowId)).toMatchObject({ folder: 'Snoozed' });
    expect((await w.record(first.snoozeId))?.snooze_until).toEqual(before);
    expect(await w.row(second.rowId)).toMatchObject({ folder: 'INBOX' });

    expect(await w.waker.tick()).toEqual({ woken: 1, failed: 0, skipped: false });
    expect(await w.row(first.rowId)).toMatchObject({ folder: 'INBOX' });
  });

  it('two processes sharing the database move each message once', async () => {
    const w = await world();
    const ids = [await w.snoozed('INBOX', -1), await w.snoozed('Projects', -1), await w.snoozed('INBOX', -1)];
    const other = new SnoozeWaker({ db: t.db, engine: w.engine, log, env: {}, notify: () => {} });
    const [a, b] = await Promise.all([w.waker.tick(), other.tick()]);
    expect(a.woken + b.woken).toBe(3);
    expect(a.failed + b.failed).toBe(0);
    expect(w.engine.calls.filter((c) => c.method === 'move')).toHaveLength(3);
    for (const id of ids) expect(await w.record(id.snoozeId)).toBeUndefined();
  });

  it('IMAP_READ_ONLY: nothing is moved or written', async () => {
    const w = await world({ IMAP_READ_ONLY: '1' });
    const due = await w.snoozed('INBOX', -1);
    const before = (await w.record(due.snoozeId))?.snooze_until;
    expect(await w.waker.tick()).toEqual({ woken: 0, failed: 0, skipped: true });
    expect(w.engine.calls.filter((c) => c.method === 'move' || c.method === 'setFlags')).toEqual([]);
    expect(await w.row(due.rowId)).toMatchObject({ folder: 'Snoozed' });
    expect((await w.record(due.snoozeId))?.snooze_until).toEqual(before);
    expect(w.events).toEqual([]);
  });

  it('deletes records whose message left Snoozed, once 5 minutes past due', async () => {
    const w = await world();
    const gone = await w.snoozed('INBOX', -10);
    const recent = await w.snoozed('INBOX', -1);
    await q(`UPDATE messages SET folder = 'Projects' WHERE id = ANY($1::uuid[])`, [
      [gone.rowId, recent.rowId],
    ]);
    expect(await w.waker.tick()).toEqual({ woken: 0, failed: 0, skipped: false });
    expect(await w.record(gone.snoozeId)).toBeUndefined();
    expect(await w.record(recent.snoozeId)).toBeDefined();
  });

  it('stops: no tick after stop()', async () => {
    const w = await world();
    const due = await w.snoozed('INBOX', -1);
    await w.waker.stop();
    expect(await w.waker.tick()).toEqual({ woken: 0, failed: 0, skipped: true });
    expect(await w.row(due.rowId)).toMatchObject({ folder: 'Snoozed' });
  });
});

describe('imapReadOnly', () => {
  it('fails closed', () => {
    expect(imapReadOnly({})).toBe(false);
    expect(imapReadOnly({ IMAP_READ_ONLY: '0' })).toBe(false);
    expect(imapReadOnly({ IMAP_READ_ONLY: 'false' })).toBe(false);
    expect(imapReadOnly({ IMAP_READ_ONLY: 'yes' })).toBe(true);
    expect(imapReadOnly({ IMAP_READ_ONLY: '1' })).toBe(true);
  });
});
