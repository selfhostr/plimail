// Additive tables of the mail engine. Same rules as the migrations of apps/api: every statement is
// idempotent and runs at each start (apps/api wraps them in one transaction under a lock), so a crash
// halfway is redone by the next start, and the old backend still runs on the database (it ignores the extra table).
import { type ColumnType, type Generated, sql } from 'kysely';
import type { Database } from './db.ts';

export type Migration = { name: string; statements: string[] };

/**
 * `pending_flag_pushes`: a flag change the user made that the IMAP server has not confirmed yet, so it
 * survives a restart. One row per change: either one message (`uid` set: one flag in `add_flags` or
 * `remove_flags`) or a whole folder up to `uid_ceiling` (mark all read). Deleted once the server took it,
 * or when it is given up. Read it through `db.withTables<{ pending_flag_pushes: PendingFlagPushesTable }>()`.
 */
export type PendingFlagPushesTable = {
  id: Generated<string>;
  account_id: string;
  folder: string;
  uid: ColumnType<string | null, number | null, number | null>;
  uid_validity: ColumnType<string | null, number | null, number | null>;
  message_id: string | null;
  add_flags: ColumnType<string[], string[], string[]>;
  remove_flags: ColumnType<string[], string[], string[]>;
  uid_ceiling: ColumnType<string | null, number | null, number | null>;
  attempts: ColumnType<number, number | undefined, number>;
  created_at: ColumnType<Date, Date | undefined, Date>;
};

/**
 * `folder_sync_exclusions`: the folders of an account the user chose not to sync
 * (`PUT /api/accounts/:id/synced-folders`). No row means the folder is synced, so a folder that appears later
 * is synced, INBOX is never listed, and the old backend, which ignores the table, syncs everything after a
 * rollback. Keyed by path, not by folder row, so the choice outlives a folder row the sync drops and makes
 * again. Read it through `db.withTables<{ folder_sync_exclusions: FolderSyncExclusionsTable }>()`.
 */
export type FolderSyncExclusionsTable = {
  account_id: string;
  path: string;
  created_at: ColumnType<Date, Date | undefined, Date>;
};

export const CORE_MIGRATIONS: Migration[] = [
  {
    // 0003 and 0004 are taken by apps/api (#110), 0005 too (#153).
    name: '0006_pending_flag_pushes',
    statements: [
      `CREATE TABLE IF NOT EXISTS pending_flag_pushes (
        id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        account_id    UUID NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
        folder        TEXT NOT NULL,
        uid           BIGINT,
        uid_validity  BIGINT,
        message_id    TEXT,
        add_flags     TEXT[] NOT NULL DEFAULT '{}',
        remove_flags  TEXT[] NOT NULL DEFAULT '{}',
        uid_ceiling   BIGINT,
        attempts      INTEGER NOT NULL DEFAULT 0,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT pending_flag_pushes_one_target CHECK ((uid IS NULL) <> (uid_ceiling IS NULL))
      )`,
      'CREATE INDEX IF NOT EXISTS pending_flag_pushes_account_idx ON pending_flag_pushes (account_id)',
    ],
  },
  {
    // 0007 and 0008 are taken by open PRs (#187 search functions, #196 address books).
    name: '0009_folder_sync_exclusions',
    statements: [
      `CREATE TABLE IF NOT EXISTS folder_sync_exclusions (
        account_id  UUID NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
        path        VARCHAR(500) NOT NULL,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (account_id, path)
      )`,
    ],
  },
];

/** Applies CORE_MIGRATIONS in order (the tests' databases, which load only the schema dump). */
export async function applyCoreMigrations(db: Database): Promise<void> {
  for (const m of CORE_MIGRATIONS) {
    for (const statement of m.statements) await sql.raw(statement).execute(db);
  }
}
