// Which folders of an account are synced (specs/api/accounts.md#accountssetsyncedfolders). Stored as the
// folders left out (`folder_sync_exclusions`, core migration 0009): no row means synced, so a folder that
// appears later is synced, and the old backend, which ignores the table, syncs everything after a rollback.
import type { Database, FolderSyncExclusionsTable } from '@plimail/core';

type Tables = { folder_sync_exclusions: FolderSyncExclusionsTable };

/** INBOX is case-insensitive (RFC 3501 5.1) and always synced. */
export const isInbox = (path: string): boolean => path.toUpperCase() === 'INBOX';

export type SetSyncedResult = { ok: true } | { ok: false; notFound: true } | { ok: false; unknown: string };

/**
 * Replaces the account's choice in one transaction. The account must be the user's (INV-24); every path
 * must be a folder of the account, INBOX aside. The account row is locked so two saves do not interleave.
 */
export async function setSyncedFolders(
  db: Database,
  userId: string,
  accountId: string,
  paths: readonly string[],
): Promise<SetSyncedResult> {
  return db.transaction().execute(async (trx) => {
    const account = await trx
      .selectFrom('email_accounts')
      .select('id')
      .where('id', '=', accountId)
      .where('user_id', '=', userId)
      .forUpdate()
      .executeTakeFirst();
    if (!account) return { ok: false, notFound: true };
    const folders = await trx
      .selectFrom('folders')
      .select('path')
      .where('account_id', '=', account.id)
      .execute();
    const known = new Set(folders.map((f) => f.path));
    const wanted = new Set(paths);
    const unknown = [...wanted].find((p) => !isInbox(p) && !known.has(p));
    if (unknown !== undefined) return { ok: false, unknown };
    const left = [...known].filter((p) => !isInbox(p) && !wanted.has(p));
    const t = trx.withTables<Tables>();
    await t.deleteFrom('folder_sync_exclusions').where('account_id', '=', account.id).execute();
    if (left.length > 0) {
      await t
        .insertInto('folder_sync_exclusions')
        .values(left.map((path) => ({ account_id: account.id, path })))
        .execute();
    }
    return { ok: true };
  });
}

/** The paths the account does not sync (for `mail.listFolders`). */
export async function excludedPaths(db: Database, accountId: string): Promise<Set<string>> {
  const rows = await db
    .withTables<Tables>()
    .selectFrom('folder_sync_exclusions')
    .select('path')
    .where('account_id', '=', accountId)
    .execute();
  return new Set(rows.map((r) => r.path));
}
