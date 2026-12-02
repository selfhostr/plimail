// Additive schema changes of the new backend (no data migration, docs/PLAN.md). Each statement is
// idempotent and runs at startup, so the database the old backend left works as is, and the old
// backend still runs on it after a rollback (it ignores the extra table).
import { CORE_MIGRATIONS, type Database } from '@plimail/core';
import { sql } from 'kysely';

export type Migration = { name: string; statements: string[] };

// apps/api and @plimail/core share one numbering (0006 and 0007 are core's): the name gives the order.
const APP_MIGRATIONS: Migration[] = [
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
  {
    // specs/api/address-books.md: remote CardDAV address books (V1.1, new: the old backend had none). The
    // account password is encrypted like a CalDAV one; `sync_state` is @plimail/carddav's SyncState as is;
    // a card keeps its vCard text (written back with what Plimail does not model) and a summary for lists
    // and recipient suggestions. The old backend ignores the three tables after a rollback.
    name: '0008_carddav_address_books',
    statements: [
      `CREATE TABLE IF NOT EXISTS carddav_accounts (
        id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name          TEXT NOT NULL,
        server_url    TEXT NOT NULL,
        username      TEXT NOT NULL,
        password      TEXT NOT NULL,
        last_sync_at  TIMESTAMPTZ,
        last_error    TEXT,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (user_id, server_url, username)
      )`,
      `CREATE TABLE IF NOT EXISTS carddav_books (
        id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        account_id   UUID NOT NULL REFERENCES carddav_accounts(id) ON DELETE CASCADE,
        user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        url          TEXT NOT NULL,
        name         TEXT NOT NULL,
        description  TEXT,
        read_only    BOOLEAN NOT NULL DEFAULT FALSE,
        sync_state   JSONB,
        last_error   TEXT,
        UNIQUE (account_id, url)
      )`,
      `CREATE TABLE IF NOT EXISTS carddav_cards (
        id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        book_id   UUID NOT NULL REFERENCES carddav_books(id) ON DELETE CASCADE,
        user_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        href      TEXT NOT NULL,
        href_key  TEXT NOT NULL,
        etag      TEXT,
        vcard     TEXT NOT NULL,
        summary   JSONB NOT NULL,
        UNIQUE (book_id, href_key)
      )`,
      'CREATE INDEX IF NOT EXISTS carddav_accounts_user_idx ON carddav_accounts (user_id)',
      'CREATE INDEX IF NOT EXISTS carddav_books_user_idx ON carddav_books (user_id)',
      'CREATE INDEX IF NOT EXISTS carddav_cards_user_idx ON carddav_cards (user_id)',
    ],
  },
];

/**
 * Every migration, apps/api's and the mail engine's (@plimail/core: pending_flag_pushes, ...), run in the
 * order of their names. Each one only creates its own tables, so a later app migration may follow a core one.
 */
export const MIGRATIONS: Migration[] = [...APP_MIGRATIONS, ...CORE_MIGRATIONS].sort((a, b) =>
  a.name.localeCompare(b.name),
);

// Distinct from the base schema lock in baseline.ts: two replicas starting together run the migrations one
// after the other (CREATE TABLE IF NOT EXISTS alone can still fail when two sessions race on it).
const LOCK_KEY = 7_361_204_919;

/**
 * Runs MIGRATIONS in order in one transaction under an advisory lock: all or nothing, serialized across
 * processes, and a no-op on a database that already has everything. There is no migrations table, the
 * statements themselves are idempotent.
 */
export async function applyMigrations(db: Database): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(${LOCK_KEY})`.execute(trx);
    for (const m of MIGRATIONS) {
      for (const statement of m.statements) await sql.raw(statement).execute(trx);
    }
  });
}
