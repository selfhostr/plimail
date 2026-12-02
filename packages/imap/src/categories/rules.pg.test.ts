import { createDb } from '@plimail/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type FakeMessage, fakeClient } from '../actions/fakeClient.ts';
import { applyRulesToNewMessages } from '../rules/apply.ts';
import { MovedRowCarry } from './carry.ts';

const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

const DATE = '2026-12-01T10:00:00Z';

describe.skipIf(!url)('set_category with a move (postgres)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let userId = '';
  let accountId = '';
  let uid = 0;
  let inbox: FakeMessage[];

  async function message() {
    const n = ++uid;
    const messageId = `<r${n}@t>`;
    const r = await pool.query(
      `INSERT INTO messages (account_id, folder, uid, message_id, from_email, subject, date)
       VALUES ($1, 'INBOX', $2, $3, 'news@shop.example', 'Sale', $4) RETURNING id`,
      [accountId, n, messageId, DATE],
    );
    inbox.push({ uid: n, messageId, from: 'news@shop.example', subject: 'Sale', date: DATE });
    return { id: r.rows[0].id as string, messageId };
  }

  beforeAll(async () => {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('cat-rules-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    userId = u.rows[0].id;
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'c', 'me@t.test') RETURNING id`,
      [userId],
    );
    accountId = a.rows[0].id;
    await pool.query(`INSERT INTO inbox_rules (user_id, conditions, actions) VALUES ($1, $2, $3)`, [
      userId,
      JSON.stringify([{ field: 'from', operator: 'contains', value: 'shop.example' }]),
      JSON.stringify([
        { type: 'set_category', value: 'promotion' },
        { type: 'move', value: 'Deals' },
      ]),
    ]);
  });
  beforeEach(() => {
    inbox = [];
  });
  afterAll(async () => {
    await db.destroy();
  });

  it('keeps the category on the row it repoints to the new UID', async () => {
    const { client } = fakeClient({
      capabilities: ['MOVE', 'UIDPLUS'],
      folders: { INBOX: inbox },
      onMove: (uids, dest) => ({
        path: 'INBOX',
        destination: dest,
        uidMap: new Map(uids.map((u) => [u, u + 500])),
      }),
    });
    const carry = new MovedRowCarry();
    const m = await message();
    await applyRulesToNewMessages(
      { db, withClient: async (_a, fn) => fn(client), log: silent, carry },
      accountId,
      'INBOX',
      [{ id: m.id }],
    );
    const row = (
      await pool.query('SELECT folder, uid::int AS uid, category FROM messages WHERE id = $1', [m.id])
    ).rows[0];
    expect(row).toEqual({ folder: 'Deals', uid: uid + 500, category: 'promotion' });
    expect(carry.size).toBe(0);
  });

  it('keeps the category of a row it drops for want of a new UID, for the destination sync', async () => {
    // MOVE without UIDPLUS and no UIDNEXT to pair arrivals against: the new UID stays unknown.
    const { client } = fakeClient({ capabilities: ['MOVE'], folders: { INBOX: inbox } });
    const carry = new MovedRowCarry();
    const m = await message();
    await applyRulesToNewMessages(
      { db, withClient: async (_a, fn) => fn(client), log: silent, carry },
      accountId,
      'INBOX',
      [{ id: m.id }],
    );
    expect((await pool.query('SELECT 1 FROM messages WHERE id = $1', [m.id])).rowCount).toBe(0);
    expect(carry.take(accountId, 'Deals', m.messageId, new Date(DATE))).toMatchObject({
      category: 'promotion',
    });
  });
});
