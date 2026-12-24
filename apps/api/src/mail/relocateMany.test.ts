// A bulk move relocates every moved row in one transaction (relocateMany) with the result relocate gives row by row.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { relocate, relocateMany } from './actions.ts';
import { type OwnedMessage, ownedMessages } from './store.ts';

let t: TestDb;
let user = '';
let account = '';
let seq = 0;

beforeAll(async () => {
  t = await createTestDb();
  user = (await t.pool.query("INSERT INTO users (username, password_hash) VALUES ('r', 'x') RETURNING id"))
    .rows[0].id;
  account = (
    await t.pool.query(
      "INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'w', 'w@example.test') RETURNING id",
      [user],
    )
  ).rows[0].id;
});
afterAll(() => t.close());

/** Four messages of INBOX; the destination already holds a synced row at the UID the third one moves to. */
async function scenario(dest: string) {
  const n = ++seq;
  const ids: string[] = [];
  for (let i = 1; i <= 4; i++) {
    const r = await t.pool.query(
      `INSERT INTO messages (account_id, folder, uid, message_id, subject, category, thread_id, is_read, date)
       VALUES ($1, 'INBOX', $2, $3, $4, 'updates', $5, false, now()) RETURNING id`,
      [account, n * 100 + i, `<m${n}.${i}@x>`, `Subject ${n}.${i}`, `th${n}.${i}`],
    );
    ids.push(r.rows[0].id);
  }
  await t.pool.query(
    `INSERT INTO messages (account_id, folder, uid, message_id, subject, thread_id) VALUES ($1, $2, $3, $4, 'synced', NULL)`,
    [account, dest, n * 1000 + 3, `<m${n}.3@x>`],
  );
  // The first moves to a new row, the third merges into the synced row: both keep their pin.
  await t.pool.query('INSERT INTO message_pins (message_id) VALUES ($1), ($2)', [ids[0], ids[2]]);
  const rows = await ownedMessages(t.db, user, ids);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const moves = ids.map((id, i) => ({ row: byId.get(id) as OwnedMessage, newUid: n * 1000 + i + 1 }));
  return { moves, dest, n };
}

/** What is left of a scenario, with its own numbers taken out so two scenarios compare. */
const state = async (n: number) =>
  (
    await t.pool.query(
      `SELECT folder, message_id, subject, category, thread_id, uid::int % 1000 AS slot,
              EXISTS (SELECT 1 FROM message_pins p WHERE p.message_id = messages.id) AS pinned FROM messages
       WHERE account_id = $1 AND message_id LIKE $2 ORDER BY message_id, folder`,
      [account, `<m${n}.%`],
    )
  ).rows.map((r) => ({
    ...r,
    folder: String(r.folder).replace(/Dest(One|Many)/, 'Dest'),
    message_id: String(r.message_id).replace(/\d+\./, 'n.'),
    subject: String(r.subject).replace(/\d+\.\d+/, 'n'),
    thread_id: r.thread_id === null ? null : String(r.thread_id).replace(/\d+\.\d+/, 'n'),
  }));

