// Schema changes of the new backend, run at startup. Each statement is idempotent (there is no applied-
// versions table), so the database the old backend left works as is, and the old backend still runs on it
// after a rollback (it ignores the extra tables). They only add, except 0003 and 0004, the one data
// migration agreed on #49 (option A, https://github.com/selfhostr/plimail/issues/49#issuecomment-7321830393):
// NULL `messages.is_deleted` become false, and duplicate recovery addresses are resolved. See the cutover gates
// (G4, Migrations) for what to count and backfill before the cutover.
import {
  buildConcurrentIndexes,
  CORE_MIGRATIONS,
  type Database,
  IndexBuildStopped,
  type Logger,
  searchSetupGaps,
} from '@plimail/core';
import { sql } from 'kysely';
import {
  isLockTimeout,
  lockedTable,
  lockHolders,
  lockTimeoutMessage,
  MigrationLockTimeoutError,
  recordStatement,
  statementNeeded,
} from './migrationLocks.ts';
import {
  SYNC_CHANGES_STATEMENTS,
  SYNC_MORE_STATEMENTS,
  SYNC_SENDER_VERIFIED_TRIGGER,
  SYNC_TRUNCATE_STATEMENTS,
} from './sync/schema.ts';

export { MigrationLockTimeoutError } from './migrationLocks.ts';

export type Migration = { name: string; statements: string[] };

/** Size of the avatar palette (packages/tokens/src/avatarColors.ts keeps the colours; a test keeps both equal). */
export const AVATAR_COLOR_COUNT = 12;

