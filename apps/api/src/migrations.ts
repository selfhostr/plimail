// Additive schema changes of the new backend (no data migration, docs/PLAN.md). Each statement is
// idempotent and runs at startup, so the database the old backend left works as is, and the old
// backend still runs on it after a rollback (it ignores the extra table).
import type { Database } from '@plimail/core';
import { sql } from 'kysely';

export type Migration = { name: string; statements: string[] };

export const MIGRATIONS: Migration[] = [
  {
    // specs/api/auth.md#storage-in-postgres: sessions move from Redis to Postgres.
    name: '0001_sessions',
    statements: [
      `CREATE TABLE IF NOT EXISTS sessions (
        id          TEXT PRIMARY KEY,
        user_id     UUID REFERENCES users(id) ON DELETE CASCADE,
        data        JSONB NOT NULL,
        expires_at  TIMESTAMPTZ NOT NULL,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      'CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions (user_id)',
      'CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions (expires_at)',
    ],
  },
];

export async function applyMigrations(db: Database): Promise<void> {
  for (const m of MIGRATIONS) {
    for (const statement of m.statements) await sql.raw(statement).execute(db);
  }
}
