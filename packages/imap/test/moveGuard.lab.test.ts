import { createDb } from '@plimail/core';
import { connect, labUser, OtherClient } from '@plimail/lab';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type FolderSyncOptions,
  holdDestinations,
  MoveGuards,
  moveMessages,
  type SyncDeps,
  syncFolder,
  type WithClient,
} from '../src/index.ts';

// I6 on Dovecot: a sync of the source and of the destination runs between the IMAP MOVE and the update
// of the row, the window the API's relocation (or an inbox rule) leaves open. u3, own folders.
const lease = labUser('moveguard');
const USER = lease.user;
afterAll(() => lease.dispose());
const SRC = 'GuardSrc';
const DST = 'GuardDst';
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

const withClient: WithClient = async (_account, fn) => {
  const client = await connect({ user: USER });
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => {});
  }
};
const fast: FolderSyncOptions = {
  backfill: { batchSize: 100, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 15 },
};
const unique = () => `${Date.now()}.${Math.random().toString(36).slice(2)}@lab.test`;
const mail = (id: string) =>
  `Message-ID: <${id}>\r\nFrom: Other <other@lab.test>\r\nTo: u3@lab.test\r\nSubject: guard\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nbody\r\n`;

describe.skipIf(!url)('move guard on Dovecot (I6)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let accountId = '';
  let other: OtherClient;

  const rowsOf = (messageId: string) =>
    db
      .selectFrom('messages')
      .select(['id', 'folder', 'uid', 'category'])
      .where('account_id', '=', accountId)
      .where('message_id', '=', `<${messageId}>`)
      .execute();

  /** The API's relocation with a known UID: a row a sync put there goes, the moved row takes its place. */
  async function repoint(id: string, dest: string, newUid: number) {
    await db.transaction().execute(async (trx) => {
      await trx
        .deleteFrom('messages')
        .where('account_id', '=', accountId)
        .where('folder', '=', dest)
        .where('uid', '=', String(newUid))
        .where('id', '<>', id)
        .execute();
      await trx
        .updateTable('messages')
        .set({ folder: dest, uid: String(newUid) })
        .where('id', '=', id)
        .execute();
    });
  }

  /**
   * Moves one message from SRC to DST the way a caller does (hold, MOVE, update the row, release), with
   * both folders synced in the pause between the MOVE and the update. Both syncs re-read the full UID
   * set, as the periodic membership check does.
   */
  async function raceMove(guards: MoveGuards | null) {
    const id = unique();
    await other.add(SRC, mail(id));
    const deps: SyncDeps = {
      db,
      withClient,
      log: silent,
      emit: () => {},
      ...(guards ? { moveGuard: guards } : {}),
    };
    await syncFolder(deps, accountId, SRC, fast);
    await syncFolder(deps, accountId, DST, fast);
    const [row] = await rowsOf(id);
    if (!row) throw new Error('the first sync did not file the message');
    await db.updateTable('messages').set({ category: 'receipts' }).where('id', '=', row.id).execute();

    const ref = { accountId, folder: SRC, uid: Number(row.uid), messageId: `<${id}>` };
    const hold = guards?.hold([ref]);
    try {
      const out = await moveMessages(withClient, [ref], DST);
      const newUid = out.moved[0]?.newUid;
      if (typeof newUid !== 'number') throw new Error('Dovecot gave no COPYUID');
      if (hold) holdDestinations(hold, out.moved, DST);

      // the pause: both folders sync while the row still names the source UID
      await pool.query(
        `UPDATE folders SET status_synced_at = now() - interval '1 hour' WHERE account_id = $1`,
        [accountId],
      );
      const [src, dst] = await Promise.all([
        syncFolder(deps, accountId, SRC, fast),
        syncFolder(deps, accountId, DST, fast),
      ]);

      await repoint(row.id, DST, newUid);
      return { id, rowId: row.id, newUid, src, dst };
    } finally {
      hold?.release();
    }
  }

  beforeAll(async () => {
    const probe = await connect({ user: USER });
    try {
      for (const f of [SRC, DST]) {
        if ((await probe.list()).some((m) => m.path === f)) await probe.mailboxDelete(f);
        await probe.mailboxCreate(f);
      }
    } finally {
      await probe.logout().catch(() => {});
    }
    other = await OtherClient.open({ user: USER });
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('guard-lab-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'u3', 'u3@lab.test') RETURNING id`,
      [u.rows[0].id],
    );
    accountId = a.rows[0].id;
  }, 60_000);

  beforeEach(async () => {
    await sql`DELETE FROM messages WHERE account_id = ${accountId}`.execute(db);
  });

  afterAll(async () => {
    await other?.close();
    const probe = await connect({ user: USER });
    for (const f of [SRC, DST]) await probe.mailboxDelete(f).catch(() => {});
    await probe.logout().catch(() => {});
    await pool.query('DELETE FROM users WHERE id = (SELECT user_id FROM email_accounts WHERE id = $1)', [
      accountId,
    ]);
    await db.destroy();
  });

  it('without a hold, the race loses the row: the source sync deletes it, the destination files a copy', async () => {
    const r = await raceMove(null);
    expect(r.src.deleted).toBe(1);
    expect(r.dst.inserted).toBe(1);
    // the repoint then dropped the synced copy and updated a row that no longer existed
    expect(await rowsOf(r.id)).toEqual([]);
  });

  it('with a hold, the row survives once, at its new UID, with what only Plimail knew', async () => {
    const resynced: string[] = [];
    const guards = new MoveGuards({ resync: (_a, folder) => resynced.push(folder) });
    const r = await raceMove(guards);
    expect(r.src).toMatchObject({ deleted: 0, complete: false });
    expect(r.dst).toMatchObject({ inserted: 0, complete: false });
    expect(await rowsOf(r.id)).toEqual([
      { id: r.rowId, folder: DST, uid: String(r.newUid), category: 'receipts' },
    ]);

    // released: both folders are asked for again, and a sync of each settles on the same single row
    expect(resynced.sort()).toEqual([DST, SRC]);
    const deps: SyncDeps = { db, withClient, log: silent, emit: () => {}, moveGuard: guards };
    const [src, dst] = await Promise.all([
      syncFolder(deps, accountId, SRC, fast),
      syncFolder(deps, accountId, DST, fast),
    ]);
    expect(src).toMatchObject({ complete: true, deleted: 0 });
    expect(dst).toMatchObject({ complete: true, inserted: 0 });
    expect(await rowsOf(r.id)).toEqual([
      { id: r.rowId, folder: DST, uid: String(r.newUid), category: 'receipts' },
    ]);
  });
});