// apps/api and @plimail/core share one numbering (0006 and 0015 are core's): the name gives the order.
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
    // Decision on #49 (option A): `messages.is_deleted` was nullable, so every read wrote
    // `coalesce(is_deleted, false) = false` and the partial indexes declared `WHERE is_deleted = false`
    // (idx_messages_list, ...) were never used. NULL is false, then the column cannot hold NULL again. The
    // old backend never writes NULL there (its INSERTs omit the column, its UPDATEs set true or false), so it
    // keeps working after a rollback.
    // One DO block, one transaction, a no-op once the column is NOT NULL. It takes ACCESS EXCLUSIVE on
    // `messages` first (SET NOT NULL needs it anyway; taking it up front avoids upgrading a lock mid-way), so
    // nothing reads or writes `messages` until it commits. Harmless at startup, nothing else is connected.
    // Duration: two scans of `messages` plus about 0.19 ms per NULL row (measured on #49: 36.8 s for 200 000
    // NULL rows). It runs before the server listens, so it counts against the cutover's HEALTH_TIMEOUT, and a
    // rollback.sh fired meanwhile starts the old backend while the UPDATE still runs server side (Postgres
    // does not cancel it when the client goes). With many NULL rows, backfill them in batches before the
    // cutover (apps/api/scripts/backfill-is-deleted.sql, safe while the old backend runs): this block then
    // only checks and sets NOT NULL. If a NULL still gets in, SET NOT NULL fails and startup stops: loud,
    // nothing is lost.
    name: '0003_messages_is_deleted_not_null',
    statements: [
      `DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema()
                   AND table_name = 'messages' AND column_name = 'is_deleted' AND is_nullable = 'YES') THEN
          LOCK TABLE messages IN ACCESS EXCLUSIVE MODE;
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
    // away is recorded with the account that kept it in `recovery_email_displaced`. Their pending reset
    // links and sign-in codes are dropped, as when an address is changed. All in one transaction (one DO
    // block, SHARE ROW EXCLUSIVE on `users`: reads go on, writes wait): if the index still cannot be built,
    // nothing is changed and startup stops with the database error. Skipped once the index exists.
    //
    // The admin learns about it from `logDisplacedRecoveryEmails` (a warning with the usernames at each
    // start while the table has rows). Side effects for a displaced account:
    // - no password reset by mail until the user sets a new address (confirmed by link, #153);
    // - with `mfa_enforcement = required` and no TOTP, sign-in used to mail a code to the recovery address;
    //   without one it falls back to `requiresMFAEnrollment`, that is TOTP enrollment after the password
    //   alone (routes/auth.ts, login). Tell those users before, or check them first.
    //
    // After a rollback the index stays and the old backend hits it on an address already used: 500 on
    // PATCH /profile/recovery-email, 409 "Username already taken" on the admin user edit (its handler maps
    // every 23505 to that text), and a registration through an invite whose address is already used fails
    // with the same 409. It no longer shares an address silently.
    //
    // `recovery_email_displaced` goes with its accounts (ON DELETE CASCADE; SET NULL for the one that kept
    // the address). Drop it once the users have been told and no return to the old backend with the shared
    // addresses is wanted. To give the addresses back (old backend only: the new one displaces them again at
    // its next start):
    //   DROP INDEX users_recovery_email_lower_key;
    //   UPDATE users u SET recovery_email = d.email FROM recovery_email_displaced d
    //     WHERE u.id = d.user_id AND u.recovery_email IS NULL;
    //   DROP TABLE recovery_email_displaced;
    name: '0004_users_recovery_email_unique',
    statements: [
      `DO $$ BEGIN
        IF to_regclass('users_recovery_email_lower_key') IS NOT NULL THEN RETURN; END IF;
        LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE;
        CREATE TABLE IF NOT EXISTS recovery_email_displaced (
          user_id       UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          email         TEXT NOT NULL,
          kept_user_id  UUID REFERENCES users(id) ON DELETE SET NULL,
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
          SELECT id, email, kept_id FROM gone
          ON CONFLICT (user_id) DO UPDATE
            SET email = EXCLUDED.email, kept_user_id = EXCLUDED.kept_user_id, displaced_at = NOW()
          RETURNING user_id
        ), t1 AS (
          DELETE FROM password_reset_tokens WHERE user_id IN (SELECT user_id FROM logged)
        )
        DELETE FROM email_otp_tokens WHERE user_id IN (SELECT user_id FROM logged);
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
  {
    // specs/api/accounts.md#accountsupdatenotificationfolders: the IMAP paths whose new mail sends a Web Push.
    // New in this backend (the old one pushed for INBOX only, with no setting). A table beside
    // `email_accounts` (no row = ['INBOX'], the old behaviour), so `email_accounts` is untouched and the old
    // backend ignores it after a rollback.
    name: '0010_account_notification_folders',
    statements: [
      `CREATE TABLE IF NOT EXISTS account_notification_folders (
        account_id  UUID PRIMARY KEY REFERENCES email_accounts(id) ON DELETE CASCADE,
        folders     TEXT[] NOT NULL
      )`,
    ],
  },
  {
    // specs/api/auth.md#totprecoverycodes: one row per TOTP recovery code (new: the old backend had none).
    // Only a keyed hash of each code is kept, plus a keyed hash of the TOTP secret the codes were made for,
    // so codes left behind by the old backend after a rollback (it ignores the table) never work with a
    // secret enabled later. Used codes keep their row (`used_at`) until the next set replaces them.
    name: '0011_totp_recovery_codes',
    statements: [
      `CREATE TABLE IF NOT EXISTS totp_recovery_codes (
        id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        code_hash    TEXT NOT NULL,
        secret_hash  TEXT NOT NULL,
        used_at      TIMESTAMPTZ,
        created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (user_id, code_hash)
      )`,
      // Instance-wide random keys, each stored encrypted under ENCRYPTION_KEY (`enc:v1`). Row
      // `totp_recovery_codes` is the HMAC key of the codes above, made on the first generation. A key
      // rotation re-encrypts `value`, so the codes survive it (a key derived from ENCRYPTION_KEY would not).
      `CREATE TABLE IF NOT EXISTS instance_keys (
        name         TEXT PRIMARY KEY,
        value        TEXT NOT NULL,
        created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
    ],
  },
  {
    // specs/api/auth.md#session-epoch: bumped by a password change, a reset or an admin password set; a
    // session signed in under an older value is revoked. A table beside `users` (no row = epoch 0), so
    // `users` is untouched and the old backend ignores it after a rollback.
    name: '0005_user_session_epochs',
    statements: [
      `CREATE TABLE IF NOT EXISTS user_session_epochs (
        user_id     UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        epoch       INTEGER NOT NULL DEFAULT 0,
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
    ],
  },
  {
    // specs/api/notifications.md: server notifications per user (an inbox rule that failed during a sync, an
    // AI quota). New table, new feature: the old backend ignores it after a rollback.
    name: '0013_user_notifications',
    statements: [
      `CREATE TABLE IF NOT EXISTS user_notifications (
        id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind        TEXT NOT NULL,
        at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        title       TEXT NOT NULL,
        detail      TEXT,
        account_id  UUID,
        ref         TEXT,
        read        BOOLEAN NOT NULL DEFAULT FALSE
      )`,
      'CREATE INDEX IF NOT EXISTS user_notifications_user_at_idx ON user_notifications (user_id, at DESC)',
      // One unread line per (kind, ref, detail): a repeat folds into it, even from concurrent adds.
      `CREATE UNIQUE INDEX IF NOT EXISTS user_notifications_unread_key ON user_notifications
        (user_id, kind, coalesce(ref, ''), md5(coalesce(detail, ''))) WHERE NOT read`,
    ],
  },
  {
    // Two read indexes on `messages`, measured on 250 000 rows (one account of 200 000 messages in 50 folders):
    // - `idx_messages_thread_page`: the threaded list (the default view) groups every listed message of the
    //   folder by thread before it pages. Its predicate is the list's WHERE (`is_deleted = false` and
    //   NOT_PLACEHOLDER of mail/store.ts, word for word: the planner only uses a partial index whose predicate
    //   the query implies, mail/indexes.test.ts checks it), and it carries every column that step reads, so
    //   the step is an index-only scan instead of reading the whole table: 157 ms to 49 ms on a 65 000
    //   message INBOX, 105 ms to 15 ms with the unread filter.
    // - `idx_messages_account_message_id_lower`: the second pass of mail.messageByMessageId (a Message-ID
    //   stored with another case in its domain, or not synced at all) compares `lower(message_id)` and read
    //   every message of the user: 80 ms to 1 ms on a miss.
    // A plain CREATE INDEX (the migrations run in one transaction, where CONCURRENTLY is not allowed): it
    // takes a SHARE lock on `messages` while it builds, so writes to `messages` wait and reads go on. It runs
    // at startup before the server listens; 0.35 s and 0.5 s for 250 000 rows
    // on the lab, so a few seconds per million rows plus reading the table from disk. Once built, IF NOT
    // EXISTS makes them a no-op. The old backend ignores them after a rollback (they only cost it a little
    // on writes); `DROP INDEX CONCURRENTLY` removes them.
    name: '0012_messages_read_indexes',
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_messages_thread_page ON messages (account_id, folder, thread_key, date)
        INCLUDE (is_starred, is_read)
        WHERE is_deleted = false
          AND NOT (message_id IS NULL AND (subject IS NULL OR subject = '(no subject)') AND coalesce(snippet, '') = '')`,
      `CREATE INDEX IF NOT EXISTS idx_messages_account_message_id_lower ON messages (account_id, lower(message_id))
        WHERE message_id IS NOT NULL`,
    ],
  },
  {
    // specs/api/ai.md#storage: per-user settings of the AI assistant (new: the old backend had one
    // instance-wide configuration in system_settings). Off by default; `api_key` is encrypted like the IMAP
    // passwords. The old backend ignores the table after a rollback.
    name: '0014_user_ai_settings',
    statements: [
      `CREATE TABLE IF NOT EXISTS user_ai_settings (
        user_id       UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        enabled       BOOLEAN NOT NULL DEFAULT FALSE,
        provider      TEXT,
        model         TEXT,
        base_url      TEXT,
        api_key       TEXT,
        translate_to  TEXT,
        updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
    ],
  },
  {
    // specs/api/calendar.md#sharing: a calendar shared with a person, by address (`email`, lower case), and
    // the read-only ICS link of a calendar. Two new tables, nothing existing touched: the old backend
    // ignores them after a rollback. They go with the calendar (ON DELETE CASCADE), so a calendar removed
    // from its account never leaves a link or a share behind.
    name: '0016_calendar_shares',
    statements: [
      `CREATE TABLE IF NOT EXISTS calendar_shares (
        id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        calendar_id  UUID NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
        email        TEXT NOT NULL,
        permission   TEXT NOT NULL DEFAULT 'read' CHECK (permission IN ('read', 'write')),
        status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active')),
        created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT calendar_shares_email_lower CHECK (email = lower(email))
      )`,
      'CREATE UNIQUE INDEX IF NOT EXISTS calendar_shares_calendar_email_key ON calendar_shares (calendar_id, email)',
      'CREATE INDEX IF NOT EXISTS calendar_shares_email_idx ON calendar_shares (email)',
      `CREATE TABLE IF NOT EXISTS calendar_public_links (
        calendar_id  UUID PRIMARY KEY REFERENCES calendars(id) ON DELETE CASCADE,
        token        TEXT NOT NULL UNIQUE,
        created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
    ],
  },
  {
    // specs/api/mail-send.md#mailsenduploadattachment: files the compose form uploaded once and names by id in
    // its drafts and sends. A new table; the old backend ignores it after a rollback. They go with the user, and
    // `expires_at` (24 h after the last use) lets the next upload sweep what nobody used.
    name: '0017_mail_attachment_uploads',
    statements: [
      `CREATE TABLE IF NOT EXISTS mail_attachment_uploads (
        id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        filename      TEXT NOT NULL,
        content_type  TEXT NOT NULL,
        size          INTEGER NOT NULL,
        data          BYTEA NOT NULL,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at    TIMESTAMPTZ NOT NULL
      )`,
      'CREATE INDEX IF NOT EXISTS mail_attachment_uploads_user_idx ON mail_attachment_uploads (user_id)',
      'CREATE INDEX IF NOT EXISTS mail_attachment_uploads_expires_idx ON mail_attachment_uploads (expires_at)',
    ],
  },
  {
    // specs/api/autoreply.md#storage: the out-of-office reply of each mail account, and who got one when (one
    // reply per sender every `interval_days`). Two new tables, nothing existing touched: the old backend
    // ignores them after a rollback. They go with the account (ON DELETE CASCADE).
    name: '0018_mail_autoreply',
    statements: [
      `CREATE TABLE IF NOT EXISTS mail_autoreply_settings (
        account_id     UUID PRIMARY KEY REFERENCES email_accounts(id) ON DELETE CASCADE,
        user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        enabled        BOOLEAN NOT NULL DEFAULT FALSE,
        start_date     DATE,
        end_date       DATE,
        time_zone      TEXT NOT NULL DEFAULT 'UTC',
        subject_mode   TEXT NOT NULL DEFAULT 'custom' CHECK (subject_mode IN ('custom', 'reply')),
        subject        TEXT NOT NULL DEFAULT '',
        body_text      TEXT NOT NULL DEFAULT '',
        body_html      TEXT,
        interval_days  INTEGER NOT NULL DEFAULT 7 CHECK (interval_days BETWEEN 1 AND 30),
        mode           TEXT NOT NULL DEFAULT 'auto' CHECK (mode IN ('auto', 'sieve', 'plimail')),
        engine         TEXT CHECK (engine IN ('sieve', 'plimail')),
        engine_reason  TEXT,
        enabled_at     TIMESTAMPTZ,
        scan_cursor    TIMESTAMPTZ,
        updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        sieve_pending  BOOLEAN NOT NULL DEFAULT FALSE,
        sieve_retry_at TIMESTAMPTZ,
        sieve_failed_pass TEXT
      )`,
      'CREATE INDEX IF NOT EXISTS mail_autoreply_settings_user_idx ON mail_autoreply_settings (user_id)',
      `CREATE TABLE IF NOT EXISTS mail_autoreply_log (
        account_id       UUID NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
        sender           TEXT NOT NULL,
        last_replied_at  TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (account_id, sender),
        CONSTRAINT mail_autoreply_log_sender_lower CHECK (sender = lower(sender))
      )`,
      'CREATE INDEX IF NOT EXISTS mail_autoreply_log_recent_idx ON mail_autoreply_log (account_id, last_replied_at)',
    ],
  },
  {
    // specs/api/calendar.md#sharing: the recipient of a share is the user it was bound to when it was made, not
    // whoever has a mail account with its address when it is read (an address is typed, never proved). A share
    // without a row here is for nobody: no user, or more than one, had the address then. New tables only, the
    // old backend ignores them after a rollback. Shares made before are bound once, to the one user holding the
    // address: the marker table makes later starts skip it, or a later claim of the address would still take
    // a share. Everything here runs in the one migration transaction.
    name: '0019_calendar_share_recipients',
    statements: [
      `CREATE TABLE IF NOT EXISTS calendar_share_recipients (
        share_id  UUID PRIMARY KEY REFERENCES calendar_shares(id) ON DELETE CASCADE,
        user_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE
      )`,
      'CREATE INDEX IF NOT EXISTS calendar_share_recipients_user_idx ON calendar_share_recipients (user_id)',
      `CREATE TABLE IF NOT EXISTS calendar_share_recipients_backfill (
        id       INTEGER PRIMARY KEY CHECK (id = 1),
        done_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `INSERT INTO calendar_share_recipients (share_id, user_id)
        SELECT s.id, min(e.user_id::text)::uuid
        FROM calendar_shares s
        JOIN calendars c ON c.id = s.calendar_id
        JOIN email_accounts e ON lower(e.email_address) = s.email AND e.user_id <> c.user_id
        WHERE NOT EXISTS (SELECT 1 FROM calendar_share_recipients_backfill)
        GROUP BY s.id
        HAVING count(DISTINCT e.user_id) = 1
        ON CONFLICT (share_id) DO NOTHING`,
      'INSERT INTO calendar_share_recipients_backfill (id) VALUES (1) ON CONFLICT (id) DO NOTHING',
    ],
  },
  {
    // The category badges (mail/lists.ts categoryCounts) count the INBOX rows of every account by category, on every
    // app open and every `sync_complete`. They read the whole `messages` table, whatever the folder: 61 ms on
    // 50 000 messages in 10 accounts, growing with all the mail rather than with the INBOX. This partial index holds
    // only live INBOX rows that are not placeholders (the predicate repeats NOT_PLACEHOLDER of mail/store.ts word
    // for word, as 0012 does) and carries `category` and `is_read`, so the count is an index-only scan of those rows:
    // 17 ms. A plain CREATE INDEX for the same reason as 0012 (this runs in the startup transaction, where
    // CONCURRENTLY is not allowed): it blocks writes to `messages` while it builds, a few seconds per million rows
    // and a small index, before the server listens. IF NOT EXISTS makes a later start a no-op; the old backend
    // ignores it after a rollback and `DROP INDEX CONCURRENTLY` removes it.
    name: '0020_messages_inbox_category_counts_index',
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_messages_inbox_category_counts ON messages (account_id, category) INCLUDE (is_read)
        WHERE is_deleted = false AND folder = 'INBOX'
          AND NOT (message_id IS NULL AND (subject IS NULL OR subject = '(no subject)') AND coalesce(snippet, '') = '')`,
    ],
  },
  {
    // Contact search (contacts/store.ts listContacts) looked in `emails` and `phones` with an EXISTS over
    // jsonb_array_elements, OR-ed with three columns that have trigram indexes: one unindexable branch made the
    // whole OR a scan of the user's contacts (54 ms on 3 000 contacts, linear in the address book).
    // `plimail_json_values` is the text of every `value` of such an array, one per line (separator U+0001, which no
    // address or number holds), so `ILIKE '%q%'` on it is true exactly when one value contains q. IMMUTABLE so an
    // index can use it; the two GIN trigram indexes make every branch indexable (BitmapOr). Plain CREATE INDEX for the
    // reason given in 0012. The old backend ignores the function and the indexes after a rollback.
    name: '0021_contacts_json_values_search',
    statements: [
      `CREATE OR REPLACE FUNCTION public.plimail_json_values(j jsonb) RETURNS text
        LANGUAGE sql IMMUTABLE PARALLEL SAFE
        AS $$ SELECT string_agg(e->>'value', E'\\x01') FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(j) = 'array' THEN j ELSE '[]'::jsonb END) e $$`,
      `CREATE INDEX IF NOT EXISTS contacts_emails_values_trgm ON contacts
        USING gin (public.plimail_json_values(emails) public.gin_trgm_ops)`,
      `CREATE INDEX IF NOT EXISTS contacts_phones_values_trgm ON contacts
        USING gin (public.plimail_json_values(phones) public.gin_trgm_ops)`,
    ],
  },
  {
    // specs/api/oauth.md: who signed in to an OAuth account at the provider (Google `sub`, Microsoft `tid:oid`).
    // A table of its own rather than a column: `email_accounts` keeps the old backend's shape. Accounts the old
    // backend linked have no row until they are signed in again.
    name: '0022_oauth_identities',
    statements: [
      `CREATE TABLE IF NOT EXISTS oauth_account_identities (
        account_id  UUID PRIMARY KEY REFERENCES email_accounts(id) ON DELETE CASCADE,
        provider    TEXT NOT NULL CHECK (provider IN ('google', 'microsoft')),
        subject     TEXT NOT NULL CHECK (length(subject) BETWEEN 1 AND 300),
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      'CREATE INDEX IF NOT EXISTS oauth_account_identities_subject_idx ON oauth_account_identities (provider, subject)',
    ],
  },
  {
    // auth/totp.ts: the time step of the last TOTP code accepted for each user, so each code is used once now
    // that the steps either side of the current one are accepted too. No row until the first one. A table
    // beside `users`, like user_session_epochs: `users` keeps the old backend's shape, and the old backend
    // ignores the table after a rollback.
    name: '0023_user_totp_steps',
    statements: [
      `CREATE TABLE IF NOT EXISTS user_totp_steps (
        user_id     UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        last_step   BIGINT NOT NULL,
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
    ],
  },
  {
    // specs/api/accounts.md#address-verification: proof that the user receives mail at an account's address,
    // by a code the system email sends there, and the codes sent lately (for the send limits, which must
    // outlive an account that is removed and added again). Two new tables, nothing existing touched: the old
    // backend ignores them after a rollback. `address` is normalized by the API; `account_email` is the
    // account's address byte for byte when the code was sent: the proof holds only while it is unchanged.
    name: '0050_account_address_verifications',
    statements: [
      `CREATE TABLE IF NOT EXISTS email_account_verifications (
        account_id       UUID PRIMARY KEY REFERENCES email_accounts(id) ON DELETE CASCADE,
        user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        address          TEXT NOT NULL,
        account_email    TEXT NOT NULL,
        verified_at      TIMESTAMPTZ,
        code_hash        TEXT,
        code_expires_at  TIMESTAMPTZ,
        attempts         INTEGER NOT NULL DEFAULT 0
      )`,
      'CREATE INDEX IF NOT EXISTS email_account_verifications_address_idx ON email_account_verifications (address) WHERE verified_at IS NOT NULL',
      `CREATE TABLE IF NOT EXISTS address_verification_sends (
        id       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        address  TEXT NOT NULL,
        sent_at  TIMESTAMPTZ NOT NULL
      )`,
      'CREATE INDEX IF NOT EXISTS address_verification_sends_user_idx ON address_verification_sends (user_id, sent_at)',
      'CREATE INDEX IF NOT EXISTS address_verification_sends_address_idx ON address_verification_sends (address, sent_at)',
    ],
  },
  {
    // specs/api/auth.md#device-tokens: the long-lived bearer tokens of the native apps, one row per device,
    // only the SHA-256 of the token stored. A new table; the old backend ignores it after a rollback.
    name: '0053_device_tokens',
    statements: [
      `CREATE TABLE IF NOT EXISTS device_tokens (
        id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash    TEXT NOT NULL UNIQUE,
        name          TEXT NOT NULL,
        platform      TEXT NOT NULL,
        epoch         INTEGER NOT NULL DEFAULT 0,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_used_at  TIMESTAMPTZ,
        last_ip       TEXT,
        revoked_at    TIMESTAMPTZ
      )`,
      'CREATE INDEX IF NOT EXISTS device_tokens_user_idx ON device_tokens (user_id)',
    ],
  },
  {
    // specs/api/push.md: native app installs that get new-mail pushes through the push relay (endpoint and
    // Web Push keys only; the FCM or APNs token stays on the relay). A new table; the old backend ignores it
    // after a rollback. The endpoint is unique across users (the last user to register it owns it). An install
    // is tied to the sign-in that registered it: `device_token_id` (a `device_tokens` id, no foreign key so
    // this does not depend on that table's migration) or `session_hash` (SHA-256 of the cookie session id).
    name: '0054_push_installs',
    statements: [
      `CREATE TABLE IF NOT EXISTS push_devices (
        id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        platform         TEXT NOT NULL CHECK (platform IN ('android', 'ios')),
        endpoint         TEXT NOT NULL UNIQUE,
        p256dh           TEXT NOT NULL,
        auth             TEXT NOT NULL,
        device_token_id  TEXT,
        session_hash     TEXT,
        app_version      TEXT NOT NULL,
        locale           TEXT NOT NULL,
        previews         BOOLEAN NOT NULL DEFAULT false,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_push_at     TIMESTAMPTZ
      )`,
      'CREATE INDEX IF NOT EXISTS push_devices_user_idx ON push_devices (user_id)',
    ],
  },
  {
    // specs/api/sync.md#syncchanges: the change feed of the offline (mobile) clients. New tables, our own
    // functions, and AFTER triggers on messages, folders, email_accounts, account_aliases,
    // account_notification_folders, folder_sync_exclusions and users: no column is added or changed, but every
    // write to those tables (the old backend's too, after a rollback) also writes `sync_changes`. See
    // apps/api/src/sync/schema.ts and the cutover gates (Migrations).
    name: '0056_sync_changes',
    statements: SYNC_CHANGES_STATEMENTS,
  },
  {
    // specs/api/sync.md#syncchanges (Resets): a TRUNCATE of a tracked table, such as the old backend's backup
    // restore, resets every client. Our own functions and AFTER TRUNCATE triggers only; nothing is rewritten.
    name: '0059_sync_truncate',
    statements: SYNC_TRUNCATE_STATEMENTS,
  },
  {
    // specs/api/auth.md#device-tokens: rotation of device tokens. A new table of the tokens a device replaced
    // (SHA-256 only), dropped with the device; its newest `retired_at` dates the current token. No change to
    // an existing table; the old backend ignores it after a rollback.
    name: '0060_device_token_rotation',
    statements: [
      `CREATE TABLE IF NOT EXISTS device_token_history (
        token_hash   TEXT PRIMARY KEY,
        device_id    UUID NOT NULL REFERENCES device_tokens(id) ON DELETE CASCADE,
        retired_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        grace_until  TIMESTAMPTZ NOT NULL
      )`,
      'CREATE INDEX IF NOT EXISTS device_token_history_device_idx ON device_token_history (device_id)',
    ],
  },
  {
    // specs/api/sync.md#syncchanges: the kinds calendar, event, addressBook and contact in the change feed, and
    // `verified` of an account. Our own functions and AFTER triggers on calendars, calendar_events,
    // caldav_accounts, carddav_books, carddav_cards, carddav_accounts, contacts and email_account_verifications:
    // no column is added or changed, nothing is rewritten. Plain CREATE OR REPLACE TRIGGER statements, so the
    // start skips them once in place. See apps/api/src/sync/schema.ts.
    name: '0061_sync_more_kinds',
    statements: SYNC_MORE_STATEMENTS,
  },
  {
    // specs/api/mail-send.md ("Idempotency of a send"): the `X-Idempotency-Key`s of sends, kept across a
    // restart (an in-flight marker for 5 min, the answer for 24 h; `value` NULL while in flight). A new table
    // only, dropped with its user; the old backend ignores it after a rollback.
    name: '0062_send_idempotency',
    statements: [
      `CREATE TABLE IF NOT EXISTS send_idempotency (
        user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        key         TEXT NOT NULL,
        value       JSONB,
        expires_at  TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (user_id, key)
      )`,
    ],
  },
  {
    // audit 5 item 21 (specs/api/calendar.md#sharing): the 0019 backfill bound a share to the one user holding an
    // account with its address, a typed and unproven address. A binding to a user who never verified the share's
    // address is removed, and the share is pending again (an acceptance by an unproven holder counts for nothing).
    // The proof is not required to be current: a proof that only expired keeps its binding. The shares then
    // wait for the one user who proves the address (syncShareBindings). Rows whose address is not plain ASCII are
    // left (their form is rewritten at runtime first). Idempotent: nothing left to remove at the next start. New
    // tables untouched by the old backend; nothing of it changes.
    name: '0063_calendar_share_unproven_recipients',
    statements: [
      `WITH gone AS (
        DELETE FROM calendar_share_recipients r
        USING calendar_shares s
        WHERE s.id = r.share_id AND s.email ~ '^[ -~]*$'
          AND NOT EXISTS (
            SELECT 1 FROM email_accounts e
            JOIN email_account_verifications v ON v.account_id = e.id AND v.user_id = e.user_id
            WHERE e.user_id = r.user_id AND v.address = s.email
              AND v.verified_at IS NOT NULL AND v.account_email = e.email_address
          )
        RETURNING r.share_id
      )
      UPDATE calendar_shares SET status = 'pending'
      WHERE id IN (SELECT share_id FROM gone) AND status <> 'pending'`,
    ],
  },
  {
    // audit 5 item 29 (specs/api/calendar.md#calendarcreatepubliclink): the public ICS link token is no longer kept in
    // clear. `token_hash` (SHA-256 of the token, hex) is what the feed looks up (unique index); `token_enc` is the
    // token under the instance key (AES-GCM), so the share dialog still shows the link. `token` becomes nullable and
    // holds NULL once sealed. This migration hashes the tokens in place (SQL has the hash but not the key); the
    // encrypted copy and the erasing of the clear token are done at start by sealPublicLinkTokens
    // (calendar/shares.ts). The legacy backend has no public links, so a rollback to it is not a concern; a rollback
    // to a new-backend image older than 0064 reads `token` (NULL once sealed): the feed answers 404, the list builds
    // an empty URL and PUT does nothing until the link is deleted. Delete and create the links again after such a
    // rollback. The table is tiny; the ALTER takes a short ACCESS EXCLUSIVE lock under the migrations' lock_timeout, and only
    // when a column is missing.
    name: '0064_calendar_public_link_token_hash',
    statements: [
      `DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema()
                       AND table_name = 'calendar_public_links' AND column_name = 'token_hash') THEN
          ALTER TABLE calendar_public_links ADD COLUMN token_hash TEXT, ADD COLUMN token_enc TEXT,
            ALTER COLUMN token DROP NOT NULL;
        END IF;
      END $$`,
      `UPDATE calendar_public_links SET token_hash = encode(sha256(convert_to(token, 'UTF8')), 'hex')
        WHERE token_hash IS NULL AND token IS NOT NULL`,
      'CREATE UNIQUE INDEX IF NOT EXISTS calendar_public_links_token_hash_key ON calendar_public_links (token_hash)',
    ],
  },
  {
    // specs/api/push.md#post-quantum-layer: the X-Wing public key of a native app install, nullable. A column
    // added to `push_devices`, a table of this backend only (0054): the old backend never reads it.
    name: '0066_push_device_xwing_key',
    statements: ['ALTER TABLE push_devices ADD COLUMN IF NOT EXISTS xwing_key TEXT'],
  },
  {
    // specs/api/calendar.md#calendarsubscribeics: calendars subscribed to by URL and the events of their last good
    // fetch. Two new tables, nothing existing touched (a subscription has no CalDAV account, so it cannot live in
    // `calendars`); the old backend ignores them after a rollback. The URL is stored under ENCRYPTION_KEY
    // (`url_enc`, it may carry a private token) and found again by its SHA-256 (`url_hash`).
    name: '0067_calendar_subscriptions',
    statements: [
      `CREATE TABLE IF NOT EXISTS calendar_subscriptions (
        id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        url_enc          TEXT NOT NULL,
        url_hash         TEXT NOT NULL,
        host             TEXT NOT NULL,
        name             TEXT NOT NULL,
        display_name     TEXT,
        color            TEXT NOT NULL,
        visible          BOOLEAN NOT NULL DEFAULT true,
        ignored          BOOLEAN NOT NULL DEFAULT false,
        etag             TEXT,
        last_modified    TEXT,
        last_refresh_at  TIMESTAMPTZ,
        last_error       TEXT,
        failures         INTEGER NOT NULL DEFAULT 0,
        next_refresh_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
      )`,
      'CREATE UNIQUE INDEX IF NOT EXISTS calendar_subscriptions_user_url_key ON calendar_subscriptions (user_id, url_hash)',
      'CREATE INDEX IF NOT EXISTS calendar_subscriptions_due_idx ON calendar_subscriptions (next_refresh_at)',
      `CREATE TABLE IF NOT EXISTS calendar_subscription_events (
        id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        subscription_id  UUID NOT NULL REFERENCES calendar_subscriptions(id) ON DELETE CASCADE,
        uid              TEXT NOT NULL,
        ical             TEXT NOT NULL,
        range_start      TIMESTAMPTZ NOT NULL,
        range_end        TIMESTAMPTZ
      )`,
      'CREATE UNIQUE INDEX IF NOT EXISTS calendar_subscription_events_uid_key ON calendar_subscription_events (subscription_id, uid)',
      'CREATE INDEX IF NOT EXISTS calendar_subscription_events_range_idx ON calendar_subscription_events (subscription_id, range_start)',
    ],
  },
  {
    // specs/api/auth.md#account-deletion: a user's own deletion, pending for a grace period. A new table only,
    // dropped with its user; the old backend ignores it after a rollback (and never runs the deletion).
    name: '0068_account_deletions',
    statements: [
      `CREATE TABLE IF NOT EXISTS account_deletions (
        user_id        UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        scheduled_for  TIMESTAMPTZ NOT NULL,
        requested_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      'CREATE INDEX IF NOT EXISTS account_deletions_due_idx ON account_deletions (scheduled_for)',
    ],
  },
  {
    // specs/api/mail-actions.md#mailpinmessage: a pinned message is Plimail's own state (no IMAP flag), one row per
    // pinned message. A table of its own, not a column of `messages`: the old backend's tables keep their shape (the
    // old backend never reads it and keeps running after a rollback). A pin goes with its message (ON DELETE CASCADE).
    name: '0069_message_pins',
    statements: [
      `CREATE TABLE IF NOT EXISTS message_pins (
        message_id UUID PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
        pinned_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      )`,
    ],
  },
  {
    // specs/api/ai.md#conversations: the chat history of the assistant, per user. New tables only, dropped with the
    // user (ON DELETE CASCADE) and with their conversation; the old backend never reads them.
    name: '0070_ai_conversations',
    statements: [
      `CREATE TABLE IF NOT EXISTS ai_conversations (
        id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title       TEXT NOT NULL,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      'CREATE INDEX IF NOT EXISTS ai_conversations_user_idx ON ai_conversations (user_id, updated_at DESC)',
      `CREATE TABLE IF NOT EXISTS ai_conversation_messages (
        conversation_id  UUID NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
        position         INTEGER NOT NULL,
        role             TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        content          TEXT NOT NULL,
        found            JSONB,
        searches         JSONB,
        PRIMARY KEY (conversation_id, position)
      )`,
    ],
  },
  {
    // the JMAP plan §3: what a JMAP account (RFC 8620, 8621) keeps beside the read model. New tables only,
    // each going with its account (ON DELETE CASCADE): the old backend's tables keep their shape and the old
    // backend ignores these after a rollback. `jmap_accounts` holds the session URL and the sync states;
    // `jmap_emails` is the only map between an Email id and the synthetic UID its `messages` rows carry (one
    // UID per Email for its life, never reused: UNIQUE per account); `jmap_mailboxes` ties a Mailbox id to its
    // `folders` row, so a rename keeps the mapping. A changed JMAP account or a rebuilt map raises `epoch`, the
    // UIDVALIDITY of every folder of the account.
    name: '0071_jmap',
    statements: [
      `CREATE TABLE IF NOT EXISTS jmap_accounts (
        account_id          UUID PRIMARY KEY REFERENCES email_accounts(id) ON DELETE CASCADE,
        session_url         TEXT,
        jmap_account_id     TEXT,
        epoch               INTEGER NOT NULL DEFAULT 1,
        next_uid            BIGINT NOT NULL DEFAULT 1,
        mailbox_state       TEXT,
        email_state         TEXT,
        submission_state    TEXT,
        last_push_at        TIMESTAMPTZ,
        last_full_check_at  TIMESTAMPTZ,
        created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE TABLE IF NOT EXISTS jmap_emails (
        account_id  UUID NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
        email_id    TEXT NOT NULL,
        uid         BIGINT NOT NULL,
        blob_id     TEXT,
        thread_id   TEXT,
        PRIMARY KEY (account_id, email_id),
        UNIQUE (account_id, uid)
      )`,
      `CREATE TABLE IF NOT EXISTS jmap_mailboxes (
        account_id  UUID NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
        mailbox_id  TEXT NOT NULL,
        folder_id   UUID NOT NULL UNIQUE REFERENCES folders(id) ON DELETE CASCADE,
        PRIMARY KEY (account_id, mailbox_id)
      )`,
    ],
  },
  {
    // Calendar search (`calendar.searchEvents`, packages/calendar/src/calendarSearch.ts) unfolded, unescaped and
    // accent-stripped the whole `ical` of every event of the user on each query: about 2 s on a mailbox of 3 400
    // events (three of them 5 MB each). `calendar_event_search` holds that text once per event, kept up to date by
    // an AFTER trigger of ours (a side table and a trigger, not a column: no existing table changes, and the old
    // backend's writes feed it too). The expression is the one the search is written against; a test pins it to
    // TRANSLATE_FROM and TRANSLATE_TO. The last statement fills it for the events already there (plain reads of
    // calendar_events; nothing is rewritten).
    name: '0072_calendar_event_search',
    statements: [
      `CREATE TABLE IF NOT EXISTS calendar_event_search (
        event_id     UUID PRIMARY KEY REFERENCES calendar_events(id) ON DELETE CASCADE,
        search_text  TEXT NOT NULL
      )`,
      String.raw`CREATE OR REPLACE FUNCTION public.plimail_calendar_event_search() RETURNS trigger
        LANGUAGE plpgsql
        AS $fn$ BEGIN
          INSERT INTO calendar_event_search (event_id, search_text) VALUES (NEW.id,
          lower(translate(regexp_replace(regexp_replace(NEW.ical, E'\\r?\\n[ \\t]', '', 'g'), E'\\\\([,;:"\\\\])', E'\\1', 'g'),
          'ÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝàáâãäåçèéêëìíîïñòóôõöùúûüýÿĀāĂăĄąĆćĈĉĊċČčĎďĒēĔĕĖėĘęĚěĜĝĞğĠġĢģĤĥĨĩĪīĬĭĮįİĴĵĶķĹĺĻļĽľŃńŅņŇňŌōŎŏŐőŔŕŖŗŘřŚśŜŝŞşŠšŢţŤťŨũŪūŬŭŮůŰűŲųŴŵŶŷŸŹźŻżŽž̴̵̶̷̸̡̢̧̨̛̖̗̘̙̜̝̞̟̠̣̤̥̦̩̪̫̬̭̮̯̰̱̲̳̹̺̻̼͇͈͉͍͎̀́̂̃̄̅̆̇̈̉̊̋̌̍̎̏̐̑̒̓̔̽̾̿̀́͂̓̈́͆͊͋͌̕̚ͅ͏͓͔͕͖͙͚͐͑͒͗͛ͣͤͥͦͧͨͩͪͫͬͭͮͯ͘͜͟͢͝͞͠͡',
          'AAAAAACEEEEIIIINOOOOOUUUUYaaaaaaceeeeiiiinooooouuuuyyAaAaAaCcCcCcCcDdEeEeEeEeEeGgGgGgGgHhIiIiIiIiIJjKkLlLlLlNnNnNnOoOoOoRrRrRrSsSsSsSsTtTtUuUuUuUuUuUuWwYyYZzZzZz')))
          ON CONFLICT (event_id) DO UPDATE SET search_text = EXCLUDED.search_text;
          RETURN NULL;
        END $fn$`,
      `CREATE OR REPLACE TRIGGER plimail_calendar_event_search
        AFTER INSERT OR UPDATE OF ical ON calendar_events
        FOR EACH ROW EXECUTE FUNCTION public.plimail_calendar_event_search()`,
      String.raw`INSERT INTO calendar_event_search (event_id, search_text)
        SELECT e.id,
          lower(translate(regexp_replace(regexp_replace(e.ical, E'\\r?\\n[ \\t]', '', 'g'), E'\\\\([,;:"\\\\])', E'\\1', 'g'),
          'ÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝàáâãäåçèéêëìíîïñòóôõöùúûüýÿĀāĂăĄąĆćĈĉĊċČčĎďĒēĔĕĖėĘęĚěĜĝĞğĠġĢģĤĥĨĩĪīĬĭĮįİĴĵĶķĹĺĻļĽľŃńŅņŇňŌōŎŏŐőŔŕŖŗŘřŚśŜŝŞşŠšŢţŤťŨũŪūŬŭŮůŰűŲųŴŵŶŷŸŹźŻżŽž̴̵̶̷̸̡̢̧̨̛̖̗̘̙̜̝̞̟̠̣̤̥̦̩̪̫̬̭̮̯̰̱̲̳̹̺̻̼͇͈͉͍͎̀́̂̃̄̅̆̇̈̉̊̋̌̍̎̏̐̑̒̓̔̽̾̿̀́͂̓̈́͆͊͋͌̕̚ͅ͏͓͔͕͖͙͚͐͑͒͗͛ͣͤͥͦͧͨͩͪͫͬͭͮͯ͘͜͟͢͝͞͠͡',
          'AAAAAACEEEEIIIINOOOOOUUUUYaaaaaaceeeeiiiinooooouuuuyyAaAaAaCcCcCcCcDdEeEeEeEeEeGgGgGgGgHhIiIiIiIiIJjKkLlLlLlNnNnNnOoOoOoRrRrRrSsSsSsSsTtTtUuUuUuUuUuUuWwYyYZzZzZz'))
        FROM calendar_events e
        WHERE NOT EXISTS (SELECT 1 FROM calendar_event_search s WHERE s.event_id = e.id)
        ON CONFLICT (event_id) DO NOTHING`,
    ],
  },
  {
    // The reminders already pushed (specs/api/calendar.md#reminder-push): one row per user and reminder
    // (`key` is the one of `calendar.dueReminders`: event, occurrence, minute). The pusher claims a reminder
    // with INSERT ... ON CONFLICT DO NOTHING before sending, so a restart or a second API process never
    // sends it twice. `due_at` is only for the pruning. Nothing else changes; the old backend ignores it.
    name: '0073_calendar_reminder_pushes',
    statements: [
      `CREATE TABLE IF NOT EXISTS calendar_reminder_pushes (
        user_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        key      TEXT NOT NULL,
        due_at   TIMESTAMPTZ NOT NULL,
        sent_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (user_id, key)
      )`,
      'CREATE INDEX IF NOT EXISTS calendar_reminder_pushes_due_at_idx ON calendar_reminder_pushes (due_at)',
    ],
  },
  {
    // specs/api/chat.md: the team chat. New tables only; the old backend ignores them. Every row carries the
    // org it belongs to, and the composite foreign keys hold it there: a conversation member, a message or a
    // webhook can only point at a conversation of the same org, and a conversation member must be a member of
    // that org (removing someone from the org removes them from its conversations). One org per user in v1
    // (UNIQUE user_id). `seq` orders the messages and counts the unread ones (`last_read_seq`).
    // A webhook goes with the user who made it (created_by ON DELETE CASCADE): its URL stops posting.
    name: '0074_chat',
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_orgs (
        id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
        created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE TABLE IF NOT EXISTS chat_org_members (
        org_id      UUID NOT NULL REFERENCES chat_orgs(id) ON DELETE CASCADE,
        user_id     UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        role        TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
        created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (org_id, user_id)
      )`,
      `CREATE TABLE IF NOT EXISTS chat_conversations (
        id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        org_id           UUID NOT NULL REFERENCES chat_orgs(id) ON DELETE CASCADE,
        kind             TEXT NOT NULL CHECK (kind IN ('team', 'direct')),
        name             TEXT CHECK (length(name) BETWEEN 1 AND 80),
        direct_key       TEXT,
        created_by       UUID REFERENCES users(id) ON DELETE SET NULL,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_message_at  TIMESTAMPTZ,
        UNIQUE (id, org_id),
        CHECK ((kind = 'team' AND name IS NOT NULL AND direct_key IS NULL)
            OR (kind = 'direct' AND name IS NULL AND direct_key IS NOT NULL))
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS chat_conversations_team_name_key
        ON chat_conversations (org_id, lower(name)) WHERE kind = 'team'`,
      `CREATE UNIQUE INDEX IF NOT EXISTS chat_conversations_direct_key
        ON chat_conversations (org_id, direct_key) WHERE kind = 'direct'`,
      `CREATE TABLE IF NOT EXISTS chat_conversation_members (
        org_id           UUID NOT NULL,
        conversation_id  UUID NOT NULL,
        user_id          UUID NOT NULL,
        last_read_seq    BIGINT NOT NULL DEFAULT 0,
        joined_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (conversation_id, user_id),
        FOREIGN KEY (conversation_id, org_id) REFERENCES chat_conversations(id, org_id) ON DELETE CASCADE,
        FOREIGN KEY (org_id, user_id) REFERENCES chat_org_members(org_id, user_id) ON DELETE CASCADE
      )`,
      'CREATE INDEX IF NOT EXISTS chat_conversation_members_user_idx ON chat_conversation_members (user_id)',
      `CREATE TABLE IF NOT EXISTS chat_webhooks (
        id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        org_id           UUID NOT NULL,
        conversation_id  UUID NOT NULL,
        name             TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
        token_hash       TEXT NOT NULL UNIQUE,
        created_by       UUID REFERENCES users(id) ON DELETE CASCADE,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_used_at     TIMESTAMPTZ,
        FOREIGN KEY (conversation_id, org_id) REFERENCES chat_conversations(id, org_id) ON DELETE CASCADE
      )`,
      'CREATE INDEX IF NOT EXISTS chat_webhooks_conversation_idx ON chat_webhooks (conversation_id)',
      `CREATE TABLE IF NOT EXISTS chat_messages (
        id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        seq              BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
        org_id           UUID NOT NULL,
        conversation_id  UUID NOT NULL,
        author_id        UUID REFERENCES users(id) ON DELETE SET NULL,
        webhook_id       UUID REFERENCES chat_webhooks(id) ON DELETE SET NULL,
        source           TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user', 'webhook')),
        author_name      TEXT NOT NULL,
        body             TEXT NOT NULL,
        card             JSONB,
        mentions         UUID[] NOT NULL DEFAULT '{}',
        created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        FOREIGN KEY (conversation_id, org_id) REFERENCES chat_conversations(id, org_id) ON DELETE CASCADE
      )`,
      'CREATE INDEX IF NOT EXISTS chat_messages_conversation_idx ON chat_messages (conversation_id, seq DESC)',
    ],
  },
  {
    // specs/api/push.md#features: what each native app install said it can show beyond new mail
    // (`calendar_reminder`), so a push it cannot read never reaches it (an iOS app shows one as « Nouveau
    // message »). A new table beside `push_devices` (0054, a table of this backend only) instead of a column, so
    // nothing existing is altered; a row goes with its install. The old backend ignores it.
    name: '0075_push_device_features',
    statements: [
      `CREATE TABLE IF NOT EXISTS push_device_features (
        device_id  UUID NOT NULL REFERENCES push_devices(id) ON DELETE CASCADE,
        feature    TEXT NOT NULL CHECK (length(feature) BETWEEN 1 AND 40),
        PRIMARY KEY (device_id, feature)
      )`,
    ],
  },
  {
    // Team chat presence and profile photo (specs/api/chat-presence.md, chat-profile.md). New tables only:
    // the presence a user chose (null: automatic) and whether a calendar event in progress shows them as
    // do-not-disturb; and the chat photo of an organisation member, already resized to a small JPEG. The
    // photo belongs to the membership: leaving the organisation deletes it.
    name: '0076_chat_profile',
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_presence_settings (
        user_id       UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        status        TEXT CHECK (status IN ('online', 'away', 'dnd', 'offline')),
        calendar_dnd  BOOLEAN NOT NULL DEFAULT TRUE,
        updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE TABLE IF NOT EXISTS chat_profile_photos (
        user_id     UUID PRIMARY KEY REFERENCES chat_org_members(user_id) ON DELETE CASCADE,
        image       BYTEA NOT NULL CHECK (octet_length(image) BETWEEN 1 AND 262144),
        etag        TEXT NOT NULL CHECK (length(etag) BETWEEN 1 AND 64),
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
    ],
  },
  {
    // specs/api/chat.md (v2): files and reactions of the team chat. New tables only; nothing of 0074 changes and
    // the old backend ignores them. Both carry the org and conversation of their message, held there by the
    // composite foreign key to chat_conversations (the routes also check the message belongs to that
    // conversation). A file is uploaded first (`message_id` NULL, only its uploader sees it) and joins a message
    // when it is sent; one never attached goes after 24 hours. Files stay with their message when the uploader
    // leaves or is deleted (uploaded_by SET NULL); reactions go with their user.
    name: '0077_chat_v2',
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_attachments (
        id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        org_id           UUID NOT NULL,
        conversation_id  UUID NOT NULL,
        message_id       UUID REFERENCES chat_messages(id) ON DELETE CASCADE,
        uploaded_by      UUID REFERENCES users(id) ON DELETE SET NULL,
        filename         TEXT NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
        content_type     TEXT NOT NULL,
        size             BIGINT NOT NULL CHECK (size >= 0),
        width            INTEGER,
        height           INTEGER,
        data             BYTEA NOT NULL,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        FOREIGN KEY (conversation_id, org_id) REFERENCES chat_conversations(id, org_id) ON DELETE CASCADE
      )`,
      'CREATE INDEX IF NOT EXISTS chat_attachments_message_idx ON chat_attachments (message_id)',
      `CREATE INDEX IF NOT EXISTS chat_attachments_pending_idx ON chat_attachments (uploaded_by, created_at)
        WHERE message_id IS NULL`,
      `CREATE TABLE IF NOT EXISTS chat_reactions (
        org_id           UUID NOT NULL,
        conversation_id  UUID NOT NULL,
        message_id       UUID NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
        user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        emoji            TEXT NOT NULL CHECK (length(emoji) BETWEEN 1 AND 32),
        created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (message_id, user_id, emoji),
        FOREIGN KEY (conversation_id, org_id) REFERENCES chat_conversations(id, org_id) ON DELETE CASCADE
      )`,
    ],
  },
  {
    // specs/api/chat.md#chateditmessage (v2.1): when a chat message was edited or deleted by its author. A new
    // table beside chat_messages (0074, already in production) instead of columns on it: the new text and the
    // emptied text of a deleted message go in chat_messages' own body, the dates here, one row per message ever
    // edited or deleted, gone with its message. Same org and conversation as the message, held by the composite
    // foreign key like every chat table. The old backend ignores it.
    name: '0078_chat_v21',
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_message_edits (
        message_id       UUID PRIMARY KEY REFERENCES chat_messages(id) ON DELETE CASCADE,
        org_id           UUID NOT NULL,
        conversation_id  UUID NOT NULL,
        edited_at        TIMESTAMPTZ,
        deleted_at       TIMESTAMPTZ,
        CHECK (edited_at IS NOT NULL OR deleted_at IS NOT NULL),
        FOREIGN KEY (conversation_id, org_id) REFERENCES chat_conversations(id, org_id) ON DELETE CASCADE
      )`,
    ],
  },
  {
    // specs/api/chat-profile.md: what a member adds to their chat profile besides the photo, a custom status (short
    // text, one emoji, an optional end) and a job title. New table only. It belongs to the membership like the
    // photo: leaving the organisation deletes it. An expired status is simply not shown (no job clears it); the
    // checks only bound the sizes, the routes check the rest.
    name: '0079_chat_profile_custom',
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_profile_details (
        user_id            UUID PRIMARY KEY REFERENCES chat_org_members(user_id) ON DELETE CASCADE,
        status_text        TEXT CHECK (length(status_text) <= 1000),
        status_emoji       TEXT CHECK (length(status_emoji) BETWEEN 1 AND 64),
        status_expires_at  TIMESTAMPTZ,
        job_title          TEXT CHECK (length(job_title) BETWEEN 1 AND 1000),
        updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
    ],
  },
  {
    // Reminders switched off per calendar and per CalDAV account (Réglages > Agenda > Calendriers): the reminder
    // pusher and `calendar.dueReminders` skip them. Opt-out, so a calendar with no row rings as before. New
    // tables only (no column added to `calendars` or `caldav_accounts`, which the old backend owns); a row goes
    // with its calendar, its account or its user. Numbered 0080, not 0079: 0078 is the chat v2.1 and 0079 is
    // left free for anything that lands beside it.
    name: '0080_calendar_reminder_mutes',
    statements: [
      `CREATE TABLE IF NOT EXISTS calendar_reminder_mutes (
        calendar_id  UUID PRIMARY KEY REFERENCES calendars(id) ON DELETE CASCADE,
        user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE
      )`,
      `CREATE TABLE IF NOT EXISTS caldav_account_reminder_mutes (
        account_id  UUID PRIMARY KEY REFERENCES caldav_accounts(id) ON DELETE CASCADE,
        user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE
      )`,
    ],
  },
  {
    // The background body indexer (@plimail/imap body/indexer.ts) fills the bodies the sync never fetched,
    // newest first, so search finds words of the body. Its queue is derived from the data (a row without a
    // stored body is still to do); this table only remembers the rows it chose to leave out (too big, gone
    // from the server, empty answer, repeated failure), so a restart does not try them again. A row goes with
    // its message or its account. New table only: no column on `messages`, which the old backend owns.
    name: '0081_body_index_skips',
    statements: [
      `CREATE TABLE IF NOT EXISTS body_index_skips (
        message_id  UUID PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
        account_id  UUID NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
        reason      TEXT NOT NULL,
        skipped_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      )`,
      'CREATE INDEX IF NOT EXISTS idx_body_index_skips_account ON body_index_skips (account_id)',
    ],
  },
  {
    // Search by meaning (specs/search-semantic.md): one vector per message, computed on the instance. `vec` is
    // a 4-byte float32 scale followed by `dims` int8 values (388 bytes for the 384 dimensions of
    // multilingual-e5-small), read and scored by the API, so it needs no pgvector (the stock postgres:16 has
    // none). `model` names what computed it: another model's rows are ignored, then purged. A row goes with its
    // message or its account. New table only: no column on `messages`, which the old backend owns.
    name: '0082_message_embeddings',
    statements: [
      `CREATE TABLE IF NOT EXISTS message_embeddings (
        message_id  UUID PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
        account_id  UUID NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
        model       TEXT NOT NULL,
        dims        SMALLINT NOT NULL,
        vec         BYTEA NOT NULL,
        embedded_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`,
      'CREATE INDEX IF NOT EXISTS idx_message_embeddings_account ON message_embeddings (account_id, model)',
    ],
  },
  {
    // specs/api/chat-voice.md: what makes a chat file a voice note (its length and waveform) and the background
    // transcription of it, with the summary once someone asked for one. New table only (0074 and 0077 are
    // untouched; the old backend ignores it). A row goes with its file (ON DELETE CASCADE: an unsent file swept
    // after 24 hours, a deleted message, a deleted conversation) and carries the file's org and conversation,
    // held by the composite foreign key to chat_conversations. `updated_at` dates `pending`, so a job lost with
    // its process is reported failed after ten minutes instead of pending forever.
    name: '0083_chat_voice_notes',
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_voice_notes (
        attachment_id    UUID PRIMARY KEY REFERENCES chat_attachments(id) ON DELETE CASCADE,
        org_id           UUID NOT NULL,
        conversation_id  UUID NOT NULL,
        duration_ms      INTEGER NOT NULL CHECK (duration_ms BETWEEN 1 AND 300000),
        waveform         SMALLINT[] NOT NULL CHECK (cardinality(waveform) BETWEEN 1 AND 64),
        status           TEXT NOT NULL DEFAULT 'pending'
                         CHECK (status IN ('pending', 'done', 'failed', 'unavailable')),
        transcript       TEXT,
        language         TEXT,
        words            INTEGER NOT NULL DEFAULT 0 CHECK (words >= 0),
        summary          TEXT,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        FOREIGN KEY (conversation_id, org_id) REFERENCES chat_conversations(id, org_id) ON DELETE CASCADE
      )`,
      'CREATE INDEX IF NOT EXISTS chat_voice_notes_conversation_idx ON chat_voice_notes (org_id, conversation_id)',
    ],
  },
  {
    // specs/api/chat.md#posts-channels: a team can be a posts channel, and a message can be a post (a title) or a
    // reply to one. New tables only (0074 and 0078 are untouched; the old backend and the mobile apps ignore them
    // and show posts and replies as ordinary messages). `chat_posts_channels` holds one row per posts channel.
    // `chat_post_meta` holds one row per message that carries a title or answers a post: a message of a posts
    // channel without a parent is a post, with or without a row (an old client posts without a title). Rows go
    // with their message and their conversation (ON DELETE CASCADE).
    name: '0084_chat_posts',
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_posts_channels (
        conversation_id  UUID PRIMARY KEY,
        org_id           UUID NOT NULL,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        FOREIGN KEY (conversation_id, org_id) REFERENCES chat_conversations(id, org_id) ON DELETE CASCADE
      )`,
      `CREATE TABLE IF NOT EXISTS chat_post_meta (
        message_id       UUID PRIMARY KEY REFERENCES chat_messages(id) ON DELETE CASCADE,
        org_id           UUID NOT NULL,
        conversation_id  UUID NOT NULL,
        title            TEXT CHECK (length(title) BETWEEN 1 AND 200),
        parent_id        UUID REFERENCES chat_messages(id) ON DELETE CASCADE,
        FOREIGN KEY (conversation_id, org_id) REFERENCES chat_conversations(id, org_id) ON DELETE CASCADE,
        CHECK (title IS NULL OR parent_id IS NULL)
      )`,
      'CREATE INDEX IF NOT EXISTS chat_post_meta_parent_idx ON chat_post_meta (parent_id) WHERE parent_id IS NOT NULL',
      'CREATE INDEX IF NOT EXISTS chat_post_meta_conversation_idx ON chat_post_meta (org_id, conversation_id)',
    ],
  },
  {
    // Three indexes of `messages` that nothing in this backend can use, left over from the old backend's schema
    // (0 scans in production since the counters began on 2026-12-19). Each is paid for on every insert and on
    // every non-HOT update of a message (every body fill), about 28 MB together:
    // - `idx_messages_body`: GIN on to_tsvector('english', body_text). Search is plimail_search_text with
    //   pg_trgm now; no query calls to_tsvector or uses `@@`.
    // - `idx_messages_search_vector`: GIN on the generated column `search_vector`, read by nothing. (The column
    //   itself stays: it is computed on each insert, and dropping it is a separate decision.)
    // - `idx_messages_read` (is_read alone): the unread reads use the partial indexes `idx_messages_list_unread`
    //   and `idx_messages_thread_page`; the one plan that named it (the search `is:unread`) is not slower without.
    // Kept although also at 0 scans: `idx_messages_category` (a category tab reads 3x faster with it),
    // `idx_messages_thread_count` (the `in_threads` step of the conversations list matches its predicate),
    // `idx_messages_account_message_id_lower` (0012, a miss of messageByMessageId) and the search indexes.
    // Lock: DROP INDEX takes ACCESS EXCLUSIVE on `messages` for the instant of the catalog change, after waiting
    // for the transactions that use the table (the migrations' lock_timeout and retries apply, as for 0012).
    // The old backend does not need them to run, but a rollback to it searches slower. To put one back, on a
    // running instance with CONCURRENTLY:
    //   CREATE INDEX idx_messages_body ON messages USING gin (to_tsvector('english', COALESCE(body_text, '')));
    //   CREATE INDEX idx_messages_search_vector ON messages USING gin (search_vector);
    //   CREATE INDEX idx_messages_read ON messages (is_read);
    name: '0085_drop_unused_message_indexes',
    statements: [
      'DROP INDEX IF EXISTS idx_messages_body',
      'DROP INDEX IF EXISTS idx_messages_search_vector',
      'DROP INDEX IF EXISTS idx_messages_read',
    ],
  },
  {
    // The images shown inside mail bodies, each kept once (packages/mime/src/store/inlineImages.ts). A body used
    // to hold them as base64 `data:` URIs: in production 2065 MB of the 2276 MB of bodies, 400 MB without the
    // repeats (a signature logo comes back in every answer of a conversation). `messages.body_html` now holds a
    // reference, `plimail-inline:<hash>`, and the bytes are here.
    // `hash` is the sha256 of the type, a NUL and the bytes. No foreign key to the messages: a body that moves
    // or is copied carries its references as text, and a daily pass removes the images no body names any more,
    // once `used_at` (set again by each store) is old enough. `width` and `height` are the pixels the image's
    // header declares (null when it does not say), for a page that loads the image apart. New table only.
    name: '0086_mail_inline_images',
    statements: [
      `CREATE TABLE IF NOT EXISTS mail_inline_images (
        hash     BYTEA PRIMARY KEY CHECK (octet_length(hash) = 32),
        type     TEXT NOT NULL,
        content  BYTEA NOT NULL,
        width    INTEGER,
        height   INTEGER,
        used_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      )`,
    ],
  },
  {
    // specs/api/chat-rooms.md: the voice rooms of the team chat. New tables only. A room is not a conversation.
    // As in 0074, every row carries its org and the composite foreign keys hold it there: a room member must be
    // a member of the room's org (leaving the org removes the membership). `access` is org, members or hidden;
    // `max_participants` is the optional limit (null: the contract's maximum). Names are unique per org, case
    // insensitive. A room goes with its org; its creator is kept as null when the account goes.
    name: '0087_chat_rooms',
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_rooms (
        id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        org_id            UUID NOT NULL REFERENCES chat_orgs(id) ON DELETE CASCADE,
        name              TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
        access            TEXT NOT NULL DEFAULT 'org' CHECK (access IN ('org', 'members', 'hidden')),
        max_participants  INTEGER CHECK (max_participants BETWEEN 2 AND 50),
        created_by        UUID REFERENCES users(id) ON DELETE SET NULL,
        created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (id, org_id)
      )`,
      'CREATE UNIQUE INDEX IF NOT EXISTS chat_rooms_name_key ON chat_rooms (org_id, lower(name))',
      `CREATE TABLE IF NOT EXISTS chat_room_members (
        org_id     UUID NOT NULL,
        room_id    UUID NOT NULL,
        user_id    UUID NOT NULL,
        joined_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (room_id, user_id),
        FOREIGN KEY (room_id, org_id) REFERENCES chat_rooms(id, org_id) ON DELETE CASCADE,
        FOREIGN KEY (org_id, user_id) REFERENCES chat_org_members(org_id, user_id) ON DELETE CASCADE
      )`,
      'CREATE INDEX IF NOT EXISTS chat_room_members_user_idx ON chat_room_members (user_id)',
    ],
  },
  {
    // specs/api/chat-bots.md: the bots of the team chat. New tables only; no column of an old table changes.
    // `chat_bots`: one row per bot of an org; only the SHA-256 of its token is kept (`token_hash`, hex, unique).
    // Names are unique per org (case insensitive) and so are prefixes (two bots never answer one command).
    // `chat_bot_commands`: what a bot says it understands, replaced as a whole by the bot. `chat_bot_channels`:
    // the one team of an org that is its bot channel (a conversation of the same org; deleting it removes the
    // row, and the next bot makes another). `chat_bot_messages`: the messages a bot wrote (authorship; the
    // message row itself is an ordinary one with no author): `bot_id` becomes null when the bot is deleted, the
    // message and its author name stay.
    name: '0088_chat_bots',
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_bots (
        id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        org_id        UUID NOT NULL REFERENCES chat_orgs(id) ON DELETE CASCADE,
        name          TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
        prefix        TEXT NOT NULL CHECK (prefix ~ '^[!?.$%&+~;,=-]{1,2}$'),
        token_hash    TEXT NOT NULL UNIQUE,
        enabled       BOOLEAN NOT NULL DEFAULT TRUE,
        created_by    UUID REFERENCES users(id) ON DELETE SET NULL,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_seen_at  TIMESTAMPTZ
      )`,
      'CREATE UNIQUE INDEX IF NOT EXISTS chat_bots_name_key ON chat_bots (org_id, lower(name))',
      'CREATE UNIQUE INDEX IF NOT EXISTS chat_bots_prefix_key ON chat_bots (org_id, prefix)',
      `CREATE TABLE IF NOT EXISTS chat_bot_commands (
        bot_id       UUID NOT NULL REFERENCES chat_bots(id) ON DELETE CASCADE,
        name         TEXT NOT NULL CHECK (name ~ '^[a-z0-9_-]{1,32}$'),
        description  TEXT NOT NULL CHECK (length(description) <= 200),
        usage        TEXT CHECK (length(usage) <= 100),
        position     INTEGER NOT NULL,
        PRIMARY KEY (bot_id, name)
      )`,
      `CREATE TABLE IF NOT EXISTS chat_bot_channels (
        org_id           UUID PRIMARY KEY REFERENCES chat_orgs(id) ON DELETE CASCADE,
        conversation_id  UUID NOT NULL UNIQUE,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        FOREIGN KEY (conversation_id, org_id) REFERENCES chat_conversations(id, org_id) ON DELETE CASCADE
      )`,
      `CREATE TABLE IF NOT EXISTS chat_bot_messages (
        message_id  UUID PRIMARY KEY REFERENCES chat_messages(id) ON DELETE CASCADE,
        bot_id      UUID REFERENCES chat_bots(id) ON DELETE SET NULL
      )`,
      'CREATE INDEX IF NOT EXISTS chat_bot_messages_bot_idx ON chat_bot_messages (bot_id) WHERE bot_id IS NOT NULL',
    ],
  },
  {
    // specs/api/auth.md#avatar-colour: the colour of a user's round avatar, a palette index (0 to
    // AVATAR_COLOR_COUNT - 1; the palette itself is packages/tokens/src/avatarColors.ts), chosen by the server
    // and never changed by anyone. One nullable column; the old backend never names it, so it keeps working on
    // the migrated database after a rollback.
    // The column is filled by a BEFORE INSERT trigger, not by the code that creates users: every way to create
    // one (setup, admin, invite, a restore, the old backend after a rollback) goes through the table, and a
    // trigger is the only place they all pass. It gives the least used index, the lowest first, under an
    // advisory lock held to the end of the transaction (two sign-ups at once would read the same counts).
    // Existing users are spread over the palette in creation order. The first statement is a DO block so that
    // a start on a migrated database does not take ACCESS EXCLUSIVE on `users` again.
    name: '0089_user_avatar_color',
    statements: [
      `DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'users' AND column_name = 'avatar_color') THEN
          ALTER TABLE users ADD COLUMN avatar_color SMALLINT CHECK (avatar_color >= 0);
        END IF;
      END $$`,
      `CREATE OR REPLACE FUNCTION public.plimail_user_avatar_color() RETURNS trigger LANGUAGE plpgsql AS $fn$
        BEGIN
          IF NEW.avatar_color IS NULL THEN
            PERFORM pg_advisory_xact_lock(7361204921);
            SELECT p.i INTO NEW.avatar_color
            FROM generate_series(0, ${AVATAR_COLOR_COUNT - 1}) AS p(i)
            LEFT JOIN (SELECT avatar_color AS c, count(*) AS n FROM users WHERE avatar_color IS NOT NULL GROUP BY 1) u
              ON u.c = p.i
            ORDER BY coalesce(u.n, 0), p.i
            LIMIT 1;
          END IF;
          RETURN NEW;
        END $fn$`,
      `CREATE OR REPLACE TRIGGER plimail_user_avatar_color
        BEFORE INSERT ON users
        FOR EACH ROW EXECUTE FUNCTION public.plimail_user_avatar_color()`,
      `DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM users WHERE avatar_color IS NULL) THEN
          PERFORM pg_advisory_xact_lock(7361204921);
          UPDATE users u SET avatar_color = o.rn % ${AVATAR_COLOR_COUNT}
          FROM (SELECT id, row_number() OVER (ORDER BY created_at NULLS FIRST, id) - 1 AS rn
            FROM users WHERE avatar_color IS NULL) o
          WHERE u.id = o.id;
        END IF;
      END $$`,
    ],
  },
  {
    // Link previews of the team chat (specs/api/chat.md#link-previews): what the server read of a page linked in a
    // message, as plain text. A row the author took off stays with `removed`, so reading the page again never brings
    // it back.
    name: '0090_chat_link_previews',
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_link_previews (
        id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        message_id       UUID NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
        org_id           UUID NOT NULL,
        conversation_id  UUID NOT NULL,
        position         SMALLINT NOT NULL,
        url              TEXT NOT NULL CHECK (length(url) <= 2000),
        site_name        TEXT NOT NULL,
        title            TEXT NOT NULL,
        description      TEXT,
        video            BOOLEAN NOT NULL DEFAULT FALSE,
        image_url        TEXT,
        image_width      INTEGER,
        image_height     INTEGER,
        removed          BOOLEAN NOT NULL DEFAULT FALSE,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (message_id, url),
        FOREIGN KEY (conversation_id, org_id) REFERENCES chat_conversations(id, org_id) ON DELETE CASCADE
      )`,
      'CREATE INDEX IF NOT EXISTS chat_link_previews_conversation_idx ON chat_link_previews (org_id, conversation_id)',
    ],
  },
  {
    // specs/api/chat-decorations.md: the decoration a user wears around their avatar (one id; what exists is the
    // server's folder of images, so no list of ids is fixed here), and the mail address an organisation admin gave to
    // each member, which only tells the others who an address is so as to draw that person's decoration beside a
    // mail (it opens no access). New tables only. An address belongs to one member per organisation (compared in its
    // normalized form, which the code stores); it goes with the membership. The decoration goes with the user.
    name: '0091_chat_decorations',
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_decorations (
        user_id     UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        worn        TEXT CHECK (length(worn) BETWEEN 1 AND 32),
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE TABLE IF NOT EXISTS chat_member_addresses (
        org_id   UUID NOT NULL,
        user_id  UUID NOT NULL,
        address  TEXT NOT NULL CHECK (length(address) BETWEEN 3 AND 254 AND address = lower(address)),
        PRIMARY KEY (org_id, user_id),
        UNIQUE (org_id, address),
        FOREIGN KEY (org_id, user_id) REFERENCES chat_org_members(org_id, user_id) ON DELETE CASCADE
      )`,
    ],
  },
  {
    // specs/api/chat.md#external-people: people of an organisation who are not its members. `chat_org_people` holds
    // everyone of an org, one org per user: its members (a row of `chat_org_members` each, written here by a trigger)
    // and the external people, who are in this table only (`external`).
    // An external person deliberately has NO row in `chat_org_members`: every query that reads the members of an org
    // leaves them out without knowing of them, the ones of an older image included. After a rollback that image finds
    // them in no organisation: chat.me says `org: null`, every other chat route is a 404, their direct messages are
    // hidden from both sides and kept for the next upgrade. A role or a column on `chat_org_members` would have made
    // the older image treat them as an ordinary member, with the whole organisation open.
    // The foreign keys that pointed at `chat_org_members` (conversation members, room members, photos, profile
    // details) point at `chat_org_people`, so that an external person can be in a conversation. For a member nothing
    // changes: joining writes the row, leaving deletes it and what hangs on it, whichever image does it. The DO
    // block finds nothing to do, and takes no lock, once it has run.
    name: '0092_chat_externals',
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_org_people (
        org_id      UUID NOT NULL REFERENCES chat_orgs(id) ON DELETE CASCADE,
        user_id     UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        external    BOOLEAN NOT NULL DEFAULT FALSE,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (org_id, user_id)
      )`,
      `CREATE OR REPLACE FUNCTION public.plimail_chat_member_joined() RETURNS trigger LANGUAGE plpgsql AS $fn$
        BEGIN
          INSERT INTO chat_org_people (org_id, user_id) VALUES (NEW.org_id, NEW.user_id)
          ON CONFLICT (org_id, user_id) DO UPDATE SET external = FALSE;
          RETURN NULL;
        END $fn$`,
      `CREATE OR REPLACE FUNCTION public.plimail_chat_member_left() RETURNS trigger LANGUAGE plpgsql AS $fn$
        BEGIN
          DELETE FROM chat_org_people WHERE org_id = OLD.org_id AND user_id = OLD.user_id AND NOT external;
          RETURN NULL;
        END $fn$`,
      `CREATE OR REPLACE TRIGGER plimail_chat_member_joined
        AFTER INSERT ON chat_org_members
        FOR EACH ROW EXECUTE FUNCTION public.plimail_chat_member_joined()`,
      `CREATE OR REPLACE TRIGGER plimail_chat_member_left
        AFTER DELETE ON chat_org_members
        FOR EACH ROW EXECUTE FUNCTION public.plimail_chat_member_left()`,
      `INSERT INTO chat_org_people (org_id, user_id, created_at)
        SELECT m.org_id, m.user_id, m.created_at FROM chat_org_members m
        WHERE NOT EXISTS (SELECT 1 FROM chat_org_people p WHERE p.user_id = m.user_id)`,
      `DO $$
      DECLARE k RECORD;
      BEGIN
        FOR k IN
          SELECT c.conname, c.conrelid::regclass AS tab, pg_get_constraintdef(c.oid) AS def
          FROM pg_constraint c
          WHERE c.contype = 'f' AND c.confrelid = 'chat_org_members'::regclass
        LOOP
          EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', k.tab, k.conname);
          EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', k.tab, k.conname,
            replace(k.def, 'chat_org_members(', 'chat_org_people('));
        END LOOP;
      END $$`,
    ],
  },
  {
    // specs/api/admin.md#admin-user-accounts. Two new tables and a trigger, nothing existing altered: the old
    // backend ignores them after a rollback.
    // `user_mfa_exemptions`: a row means « two-factor is not required of this person », while an administrator
    // prepares their account under `mfa_enforcement = required`. It ends by itself: the trigger removes it when
    // the person's `totp_enabled` becomes true, whatever wrote it (settings, sign-in enrollment on the web or in
    // an app). Turning two-factor off again later does not bring the exemption back.
    // `auth_event_details`: what an administrator's action was about (an account's address and server, never a
    // secret), beside `auth_events`, whose shape the old backend shares. It goes with the event.
    name: '0093_admin_user_accounts',
    statements: [
      `CREATE TABLE IF NOT EXISTS user_mfa_exemptions (
        user_id     UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE OR REPLACE FUNCTION public.plimail_mfa_exemption_ends() RETURNS trigger LANGUAGE plpgsql AS $fn$
        BEGIN
          DELETE FROM user_mfa_exemptions WHERE user_id = NEW.id;
          RETURN NULL;
        END $fn$`,
      `CREATE OR REPLACE TRIGGER plimail_mfa_exemption_ends
        AFTER UPDATE OF totp_enabled ON users
        FOR EACH ROW WHEN (NEW.totp_enabled) EXECUTE FUNCTION public.plimail_mfa_exemption_ends()`,
      `CREATE TABLE IF NOT EXISTS auth_event_details (
        event_id  BIGINT PRIMARY KEY REFERENCES auth_events(id) ON DELETE CASCADE,
        detail    TEXT NOT NULL CHECK (length(detail) BETWEEN 1 AND 500)
      )`,
    ],
  },
  {
    // specs/api/chat.md#mute-and-hide: what a member chose for one conversation, on which devices it notifies
    // them and whether their list shows it. No row: everything, shown. The row hangs on the membership, so leaving
    // or being taken out of a conversation (or the organisation) clears it. `chat_room_hidden`: the voice rooms a
    // person took off their list (a row: hidden). A room open to the organisation has no membership to hang it on:
    // adminRemoveMember (chat/store.ts) clears the rows of who leaves the organisation.
    // New tables only: an older image ignores them.
    name: '0095_chat_mute',
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_conversation_settings (
        conversation_id  UUID NOT NULL,
        user_id          UUID NOT NULL,
        notifications    TEXT NOT NULL DEFAULT 'all' CHECK (notifications IN ('all', 'computer', 'phone', 'none')),
        hidden           BOOLEAN NOT NULL DEFAULT FALSE,
        PRIMARY KEY (conversation_id, user_id),
        FOREIGN KEY (conversation_id, user_id)
          REFERENCES chat_conversation_members(conversation_id, user_id) ON DELETE CASCADE
      )`,
      `CREATE TABLE IF NOT EXISTS chat_room_hidden (
        room_id  UUID NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
        user_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        PRIMARY KEY (room_id, user_id)
      )`,
      'CREATE INDEX IF NOT EXISTS chat_room_hidden_user_idx ON chat_room_hidden (user_id)',
    ],
  },
  {
    // specs/api/chat.md#organisation-admins: the admins of an organisation are in every team and every voice room that
    // has a member list. Those made before the rule, and whatever an older image wrote since: run at every start,
    // it finds nothing to add once they are all in. Direct messages are not concerned. An admin starts with everything
    // read, so the history they get counts no unread message (and nothing here sends an event or a push). The rows are
    // held, so that a team, a room or a membership deleted at this moment is passed over.
    name: '0097_chat_admins_everywhere',
    statements: [
      `INSERT INTO chat_conversation_members (org_id, conversation_id, user_id, last_read_seq)
        SELECT t.org_id, t.id, t.user_id,
          COALESCE((SELECT max(x.seq) FROM chat_messages x WHERE x.conversation_id = t.id), 0)
        FROM (
          SELECT c.org_id, c.id, m.user_id
          FROM chat_conversations c JOIN chat_org_members m ON m.org_id = c.org_id AND m.role = 'admin'
          WHERE c.kind = 'team' AND NOT EXISTS (
            SELECT 1 FROM chat_conversation_members i WHERE i.conversation_id = c.id AND i.user_id = m.user_id)
          FOR KEY SHARE OF c, m
        ) t
        ON CONFLICT (conversation_id, user_id) DO NOTHING`,
      `INSERT INTO chat_room_members (org_id, room_id, user_id)
        SELECT t.org_id, t.id, t.user_id
        FROM (
          SELECT r.org_id, r.id, m.user_id
          FROM chat_rooms r JOIN chat_org_members m ON m.org_id = r.org_id AND m.role = 'admin'
          WHERE r.access <> 'org' AND NOT EXISTS (
            SELECT 1 FROM chat_room_members i WHERE i.room_id = r.id AND i.user_id = m.user_id)
          FOR KEY SHARE OF r, m
        ) t
        ON CONFLICT (room_id, user_id) DO NOTHING`,
    ],
  },
  {
    // specs/api/chat.md#chateditmessage: who changed a message when it was not its author (an administrator of the
    // organisation editing a post or a reply of a posts channel). NULL: the author, or an edit made before this column
    // existed. An older image never reads or writes it, so a rollback loses nothing but the mention of the editor.
    name: '0098_chat_edit_by',
    statements: [
      'ALTER TABLE chat_message_edits ADD COLUMN IF NOT EXISTS edited_by UUID REFERENCES users(id) ON DELETE SET NULL',
    ],
  },
  {
    // specs/api/chat.md#replies: the message a message of an ordinary conversation answers (`reply_to`, of the same
    // conversation: the code checks it). One row per reply; the reply of a post is `chat_post_meta.parent_id`, another
    // thing. What is shown of the original is read from it, never copied here. The row goes with either message.
    // New table only: an older image ignores it and shows a reply as an ordinary message.
    name: '0099_chat_replies',
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_message_replies (
        message_id       UUID PRIMARY KEY REFERENCES chat_messages(id) ON DELETE CASCADE,
        org_id           UUID NOT NULL,
        conversation_id  UUID NOT NULL,
        reply_to         UUID NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
        CHECK (reply_to <> message_id),
        FOREIGN KEY (conversation_id, org_id) REFERENCES chat_conversations(id, org_id) ON DELETE CASCADE
      )`,
      'CREATE INDEX IF NOT EXISTS chat_message_replies_to_idx ON chat_message_replies (reply_to)',
      'CREATE INDEX IF NOT EXISTS chat_message_replies_conversation_idx ON chat_message_replies (conversation_id, org_id)',
    ],
  },
  {
    // specs/api/chat-decorations.md: a decoration is unique in an organisation, the first to wear it keeps it. The
    // guarantee is a unique index on (organisation, decoration), so that two people choosing the same one at the
    // same moment cannot both get it, whatever code writes. `org_id` is the organisation of the user, kept by a
    // trigger (an older image or a restore that writes without it gets it filled), and the row goes with the
    // membership: leaving the organisation frees the decoration, as does deleting the account. Where several people
    // of an organisation wore the same one (the first release had no such rule), the one who chose it first (oldest
    // `updated_at`) keeps it and the others have none. Repeatable: nothing is left to change the second time.
    name: '0100_chat_decoration_unique',
    statements: [
      'ALTER TABLE chat_decorations ADD COLUMN IF NOT EXISTS org_id UUID',
      `CREATE OR REPLACE FUNCTION public.plimail_chat_decoration_org() RETURNS trigger LANGUAGE plpgsql AS $fn$
        BEGIN
          NEW.org_id := (SELECT p.org_id FROM chat_org_people p WHERE p.user_id = NEW.user_id);
          RETURN NEW;
        END $fn$`,
      `CREATE OR REPLACE TRIGGER plimail_chat_decoration_org
        BEFORE INSERT OR UPDATE OF user_id, worn ON chat_decorations
        FOR EACH ROW EXECUTE FUNCTION public.plimail_chat_decoration_org()`,
      `UPDATE chat_decorations d SET org_id = p.org_id
        FROM chat_org_people p WHERE p.user_id = d.user_id AND d.org_id IS DISTINCT FROM p.org_id`,
      `UPDATE chat_decorations SET worn = NULL
        WHERE worn IS NOT NULL AND org_id IS NOT NULL AND user_id IN (
          SELECT user_id FROM (
            SELECT user_id, row_number() OVER (PARTITION BY org_id, worn ORDER BY updated_at, user_id) AS n
            FROM chat_decorations WHERE worn IS NOT NULL AND org_id IS NOT NULL
          ) ranked WHERE n > 1)`,
      `DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chat_decorations_person') THEN
          ALTER TABLE chat_decorations ADD CONSTRAINT chat_decorations_person
            FOREIGN KEY (org_id, user_id) REFERENCES chat_org_people(org_id, user_id) ON DELETE CASCADE;
        END IF;
      END $$`,
      `CREATE UNIQUE INDEX IF NOT EXISTS chat_decorations_org_worn
        ON chat_decorations (org_id, worn) WHERE worn IS NOT NULL AND org_id IS NOT NULL`,
    ],
  },
  {
    // specs/api/accounts.md#accountsupdate and specs/api/chat.md#mute-and-hide: the mail accounts that notify the
    // computer alone or the phone alone while they are not muted (a table beside `email_accounts`, no row =
    // everywhere, like account_notification_folders), and the conversations that notify everywhere although the
    // person's own default (the preference `chatNotifications`) is something else. Nobody's notifications change:
    // every account notifies everywhere as before, a muted one stays muted for the computer and the phone alike
    // (`notifications_muted` is kept and comes first), and no conversation is an exception to a default nobody has
    // chosen yet. An older image ignores both.
    name: '0101_notification_places',
    statements: [
      `CREATE TABLE IF NOT EXISTS account_notification_places (
        account_id  UUID PRIMARY KEY REFERENCES email_accounts(id) ON DELETE CASCADE,
        places      TEXT NOT NULL CHECK (places IN ('computer', 'phone'))
      )`,
      // The change feed of the offline clients carries the account (0056, 0059), this setting included.
      `CREATE OR REPLACE TRIGGER plimail_sync_account_notification_places
        AFTER INSERT OR UPDATE OR DELETE ON account_notification_places
        FOR EACH ROW EXECUTE FUNCTION public.plimail_sync_account_parts()`,
      `CREATE OR REPLACE TRIGGER plimail_sync_account_notification_places_truncate
        AFTER TRUNCATE ON account_notification_places
        FOR EACH STATEMENT EXECUTE FUNCTION public.plimail_sync_truncated()`,
      'ALTER TABLE chat_conversation_settings ADD COLUMN IF NOT EXISTS everywhere BOOLEAN NOT NULL DEFAULT FALSE',
    ],
  },
  {
    // specs/api/mail-sender-verified.md: whether the sender of a mail is who the From says. `messages.sender_verified`
    // is NULL until looked at (and for a message nothing could be read from), true or false after. `trusted_authserv_id`
    // is the name of the account's receiving server, learnt from the top Received line. `sent_seals` are the mails this
    // instance sent (a fingerprint of the headers, the hashed recipients), kept 30 days; `sent_seal_claims` makes a seal
    // serve one message per receiving account. All nullable or new: an older image ignores them.
    name: '0102_sender_verified',
    statements: [
      'ALTER TABLE messages ADD COLUMN IF NOT EXISTS sender_verified BOOLEAN',
      SYNC_SENDER_VERIFIED_TRIGGER,
      'ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS trusted_authserv_id TEXT',
      `CREATE TABLE IF NOT EXISTS sent_seals (
        message_id TEXT NOT NULL,
        digest TEXT NOT NULL,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        recipients TEXT[] NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (message_id, digest)
      )`,
      'CREATE INDEX IF NOT EXISTS sent_seals_created_idx ON sent_seals (created_at)',
      `CREATE TABLE IF NOT EXISTS sent_seal_claims (
        message_id TEXT NOT NULL,
        digest TEXT NOT NULL,
        account_id UUID NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
        verified BOOLEAN NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (message_id, digest, account_id),
        FOREIGN KEY (message_id, digest) REFERENCES sent_seals (message_id, digest) ON DELETE CASCADE
      )`,
    ],
  },
  {
    // specs/api/mail-sender-verified.md: the name of an account's receiving server is what most of its last INBOX mails
    // show (one vote per mail), and the rule number of the judging an account's verdicts were made with. Two new
    // tables of this backend, nothing changed in an old one.
    name: '0103_sender_server_votes',
    statements: [
      `CREATE TABLE IF NOT EXISTS sender_server_votes (
        account_id UUID NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
        uid BIGINT NOT NULL,
        host TEXT NOT NULL,
        received_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (account_id, uid)
      )`,
      `CREATE TABLE IF NOT EXISTS sender_account_state (
        account_id UUID PRIMARY KEY REFERENCES email_accounts(id) ON DELETE CASCADE,
        rule INTEGER NOT NULL
      )`,
    ],
  },
  {
    // specs/api/auth.md#authpushsubscribe: the sign-in each browser push subscription belongs to (as push_devices has,
    // 0054): the device token or the SHA-256 of the cookie session id. A new table of this backend: an older image goes
    // on with push_subscriptions as before. The INSERT gives the subscriptions that have none 7 days, the idle life of a
    // session: a browser still signed in opens Plimail within them and registers again. It runs at each start and only
    // finds rows after the first when an older image wrote them; a date already given is never moved.
    name: '0104_push_subscription_sign_ins',
    statements: [
      `CREATE TABLE IF NOT EXISTS push_subscription_sign_ins (
        subscription_id  INTEGER PRIMARY KEY REFERENCES push_subscriptions(id) ON DELETE CASCADE,
        device_token_id  TEXT,
        session_hash     TEXT,
        legacy_until     TIMESTAMPTZ
      )`,
      `CREATE INDEX IF NOT EXISTS push_subscription_sign_ins_session_idx ON push_subscription_sign_ins (session_hash)
        WHERE session_hash IS NOT NULL`,
      `INSERT INTO push_subscription_sign_ins (subscription_id, legacy_until)
        SELECT p.id, NOW() + interval '7 days' FROM push_subscriptions p
        WHERE NOT EXISTS (SELECT 1 FROM push_subscription_sign_ins b WHERE b.subscription_id = p.id)
        ON CONFLICT DO NOTHING`,
    ],
  },
  {
    // specs/api/mail-sender-verified.md#three-states: `sender_verified` false says « not vouched for », which is also
    // what a server that says nothing gives. This keeps apart the failure the server itself reported. NULL for the
    // mail judged before (unknown); no backfill. Always written with `sender_verified`, whose trigger tells the clients.
    name: '0105_sender_failed',
    statements: ['ALTER TABLE messages ADD COLUMN IF NOT EXISTS sender_failed BOOLEAN'],
  },
  {
    // specs/api/mail-send.md ("Idempotency of a send"): what the message said, as keyed hashes, beside the key of a send
    // and of a scheduled one. NULL for the rows before (answered as they were); the old backend ignores the columns.
    name: '0106_send_content',
    statements: [
      'ALTER TABLE send_idempotency ADD COLUMN IF NOT EXISTS content JSONB',
      'ALTER TABLE scheduled_messages ADD COLUMN IF NOT EXISTS content JSONB',
    ],
  },
  {
    // specs/api/admin.md#backup-team-chat: a backup file on its way out or in, 1 MiB a row, encrypted as it leaves or came
    // (apps/api/src/backup/stage.ts). The container has no disk of its own and little memory. Rows live for one request
    // or one download. Unlogged: nothing to keep after a crash, and neither the WAL nor a replica carries the file. New
    // table only: an older image ignores it.
    name: '0107_backup_chunks',
    statements: [
      `CREATE UNLOGGED TABLE IF NOT EXISTS backup_chunks (
        file_id     UUID NOT NULL,
        seq         INTEGER NOT NULL CHECK (seq >= 0),
        data        BYTEA NOT NULL,
        seen_at     TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (file_id, seq)
      )`,
    ],
  },
  {
    // What is known of an unsubscription: 'done', 'page', 'mail' or 'failed'. NULL with `unsubscribed_at` set is a row
    // of before, where the date was written for a page or an address given too. An older image ignores the column.
    name: '0108_unsubscribe_state',
    statements: ['ALTER TABLE messages ADD COLUMN IF NOT EXISTS unsubscribe_state TEXT'],
  },
  {
    // specs/api/mail-read.md#mailnewsletters. `list_id` and `list_post` of a mail that has a `List-Unsubscribe` ('' when the
    // header is absent, NULL when not looked at: the mail of before), what was done with each sender of an account, and
    // the index of the page. Two nullable columns, a new table and an index: an older image never names any of them.
    name: '0109_newsletters',
    statements: [
      'ALTER TABLE messages ADD COLUMN IF NOT EXISTS list_id TEXT',
      'ALTER TABLE messages ADD COLUMN IF NOT EXISTS list_post TEXT',
      `CREATE TABLE IF NOT EXISTS newsletter_senders (
        account_id  UUID NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
        address     TEXT NOT NULL,
        name        TEXT NOT NULL,
        state       TEXT NOT NULL CHECK (state IN ('done', 'page', 'mail', 'failed')),
        method      TEXT NOT NULL,
        changed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (account_id, address)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_messages_newsletters ON messages (account_id, date)
        WHERE list_unsubscribe IS NOT NULL AND is_deleted = false`,
    ],
  },
  {
    // specs/api/promotions.md#storage: the Promotions folder of an account (no row: off), where a person wants the mail of
    // a sender, and the memory of what was filed, by Message-ID: a mail taken out of the folder is never filed again, after
    // a restart either. `trial` is a mail that would have been filed, `kept` one looked at closely and left in the inbox.
    // New tables only: an older image ignores them, and files nothing.
    name: '0110_promotions',
    statements: [
      `CREATE TABLE IF NOT EXISTS account_promotions (
        account_id  UUID PRIMARY KEY REFERENCES email_accounts(id) ON DELETE CASCADE,
        mode        TEXT NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'trial', 'on')),
        folder      TEXT,
        enabled_at  TIMESTAMPTZ
      )`,
      `CREATE TABLE IF NOT EXISTS promotion_senders (
        user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        address         TEXT NOT NULL,
        place           TEXT NOT NULL CHECK (place IN ('inbox', 'promotions')),
        previous_place  TEXT CHECK (previous_place IN ('inbox', 'promotions')),
        updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, address)
      )`,
      `CREATE TABLE IF NOT EXISTS promotion_moves (
        account_id     UUID NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
        message_id     TEXT NOT NULL,
        state          TEXT NOT NULL CHECK (state IN ('trial', 'moving', 'moved', 'failed', 'returned', 'kept')),
        by_person      BOOLEAN NOT NULL DEFAULT false,
        moved_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
        returned_at    TIMESTAMPTZ,
        missing_since  TIMESTAMPTZ,
        PRIMARY KEY (account_id, message_id)
      )`,
    ],
  },
  {
    // specs/api/calendar.md#create-keys: what the creation of an event or a contact got to, by the key its app gave it, so
    // that a second try ends the first. `content` is a keyed hash. And the answers to an invitation whose organizer may
    // not have been told (specs/api/calendar.md#calendarreplyevent). New tables only: an older image ignores both.
    name: '0111_create_keys',
    statements: [
      `CREATE TABLE IF NOT EXISTS create_keys (
        user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        key            UUID NOT NULL,
        kind           TEXT NOT NULL CHECK (kind IN ('event', 'contact', 'card')),
        state          TEXT NOT NULL CHECK (state IN ('claimed', 'sent', 'stored', 'mailing', 'done', 'gone')),
        uid            TEXT NOT NULL,
        place          UUID,
        content        TEXT NOT NULL,
        item_id        UUID,
        answer         JSONB,
        claim          UUID NOT NULL,
        claimed_until  TIMESTAMPTZ NOT NULL,
        created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, key)
      )`,
      `CREATE TABLE IF NOT EXISTS calendar_untold_replies (
        user_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        uid      TEXT NOT NULL,
        at       TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, uid)
      )`,
    ],
  },
  {
    // specs/api/chat.md#new-channels: someone else put this person in the conversation and they have not opened it yet.
    // False says nothing, and is what a row has that does not name the column: the members of before, and those an older
    // image adds while it still runs. So there is no backfill, which would run at every start and wipe the marks.
    name: '0112_chat_unopened',
    statements: [
      'ALTER TABLE chat_conversation_members ADD COLUMN IF NOT EXISTS unopened BOOLEAN NOT NULL DEFAULT false',
    ],
  },
  {
    // specs/api/calendar.md#calendarreplyevent: which answer a note is about, as { occurrence ('' for the series): token },
    // so that the end of one answer does not strike off the note of another. An older image does not name the column: its
    // notes take the default, an answer to the series that only a later one strikes off.
    name: '0113_untold_answers',
    statements: [
      `ALTER TABLE calendar_untold_replies
         ADD COLUMN IF NOT EXISTS answers JSONB NOT NULL DEFAULT '{"": ""}'::jsonb`,
    ],
  },
  {
    // specs/api/chat.md#chatdeletedirect: the last message of the conversation this member deleted for themselves. 0 hides
    // nothing: what the members of before have, and those an older image adds.
    name: '0114_chat_cleared',
    statements: [
      'ALTER TABLE chat_conversation_members ADD COLUMN IF NOT EXISTS cleared_seq BIGINT NOT NULL DEFAULT 0',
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
 * How long one statement of the migrations waits for a table lock before the attempt gives up. Short: while a
 * CREATE TRIGGER waits for its lock, every write to that table queues behind it.
 */
export const MIGRATION_LOCK_TIMEOUT_MS = 3_000;
/**
 * Pauses between attempts. With the 3 s lock_timeout, eight attempts give up after at most 99 s (24 s of
 * waiting, writers free the rest of the time), inside the cutover's HEALTH_TIMEOUT (120 s): the error is
 * logged before rollback.sh fires.
 */
export const MIGRATION_RETRY_DELAYS_MS = [5_000, 5_000, 10_000, 10_000, 15_000, 15_000, 15_000];

export type ApplyMigrationsOptions = {
  lockTimeoutMs?: number;
  /** One more attempt per entry; `[]` gives up at the first lock timeout. */
  retryDelaysMs?: number[];
  log?: Pick<Logger, 'warn'>;
  sleep?: (ms: number) => Promise<void>;
  /** For tests. */
  migrations?: Migration[];
};

class StatementLockTimeout extends Error {
  readonly migration: string;
  readonly statement: string;
  constructor(cause: unknown, migration: string, statement: string) {
    super((cause as Error).message, { cause });
    this.migration = migration;
    this.statement = statement;
  }
}

/**
 * Runs MIGRATIONS in order in one transaction under an advisory lock: all or nothing, serialized across
 * processes, and a no-op on a database that already has everything. There is no migrations table, the
 * statements themselves are idempotent.
 *
 * Locks (migrationLocks.ts): a trigger or an index already in place is skipped without touching its table, so
 * a start on an up-to-date database takes no lock on the old backend's tables. What still runs waits at most
 * `lockTimeoutMs` per lock (a session idle in a transaction would otherwise hold the start, and every writer
 * queued behind it, without end). On a lock timeout the whole transaction is rolled back, the holders are
 * logged, and the migrations are tried again after each of `retryDelaysMs`; then a MigrationLockTimeoutError
 * says who holds the lock. Any other error is thrown at once.
 */
export async function applyMigrations(db: Database, options: ApplyMigrationsOptions = {}): Promise<void> {
  const lockTimeoutMs = options.lockTimeoutMs ?? MIGRATION_LOCK_TIMEOUT_MS;
  const delays = options.retryDelaysMs ?? MIGRATION_RETRY_DELAYS_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const migrations = options.migrations ?? MIGRATIONS;
  for (let attempt = 1; ; attempt++) {
    try {
      await applyOnce(db, migrations, lockTimeoutMs);
      return;
    } catch (err) {
      if (!(err instanceof StatementLockTimeout)) throw err;
      const table = lockedTable(err.statement);
      const holders = await lockHolders(db, table).catch(() => []);
      const message = lockTimeoutMessage({
        migration: err.migration,
        table,
        lockTimeoutMs,
        attempts: attempt,
        holders,
      });
      const delay = delays[attempt - 1];
      if (delay === undefined) throw new MigrationLockTimeoutError(message, err.migration, table, holders);
      options.log?.warn(
        { migration: err.migration, table, holders },
        `${message} Trying again in ${delay / 1000} s.`,
      );
      await sleep(delay);
    }
  }
}

async function applyOnce(db: Database, migrations: Migration[], lockTimeoutMs: number): Promise<void> {
  await db.transaction().execute(async (trx) => {
    // The pool's statement_timeout (PG_STATEMENT_TIMEOUT_MS) is for requests: a long migration (an index on
    // a large table, a backfill) must not be cancelled half way. Lifted for this transaction only.
    await sql`SET LOCAL statement_timeout = 0`.execute(trx);
    // A second replica waits here for the first one's migrations as long as they take (0003 may scan
    // `messages` for a while): no lock_timeout on the advisory lock, whatever the role or database sets.
    await sql`SET LOCAL lock_timeout = 0`.execute(trx);
    await sql`SELECT pg_advisory_xact_lock(${LOCK_KEY})`.execute(trx);
    await sql.raw(`SET LOCAL lock_timeout = ${Math.max(1, Math.round(lockTimeoutMs))}`).execute(trx);
    for (const m of migrations) {
      for (const statement of m.statements) {
        if (!(await statementNeeded(trx, statement))) continue;
        try {
          await sql.raw(statement).execute(trx);
          await recordStatement(trx, statement);
        } catch (err) {
          if (isLockTimeout(err)) throw new StatementLockTimeout(err, m.name, statement);
          throw err;
        }
      }
    }
  });
}

/**
 * One warning per start while `recovery_email_displaced` (migration 0004) has rows, with the usernames, so
 * the admin can tell those users to set a new recovery address. A RAISE in the migration would reach no
 * log. Usernames only: addresses stay out of the logs.
 */
export async function logDisplacedRecoveryEmails(
  db: Database,
  log: { warn(obj: object, msg: string): void },
): Promise<number> {
  const exists = await sql<{
    t: string | null;
  }>`SELECT to_regclass('recovery_email_displaced')::text AS t`.execute(db);
  if (!exists.rows[0]?.t) return 0;
  const { rows } = await sql<{ username: string; kept_by: string | null }>`
    SELECT u.username, k.username AS kept_by
    FROM recovery_email_displaced d
    JOIN users u ON u.id = d.user_id
    LEFT JOIN users k ON k.id = d.kept_user_id
    ORDER BY u.username`.execute(db);
  if (rows.length === 0) return 0;
  const mfa = await sql<{ value: string | null }>`
    SELECT value FROM system_settings WHERE key = 'mfa_enforcement'`.execute(db);
  const mfaRequired = mfa.rows[0]?.value === 'required';
  log.warn(
    {
      count: rows.length,
      users: rows.map((r) => r.username),
      keptBy: rows.map((r) => r.kept_by),
      mfaRequired,
    },
    `recovery email removed from ${rows.length} account(s) that shared it with an older one (migration 0004): ` +
      'they get no reset mail until they set a new address' +
      (mfaRequired
        ? ', and without TOTP they enroll TOTP after the password alone (mfa_enforcement=required)'
        : '') +
      '. Drop table recovery_email_displaced once they have been told.',
  );
  return rows.length;
}

type SetupGaps = Awaited<ReturnType<typeof searchSetupGaps>>;

/**
 * Builds the indexes that are too slow for the startup transaction (the search indexes of
 * @plimail/core, about a minute per 100 000 messages with bodies) without blocking writes, then
 * analyzes the table. Called after applyMigrations and not awaited: search works meanwhile, only slower.
 * First, one warning when the database role could not create the search extensions or does not own
 * `messages`, with the SQL an administrator runs (search works without, accents are not ignored without
 * unaccent and it scans the messages without pg_trgm or the indexes). Never rejects, it logs.
 */
export async function buildIndexesInBackground(
  db: Database,
  log: Pick<Logger, 'info' | 'warn' | 'error'>,
  build: (db: Database, signal?: AbortSignal) => Promise<string[] | null> = (d, signal) =>
    buildConcurrentIndexes(d, undefined, signal),
  gaps: (db: Database) => Promise<SetupGaps> = searchSetupGaps,
  signal?: AbortSignal,
): Promise<void> {
  try {
    const found = await gaps(db);
    if (found.statements.length > 0) {
      log.warn(
        { extensions: found.extensions, notOwned: found.notOwned, sql: found.statements.join(' ') },
        'search extensions or indexes missing: run `sql` in the Plimail database as a superuser or the owner ' +
          'of messages, then restart; search works meanwhile, slower, and without unaccent it minds accents',
      );
    }
  } catch (err) {
    log.error({ err }, 'could not check the search extensions');
  }
  const started = Date.now();
  try {
    if (signal?.aborted) return;
    const built = await build(db, signal);
    if (built === null) log.info('search indexes: another process is building them');
    else if (built.length > 0) log.info({ built, ms: Date.now() - started }, 'search indexes built');
  } catch (err) {
    // The next start tries again (an index left INVALID is dropped and built anew).
    if (err instanceof IndexBuildStopped || signal?.aborted) {
      const built = err instanceof IndexBuildStopped ? err.built : [];
      log.warn({ built, ms: Date.now() - started }, 'search index build stopped: the next start resumes it');
      return;
    }
    log.error({ err }, 'search indexes not built: search works, but scans the messages');
  }
}

/** The background index build of a running app: `stop()` cancels it and resolves once it let go of its connection. */
export type IndexBuild = { done: Promise<void>; stop(): Promise<void> };

/** Starts `buildIndexesInBackground` with a stop handle for the graceful shutdown (main.ts). */
export function startIndexBuild(
  db: Database,
  log: Pick<Logger, 'info' | 'warn' | 'error'>,
  build?: Parameters<typeof buildIndexesInBackground>[2],
  gaps?: Parameters<typeof buildIndexesInBackground>[3],
): IndexBuild {
  const controller = new AbortController();
  const done = buildIndexesInBackground(db, log, build, gaps, controller.signal);
  return {
    done,
    stop: () => {
      controller.abort();
      return done;
    },
  };
}