describe('the verdict on the sender of a moved mail', () => {
  it('goes with it, one by one, in bulk or in place, but not into nor out of Junk', async () => {
    const folder = (name: string, role: string | null) =>
      t.pool.query(
        `INSERT INTO folders (account_id, name, path, delimiter, special_use) VALUES ($1, $2, $2, '/', $3)`,
        [account, name, role],
      );
    await folder('Projects', null);
    await folder('Pourriels', '\\Junk');
    await folder('Tri', null);
    await t.pool.query(`UPDATE email_accounts SET folder_mappings = '{"spam":"Tri"}' WHERE id = $1`, [
      account,
    ]);
    const ctx = { db: t.db } as never;
    let uid = 900_000;
    const mail = async (from: string, verified: boolean, failed: boolean) => {
      const { rows } = await t.pool.query(
        `INSERT INTO messages (account_id, folder, uid, message_id, sender_verified, sender_failed)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [account, from, ++uid, `<v${uid}@x>`, verified, failed],
      );
      const [row] = await ownedMessages(t.db, user, [rows[0].id]);
      return { row: row as OwnedMessage, messageId: `<v${uid}@x>` };
    };
    const ways = {
      one: (row: OwnedMessage, dest: string) => relocate(ctx, row, dest, ++uid, false),
      inPlace: (row: OwnedMessage, dest: string) => relocate(ctx, row, dest, ++uid, true),
      bulk: (row: OwnedMessage, dest: string) => relocateMany(ctx, [{ row, newUid: ++uid }], dest),
    };
    for (const [way, move] of Object.entries(ways)) {
      for (const [from, dest, kept] of [
        ['INBOX', 'Projects', true],
        ['INBOX', 'Pourriels', false],
        ['Pourriels', 'INBOX', false],
        ['Tri', 'INBOX', false],
      ] as const) {
        for (const [verified, failed] of [
          [true, false],
          [false, true],
        ] as const) {
          const { row, messageId } = await mail(from, verified, failed);
          await move(row, dest);
          const { rows } = await t.pool.query(
            'SELECT folder, sender_verified AS v, sender_failed AS f FROM messages WHERE message_id = $1',
            [messageId],
          );
          expect(rows, `${way} ${from} to ${dest}`).toEqual([
            { folder: dest, v: kept ? verified : null, f: kept ? failed : null },
          ]);
        }
      }
    }
  });
});

describe('relocateMany', () => {
  it('leaves the rows as moving them one by one does, a synced row at the new UID included', async () => {
    const ctx = { db: t.db } as never;
    const one = await scenario('DestOne');
    for (const m of one.moves) await relocate(ctx as never, m.row, one.dest, m.newUid, false);
    const many = await scenario('DestMany');
    await relocateMany(ctx, many.moves, many.dest);
    const a = await state(one.n);
    const b = await state(many.n);
    expect(b).toEqual(a);
    // 4 moved rows: 3 re-inserted + 1 merged into the synced row (which took the category and thread); INBOX is empty of them.
    expect(b.filter((r) => r.folder === 'Dest')).toHaveLength(4);
    expect(b.filter((r) => r.folder === 'INBOX')).toHaveLength(0);
    expect(b.find((r) => r.subject === 'synced')).toMatchObject({ category: 'updates', thread_id: 'thn' });
    // The pins of the first and the third moved rows are on their new rows, and only there.
    expect(b.filter((r) => r.pinned).map((r) => r.slot)).toEqual([1, 3]);
  });

  it.runIf(process.env.PLIMAIL_TEST_DATABASE_URL)(
    'costs the same number of statements for 4 rows as for 40',
    async () => {
      const ctx = { db: t.db } as never;
      const count = async (rows: number, oneByOne = false) => {
        const ids: string[] = [];
        for (let i = 0; i < rows; i++) {
          const r = await t.pool.query(
            `INSERT INTO messages (account_id, folder, uid, message_id, subject) VALUES ($1, 'INBOX', $2, $3, 's') RETURNING id`,
            [account, 900000 + seq * 1000 + i, `<c${seq}.${i}@x>`],
          );
          ids.push(r.rows[0].id);
        }
        seq++;
        const owned = await ownedMessages(t.db, user, ids);
        const moves = owned.map((row, i) => ({ row, newUid: 5000000 + seq * 1000 + i }));
        let n = 0;
        const original = pg.Client.prototype.query as (...a: unknown[]) => unknown;
        (pg.Client.prototype as unknown as { query: unknown }).query = function (
          this: unknown,
          ...a: unknown[]
        ) {
          n++;
          return original.apply(this, a);
        };
        try {
          if (oneByOne) for (const m of moves) await relocate(ctx as never, m.row, 'Bulk', m.newUid, false);
          else await relocateMany(ctx, moves, 'Bulk');
        } finally {
          (pg.Client.prototype as unknown as { query: unknown }).query = original;
        }
        return n;
      };
      expect(await count(40)).toBe(await count(4));
      // 40 rows one by one: a transaction each.
      expect(await count(40, true)).toBeGreaterThan(40 * 4);
    },
  );
});
