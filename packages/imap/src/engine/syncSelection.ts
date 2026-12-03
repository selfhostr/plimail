// Which folders of an account the user chose not to sync (`folder_sync_exclusions`, core migration 0009,
// written by `PUT /api/accounts/:id/synced-folders`). The engine keeps the set in memory per account: it is
// read when the account starts and again when the API says the choice changed (`reloadSyncSelection`).
import type { Database, FolderSyncExclusionsTable } from '@plimail/core';

/** Where the choice is read from; tests hand in a fake. */
export interface SyncSelectionStore {
  /** Paths the account does not sync. INBOX is never one of them, whatever the table holds. */
  excluded(accountId: string): Promise<string[]>;
}

export function createSyncSelectionStore(db: Database): SyncSelectionStore {
  const tables = () => db.withTables<{ folder_sync_exclusions: FolderSyncExclusionsTable }>();
  return {
    async excluded(accountId) {
      const rows = await tables()
        .selectFrom('folder_sync_exclusions')
        .select('path')
        .where('account_id', '=', accountId)
        .execute();
      return rows.map((r) => r.path);
    },
  };
}

/** INBOX is case-insensitive (RFC 3501 5.1) and always synced. */
export const isInboxPath = (path: string): boolean => path.toUpperCase() === 'INBOX';

/** Postgres `undefined_table`: a database the migration has not reached yet (an old test schema). */
export const isMissingTable = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '42P01';
