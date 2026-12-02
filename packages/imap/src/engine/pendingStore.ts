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

/** Postgres `undefined_table`. */
const UNDEFINED_TABLE = '42P01';
const RECHECK_MS = 10 * 60_000;
/** The id of a change kept in memory only: it has no row to update or remove. */
const IN_MEMORY = 'in-memory';

const isMissingTable = (err: unknown) => (err as { code?: unknown } | null)?.code === UNDEFINED_TABLE;

export type PendingStoreOptions = {
  log?: { warn(fields: Record<string, unknown>, message: string): void };
  /** How long to go without asking the database again once the table is missing. Default 10 minutes. */
  recheckMs?: number;
  now?: () => number;
};

/**
 * `pending_flag_pushes` (migration 0006 of @plimail/core). Without that migration the store keeps nothing
 * and says so once per process, instead of failing on every queued change; it asks the database again
 * every `recheckMs`, so it takes over by itself once the migration is applied.
 */
export function createPendingPushStore(database: Database, opts: PendingStoreOptions = {}): PendingPushStore {
  const tables = () => database.withTables<{ pending_flag_pushes: PendingFlagPushesTable }>();
  const now = opts.now ?? Date.now;
  const recheckMs = opts.recheckMs ?? RECHECK_MS;
  let missingSince: number | null = null;
  let warned = false;

  /** Runs `fn` against the table; `fallback` when it is missing (and not yet due for another look). */
  async function guard<T>(fn: () => Promise<T>, fallback: () => T): Promise<T> {
    if (missingSince !== null && now() - missingSince < recheckMs) return fallback();
    try {
      const out = await fn();
      missingSince = null;
      return out;
    } catch (err) {
      if (!isMissingTable(err)) throw err;
      missingSince = now();
      if (!warned) {
        warned = true;
        opts.log?.warn(
          { err },
          'pending_flag_pushes is missing (core migration 0006 is not applied): flag changes the server has not confirmed are kept in memory only and are lost on restart; checking again every 10 minutes',
        );
      }
      return fallback();
    }
  }

  return {
    insert: (row) =>
      guard(
        async () => {
          const { id } = await tables()
            .insertInto('pending_flag_pushes')
            .values(columns(row))
            .returning('id')
            .executeTakeFirstOrThrow();
          return String(id);
        },
        () => IN_MEMORY,
      ),

    // false makes the journal insert a row, which is what a table that has appeared since needs
    update: (id, row) =>
      id === IN_MEMORY
        ? Promise.resolve(false)
        : guard(
            async () => {
              const res = await tables()
                .updateTable('pending_flag_pushes')
                .set(columns(row))
                .where('id', '=', id)
                // the row of one account is never rewritten as another's
                .where('account_id', '=', row.accountId)
                .executeTakeFirst();
              return Number(res.numUpdatedRows) > 0;
            },
            () => false,
          ),

    remove: (id) =>
      id === IN_MEMORY
        ? Promise.resolve()
        : guard(
            async () => {
              await tables().deleteFrom('pending_flag_pushes').where('id', '=', id).execute();
            },
            () => undefined,
          ),

    load: (accountId) =>
      guard(
        async () => {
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
        () => [],
      ),
  };
}
