import type { Database, PendingFlagPushesTable } from '@plimail/core';
import type { PendingPushStore, PendingRow, PendingWrite } from '../actions/index.ts';

const columns = (row: PendingWrite) => ({
  account_id: row.accountId,
  folder: row.folder,
  uid: row.uid,
  uid_validity: row.uidValidity,
  message_id: row.messageId,
  add_flags: row.addFlags,
  remove_flags: row.removeFlags,
  uid_ceiling: row.uidCeiling,
  attempts: row.attempts,
  created_at: row.createdAt,
});

const num = (v: string | null) => (v === null ? null : Number(v));

/** `pending_flag_pushes` (migration 0005 of @plimail/core). */
export function createPendingPushStore(database: Database): PendingPushStore {
  const tables = () => database.withTables<{ pending_flag_pushes: PendingFlagPushesTable }>();
  return {
    async insert(row) {
      const { id } = await tables()
        .insertInto('pending_flag_pushes')
        .values(columns(row))
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(id);
    },

    async update(id, row) {
      const res = await tables()
        .updateTable('pending_flag_pushes')
        .set(columns(row))
        .where('id', '=', id)
        // the row of one account is never rewritten as another's
        .where('account_id', '=', row.accountId)
        .executeTakeFirst();
      return Number(res.numUpdatedRows) > 0;
    },

    async remove(id) {
      await tables().deleteFrom('pending_flag_pushes').where('id', '=', id).execute();
    },

    async load(accountId) {
      const rows = await tables()
        .selectFrom('pending_flag_pushes')
        .selectAll()
        .where('account_id', '=', accountId)
        .orderBy('id')
        .execute();
      return rows.map(
        (r): PendingRow => ({
          id: String(r.id),
          accountId: r.account_id,
          folder: r.folder,
          uid: num(r.uid),
          uidValidity: num(r.uid_validity),
          messageId: r.message_id,
          addFlags: r.add_flags,
          removeFlags: r.remove_flags,
          uidCeiling: num(r.uid_ceiling),
          attempts: r.attempts,
          createdAt: r.created_at,
        }),
      );
    },
  };
}
