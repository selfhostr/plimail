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
  {
    // Defaults of the old backend's `system_settings` rows, which its migrations inserted and the schema
    // dump (packages/core/test/schema.sql) does not carry. A fresh install, a staging or a test database
    // starts without them: no Register button, `admin.getSettings` short of keys. DO NOTHING keeps any
    // value an admin already set, on every restart. The old backend also had a `custom_css` and a
    // `backup_include_mail` setting but never inserted them, so they stay absent until saved.
    name: '0002_default_system_settings',
    statements: [
      `INSERT INTO system_settings (key, value, updated_at) VALUES
        ('registration_open', 'true', NOW()),
        ('internal_auth_disabled', 'false', NOW()),
        ('auth_max_attempts', '10', NOW()),
        ('auth_window_minutes', '15', NOW()),
        ('mfa_enforcement', 'off', NOW()),
        ('mfa_device_trust', '30d', NOW()),
        ('allow_private_hosts', 'false', NOW()),
        ('allow_insecure_tls', 'false', NOW()),
        ('allow_nonstandard_ports', 'false', NOW()),
        ('api_tokens_enabled', 'false', NOW())
      ON CONFLICT (key) DO NOTHING`,
    ],
  },
  {
    // Decision on #49 (option A): `messages.is_deleted` was nullable, so every read wrote
    // `coalesce(is_deleted, false) = false` and the partial indexes declared `WHERE is_deleted = false`
    // (idx_messages_list, ...) were never used. NULL is false, then the column cannot hold NULL again.
    // Both statements are no-ops once the column is NOT NULL (this file has no applied-versions table: each
    // statement must be safe on every start). Two statements so the bulk of the work holds only row locks:
    // the first rewrites the NULL rows in one pass without a table lock; the second takes the table lock
    // for the final sweep (rows written meanwhile) and the ALTER, which scans the table once (milliseconds
    // on 50k rows). If a NULL still gets in, SET NOT NULL fails and startup stops: loud, nothing is lost.
    name: '0003_messages_is_deleted_not_null',
    statements: [
      `DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema()
                   AND table_name = 'messages' AND column_name = 'is_deleted' AND is_nullable = 'YES') THEN
          UPDATE messages SET is_deleted = false WHERE is_deleted IS NULL;
        END IF;
      END $$`,
      `DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema()
                   AND table_name = 'messages' AND column_name = 'is_deleted' AND is_nullable = 'YES') THEN
          LOCK TABLE messages IN SHARE ROW EXCLUSIVE MODE;
          UPDATE messages SET is_deleted = false WHERE is_deleted IS NULL;
          ALTER TABLE messages ALTER COLUMN is_deleted SET DEFAULT false, ALTER COLUMN is_deleted SET NOT NULL;
        END IF;
      END $$`,
    ],
  },
  {
    // Decision on #49: one account per recovery address (#102 already refuses a second holder with a 409
    // and sends no reset link while several share one). Addresses that are already shared are resolved
    // here: the OLDEST account (created_at, then id) keeps it, the others lose it, and every address taken
    // away is recorded with the account that kept it in `recovery_email_displaced`, so an admin can tell
    // the users and nothing is unrecoverable. Their pending reset links and sign-in codes are dropped, as
    // when an address is changed. All in one transaction (one DO block): if the index still cannot be
    // built, nothing is changed and startup stops with the database error. Skipped once the index exists.
    // The old backend ignores the extra table; after a rollback to it, saving an already used address
    // fails on the index (a 500 there) instead of silently sharing it.
    name: '0004_users_recovery_email_unique',
    statements: [
      `DO $$
      DECLARE moved integer;
      BEGIN
        IF to_regclass('users_recovery_email_lower_key') IS NOT NULL THEN RETURN; END IF;
        LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE;
        CREATE TABLE IF NOT EXISTS recovery_email_displaced (
          user_id       UUID NOT NULL,
          email         TEXT NOT NULL,
          kept_user_id  UUID NOT NULL,
          displaced_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        WITH ranked AS (
          SELECT id, recovery_email,
                 first_value(id) OVER w AS kept_id,
                 row_number() OVER w AS rn
          FROM users
          WHERE recovery_email IS NOT NULL
          WINDOW w AS (PARTITION BY lower(recovery_email) ORDER BY created_at NULLS LAST, id)
        ), gone AS (
          UPDATE users u SET recovery_email = NULL
          FROM ranked r WHERE u.id = r.id AND r.rn > 1
          RETURNING r.id, r.recovery_email AS email, r.kept_id
        ), logged AS (
          INSERT INTO recovery_email_displaced (user_id, email, kept_user_id)
          SELECT id, email, kept_id FROM gone RETURNING user_id
        ), t1 AS (
          DELETE FROM password_reset_tokens WHERE user_id IN (SELECT user_id FROM logged)
        ), t2 AS (
          DELETE FROM email_otp_tokens WHERE user_id IN (SELECT user_id FROM logged)
        )
        SELECT count(*) INTO moved FROM logged;
        IF moved > 0 THEN
          RAISE WARNING 'recovery_email: % duplicate address(es) removed from the newer accounts, see table recovery_email_displaced', moved;
        END IF;
        CREATE UNIQUE INDEX users_recovery_email_lower_key ON users (lower(recovery_email)) WHERE recovery_email IS NOT NULL;
      END $$`,
    ],
  },
  {
    // specs/api/auth.md#authupdaterecoveryemail: a new recovery address waits here until the link mailed
    // to it is opened. Beside `users`, so a pending address is not under the unique index on
    // lower(users.recovery_email); the old backend ignores the table after a rollback.
    name: '0005_recovery_email_changes',
    statements: [
      `CREATE TABLE IF NOT EXISTS recovery_email_changes (
        user_id         UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        email           VARCHAR(255) NOT NULL,
        previous_email  VARCHAR(255),
        token_hash      TEXT NOT NULL UNIQUE,
        expires_at      TIMESTAMPTZ NOT NULL,
        created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
    ],
  },
];

export async function applyMigrations(db: Database): Promise<void> {
  for (const m of MIGRATIONS) {
    for (const statement of m.statements) await sql.raw(statement).execute(db);
  }
}
