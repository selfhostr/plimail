import { PGlite } from '@electric-sql/pglite';
import { CORE_MIGRATIONS, type DB, IndexBuildStopped, searchSetupGaps } from '@plimail/core';
import { Kysely } from 'kysely';
import { PGliteDialect } from 'kysely-pglite-dialect';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ensureBaseSchema } from './baseline.ts';
import {
  applyMigrations,
  buildIndexesInBackground,
  MIGRATIONS,
  startIndexBuild,
  triggerFingerprint,
} from './migrations.ts';
import { createTestDb, PGLITE_EXTENSIONS, type TestDb } from './testing/db.ts';

/**
 * Functions only under our own prefix, so CREATE OR REPLACE never replaces one of the old backend.
 * A DO block is allowed only for what plain SQL cannot say (a function body that depends on where an
 * extension lives): its dollar-quoted body must create or replace `public.plimail_*` functions and nothing else.
 */
const PLAIN_OK =
  /^(CREATE TABLE IF NOT EXISTS|CREATE (UNIQUE )?INDEX IF NOT EXISTS|CREATE EXTENSION IF NOT EXISTS|CREATE OR REPLACE FUNCTION public\.plimail_|CREATE SEQUENCE IF NOT EXISTS plimail_|CREATE OR REPLACE TRIGGER plimail_|INSERT INTO)/;
const OUR_FUNCTION = /CREATE OR REPLACE FUNCTION public\.plimail_\w+/g;
/** In a DO block, to catch the error of a role that may not create it (the search extensions). */
const EXTENSION = /CREATE EXTENSION IF NOT EXISTS \w+ WITH SCHEMA public/g;

function isAllowedStatement(sql: string): boolean {
  const text = sql.trim();
  const open = /^DO\s+(\$\w*\$)/.exec(text);
  if (!open) return PLAIN_OK.test(text);
  const tag = open[1] as string;
  if (!text.endsWith(tag)) return false;
  const body = text.slice(open[0].length, text.length - tag.length);
  if (body.includes(tag)) return false;
  if (/\b(DROP|ALTER|UPDATE|DELETE|TRUNCATE|INSERT|GRANT|REVOKE)\b/i.test(body)) return false;
  const creates = body.match(/\bCREATE\b/gi) ?? [];
  const ours = (body.match(OUR_FUNCTION) ?? []).length + (body.match(EXTENSION) ?? []).length;
  return creates.length > 0 && creates.length === ours;
}

const EXPECTED: Record<string, string> = {
  registration_open: 'true',
  internal_auth_disabled: 'false',
  auth_max_attempts: '10',
  auth_window_minutes: '15',
  mfa_enforcement: 'off',
  mfa_device_trust: '30d',
  allow_private_hosts: 'false',
  allow_insecure_tls: 'false',
  allow_nonstandard_ports: 'false',
  api_tokens_enabled: 'false',
};

const settings = async (t: TestDb) => {
  const { rows } = await t.pool.query('SELECT key, value FROM system_settings');
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
};

describe('default system_settings', () => {
  let t: TestDb;
  afterEach(() => t.close());

  it('a fresh database has every default', async () => {
    t = await createTestDb();
    expect(await settings(t)).toEqual(EXPECTED);
  });

  it('keeps values changed by an admin across restarts', async () => {
    t = await createTestDb();
    await t.pool.query("UPDATE system_settings SET value = 'false' WHERE key = 'registration_open'");
    await t.pool.query("UPDATE system_settings SET value = '3' WHERE key = 'auth_max_attempts'");
    await t.pool.query("DELETE FROM system_settings WHERE key = 'mfa_enforcement'");
    await t.pool.query("INSERT INTO system_settings (key, value) VALUES ('custom_css', 'a{}')");
    await applyMigrations(t.db);
    await applyMigrations(t.db);
    expect(await settings(t)).toEqual({
      ...EXPECTED,
      registration_open: 'false',
      auth_max_attempts: '3',
      mfa_enforcement: 'off', // a deleted default comes back, it is not a value anyone chose
      custom_css: 'a{}',
    });
  });
});

describe('recovery_email_changes', () => {
  let t: TestDb;
  afterEach(() => t.close());

  it('is created once, beside users, and runs again without error', async () => {
    t = await createTestDb();
    await applyMigrations(t.db);
    const { rows } = await t.pool.query(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'recovery_email_changes' ORDER BY column_name",
    );
    expect(rows.map((r) => r.column_name)).toEqual([
      'created_at',
      'email',
      'expires_at',
      'previous_email',
      'token_hash',
      'user_id',
    ]);
  });
});

describe('calendar_shares', () => {
  let t: TestDb;
  afterEach(() => t.close());

  it('binds the shares made before to the one user holding the address, once', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const user = async (name: string) =>
      (await q('INSERT INTO users (username) VALUES ($1) RETURNING id', [name])).rows[0]?.id;
    const [own, bob, mal] = [await user('own'), await user('bob'), await user('mal')];
    const account = (u: string, email: string) =>
      q("INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'a', $2)", [u, email]);
    const acc = (
      await q(
        "INSERT INTO caldav_accounts (user_id, name, server_url, username, password) VALUES ($1, 'a', 'https://d.example/', 'u', 'p') RETURNING id",
        [own],
      )
    ).rows[0]?.id;
    const cal = (
      await q(
        "INSERT INTO calendars (account_id, user_id, url, name) VALUES ($1, $2, 'https://d.example/c/', 'c') RETURNING id",
        [acc, own],
      )
    ).rows[0]?.id;
    await account(bob, 'Bob@example.org');
    await account(bob, 'both@example.org');
    await account(mal, 'both@example.org');
    // As a database from before 0019: shares without recipients.
    await q('DROP TABLE calendar_share_recipients_backfill');
    await q('DROP TABLE calendar_share_recipients');
    for (const email of ['bob@example.org', 'both@example.org', 'later@example.org']) {
      await q('INSERT INTO calendar_shares (calendar_id, email) VALUES ($1, $2)', [cal, email]);
    }
    const bound = async () =>
      (
        await q(
          'SELECT s.email, r.user_id FROM calendar_share_recipients r JOIN calendar_shares s ON s.id = r.share_id ORDER BY s.email',
        )
      ).rows;
    await applyMigrations(t.db);
    expect(await bound()).toEqual([{ email: 'bob@example.org', user_id: bob }]);
    // Claiming an address afterwards binds nothing on the next start.
    await account(mal, 'later@example.org');
    await applyMigrations(t.db);
    expect(await bound()).toEqual([{ email: 'bob@example.org', user_id: bob }]);
  });

  it('keeps one share per address and calendar, and goes with its calendar', async () => {
    t = await createTestDb();
    await applyMigrations(t.db);
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const user = (await q("INSERT INTO users (username) VALUES ('own') RETURNING id")).rows[0]?.id;
    const acc = (
      await q(
        "INSERT INTO caldav_accounts (user_id, name, server_url, username, password) VALUES ($1, 'a', 'https://d.example/', 'u', 'p') RETURNING id",
        [user],
      )
    ).rows[0]?.id;
    const cal = (
      await q(
        "INSERT INTO calendars (account_id, user_id, url, name) VALUES ($1, $2, 'https://d.example/c/', 'c') RETURNING id",
        [acc, user],
      )
    ).rows[0]?.id;
    await q("INSERT INTO calendar_shares (calendar_id, email) VALUES ($1, 'a@example.org')", [cal]);
    await expect(
      q("INSERT INTO calendar_shares (calendar_id, email) VALUES ($1, 'a@example.org')", [cal]),
    ).rejects.toThrow();
    await expect(
      q("INSERT INTO calendar_shares (calendar_id, email) VALUES ($1, 'B@example.org')", [cal]),
    ).rejects.toThrow();
    await q("INSERT INTO calendar_public_links (calendar_id, token) VALUES ($1, 't')", [cal]);
    await q('DELETE FROM calendars WHERE id = $1', [cal]);
    expect((await q('SELECT count(*)::int AS n FROM calendar_shares')).rows).toEqual([{ n: 0 }]);
    expect((await q('SELECT count(*)::int AS n FROM calendar_public_links')).rows).toEqual([{ n: 0 }]);
  });
});

describe('user_ai_settings', () => {
  let t: TestDb;
  afterEach(() => t.close());

  it('is created off by default, and goes with its user', async () => {
    t = await createTestDb();
    await applyMigrations(t.db);
    const { rows } = await t.pool.query(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'user_ai_settings' ORDER BY column_name",
    );
    expect(rows.map((r) => r.column_name)).toEqual([
      'api_key',
      'base_url',
      'enabled',
      'model',
      'provider',
      'translate_to',
      'updated_at',
      'user_id',
    ]);
    const user = await t.pool.query(
      "INSERT INTO users (username, password_hash) VALUES ('ai', 'x') RETURNING id",
    );
    const id = user.rows[0]?.id;
    await t.pool.query('INSERT INTO user_ai_settings (user_id) VALUES ($1)', [id]);
    expect((await t.pool.query('SELECT enabled FROM user_ai_settings')).rows).toEqual([{ enabled: false }]);
    await t.pool.query('DELETE FROM users WHERE id = $1', [id]);
    expect((await t.pool.query('SELECT count(*)::int AS n FROM user_ai_settings')).rows).toEqual([{ n: 0 }]);
  });
});

describe('totp_recovery_codes', () => {
  let t: TestDb;
  afterEach(() => t.close());

  it('is created beside users, runs again without error, and goes with its user', async () => {
    t = await createTestDb();
    await applyMigrations(t.db);
    const { rows } = await t.pool.query(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'totp_recovery_codes' ORDER BY column_name",
    );
    expect(rows.map((r) => r.column_name)).toEqual([
      'code_hash',
      'created_at',
      'id',
      'secret_hash',
      'used_at',
      'user_id',
    ]);
    const { rows: users } = await t.pool.query(
      "INSERT INTO users (username, password_hash) VALUES ('dora', 'x') RETURNING id",
    );
    await t.pool.query(
      "INSERT INTO totp_recovery_codes (user_id, code_hash, secret_hash) VALUES ($1, 'h', 's')",
      [users[0].id],
    );
    await t.pool.query('DELETE FROM users WHERE id = $1', [users[0].id]);
    expect((await t.pool.query('SELECT count(*)::int AS n FROM totp_recovery_codes')).rows[0].n).toBe(0);
  });
});

describe('0060_device_token_rotation', () => {
  let t: TestDb;
  afterEach(() => t.close());

  it('adds the history table, runs again without error, and goes with its device', async () => {
    t = await createTestDb();
    const m = MIGRATIONS.find((x) => x.name === '0060_device_token_rotation');
    expect(m).toBeDefined();
    // Every statement is idempotent: run them again by hand (applyMigrations would skip a recorded name).
    for (const statement of m?.statements ?? []) await t.pool.query(statement);
    const { rows: users } = await t.pool.query(
      "INSERT INTO users (username, password_hash) VALUES ('dora', 'x') RETURNING id",
    );
    const { rows: devices } = await t.pool.query(
      "INSERT INTO device_tokens (user_id, token_hash, name, platform) VALUES ($1, 'h1', 'P', 'ios') RETURNING id",
      [users[0].id],
    );
    await t.pool.query(
      "INSERT INTO device_token_history (token_hash, device_id, grace_until) VALUES ('h0', $1, NOW())",
      [devices[0].id],
    );
    await t.pool.query('DELETE FROM users WHERE id = $1', [users[0].id]);
    expect((await t.pool.query('SELECT count(*)::int AS n FROM device_token_history')).rows[0].n).toBe(0);
  });
});

describe('our triggers (0056, 0059, 0061)', () => {
  let t: TestDb;
  afterEach(() => t.close());

  const ours = async () =>
    (
      await t.pool.query(
        `SELECT t.tgname, c.relname, t.xmin::text AS version, obj_description(t.oid, 'pg_trigger') AS comment
         FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE t.tgname LIKE 'plimail_%' ORDER BY 1, 2`,
      )
    ).rows as { tgname: string; relname: string; version: string; comment: string }[];

  it('carry the fingerprint of their statement, and a second start leaves them untouched (no lock)', async () => {
    t = await createTestDb();
    const statements = MIGRATIONS.flatMap((m) => m.statements).filter((s) =>
      s.startsWith('CREATE OR REPLACE TRIGGER plimail_'),
    );
    const before = await ours();
    expect(before).toHaveLength(statements.length);
    for (const s of statements) {
      const name = /TRIGGER (\w+)/.exec(s)?.[1];
      expect(before.find((r) => r.tgname === name)?.comment, name).toBe(triggerFingerprint(s));
    }
    await applyMigrations(t.db);
    expect(await ours()).toEqual(before);
  });

  it('a trigger whose statement changed (or without a comment) is created again, once', async () => {
    t = await createTestDb();
    await t.pool.query('COMMENT ON TRIGGER plimail_sync_messages_upd ON messages IS NULL');
    await t.pool.query('DROP TRIGGER plimail_sync_contacts_ins ON contacts');
    const before = await ours();
    await applyMigrations(t.db);
    const after = await ours();
    const changed = after.filter(
      (r) => !before.some((b) => b.tgname === r.tgname && b.version === r.version),
    );
    expect(changed.map((r) => r.tgname).sort()).toEqual([
      'plimail_sync_contacts_ins',
      'plimail_sync_messages_upd',
    ]);
    expect(after.every((r) => r.comment?.startsWith('plimail:'))).toBe(true);
  });
});

describe('triggerFingerprint', () => {
  it('the fingerprint ignores the layout of the statement, not its content', () => {
    expect(triggerFingerprint('CREATE  TRIGGER a\n  ON t')).toBe(triggerFingerprint('CREATE TRIGGER a ON t'));
    expect(triggerFingerprint('CREATE TRIGGER a ON t')).not.toBe(triggerFingerprint('CREATE TRIGGER b ON t'));
  });
});

describe('pending_flag_pushes', () => {
  let t: TestDb;
  afterEach(() => t.close());

  it('exists after the migrations, and they run again on it', async () => {
    t = await createTestDb();
    await applyMigrations(t.db);
    const { rows } = await t.pool.query(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'pending_flag_pushes' ORDER BY column_name",
    );
    expect(rows.map((r) => r.column_name)).toEqual([
      'account_id',
      'add_flags',
      'attempts',
      'created_at',
      'folder',
      'id',
      'message_id',
      'remove_flags',
      'uid',
      'uid_ceiling',
      'uid_validity',
    ]);
  });
});

describe('folder_sync_exclusions', () => {
  let t: TestDb;
  afterEach(() => t.close());

  it('exists beside folders, and an account deleted by a plain DELETE takes its rows along', async () => {
    t = await createTestDb();
    await applyMigrations(t.db);
    const { rows: cols } = await t.pool.query(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'folder_sync_exclusions' ORDER BY column_name",
    );
    expect(cols.map((r) => r.column_name)).toEqual(['account_id', 'created_at', 'path']);
    const user = await t.pool.query(
      "INSERT INTO users (username, password_hash) VALUES ('dora', 'x') RETURNING id",
    );
    const account = await t.pool.query(
      "INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'd', 'd@example.test') RETURNING id",
      [user.rows[0].id],
    );
    await t.pool.query("INSERT INTO folder_sync_exclusions (account_id, path) VALUES ($1, 'Archive')", [
      account.rows[0].id,
    ]);
    // the old backend deletes accounts with a plain DELETE
    await t.pool.query('DELETE FROM email_accounts WHERE id = $1', [account.rows[0].id]);
    expect((await t.pool.query('SELECT count(*)::int AS n FROM folder_sync_exclusions')).rows).toEqual([
      { n: 0 },
    ]);
  });
});

describe('user_session_epochs', () => {
  let t: TestDb;
  afterEach(() => t.close());

  it('exists beside users, and a user deleted by a plain DELETE takes its row along', async () => {
    t = await createTestDb();
    await applyMigrations(t.db);
    const { rows } = await t.pool.query(
      "INSERT INTO users (username, password_hash) VALUES ('carol', 'x') RETURNING id",
    );
    await t.pool.query('INSERT INTO user_session_epochs (user_id, epoch) VALUES ($1, 2)', [rows[0].id]);
    await t.pool.query('DELETE FROM users WHERE id = $1', [rows[0].id]);
    expect((await t.pool.query('SELECT count(*)::int AS n FROM user_session_epochs')).rows).toEqual([
      { n: 0 },
    ]);
  });
});

describe('MIGRATIONS', () => {
  it('has unique names, run in the order of their names (numbers may repeat), the core ones included', () => {
    const names = MIGRATIONS.map((m) => m.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual([...names].sort());
    // One sequence for apps/api and @plimail/core, ordered by name. A number may be shared (several
    // 0005_*): names already applied somewhere cannot be renamed, the full name keeps them apart.
    for (const core of CORE_MIGRATIONS) expect(names).toContain(core.name);
  });

  it('gives each migration a number of its own, apps/api and core together', () => {
    const numbers = MIGRATIONS.map((m) => m.name.slice(0, 4));
    // 0005 is held twice (recovery_email_changes, user_session_epochs): the full names still order them.
    expect(numbers.filter((n, i) => numbers.indexOf(n) !== i)).toEqual(['0005']);
  });

  it('only creates objects or inserts, never alters or drops an existing table', () => {
    // 0003 and 0004 are the data migrations agreed on #49 (option A), guarded and idempotent. A trigger of
    // ours (`plimail_*`, 0056) is the one thing attached to an existing table: no column changes.
    for (const m of MIGRATIONS.filter((x) => !/^000[34]_/.test(x.name))) {
      for (const s of m.statements) expect(isAllowedStatement(s), s).toBe(true);
    }
  });
});

describe('isAllowedStatement', () => {
  const fold = `DO $do$
    DECLARE s text := 'public';
    BEGIN
      EXECUTE format($f$CREATE OR REPLACE FUNCTION public.plimail_fold(t text) RETURNS text
        LANGUAGE sql IMMUTABLE AS $b$ SELECT lower(%1$s.unaccent(t)) $b$ $f$, s);
    END $do$`;

  it('accepts a DO block that only replaces our own functions', () => {
    expect(isAllowedStatement(fold)).toBe(true);
  });
  it('rejects a DO block that drops, alters or writes', () => {
    for (const bad of ['DROP TABLE users', 'ALTER TABLE users ADD x int', 'UPDATE users SET a = 1']) {
      expect(isAllowedStatement(`DO $do$ BEGIN ${bad}; END $do$`)).toBe(false);
    }
    expect(isAllowedStatement(fold.replace('END $do$', 'DELETE FROM t; END $do$'))).toBe(false);
    expect(isAllowedStatement(fold.replace('END $do$', 'TRUNCATE t; END $do$'))).toBe(false);
  });
  it('accepts a DO block that creates an extension if it may', () => {
    const ext = `DO $do$ BEGIN BEGIN CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;
      EXCEPTION WHEN OTHERS THEN RAISE WARNING 'no'; END; END $do$`;
    expect(isAllowedStatement(ext)).toBe(true);
    expect(isAllowedStatement(ext.replace('WITH SCHEMA public', 'WITH SCHEMA other'))).toBe(false);
    expect(isAllowedStatement(ext.replace('END; END', 'END; DROP EXTENSION unaccent; END'))).toBe(false);
  });
  it('rejects a DO block that creates anything else', () => {
    expect(isAllowedStatement(fold.replace('plimail_fold', 'other_fold'))).toBe(false);
    expect(isAllowedStatement(fold.replace('END $do$', 'CREATE TABLE t (a int); END $do$'))).toBe(false);
    expect(isAllowedStatement(`DO $do$ BEGIN PERFORM 1; END $do$`)).toBe(false);
    expect(isAllowedStatement('DO $do$ BEGIN CREATE OR REPLACE FUNCTION public.plimail_x() ...')).toBe(false);
  });
  it('accepts our own sequences and triggers only', () => {
    expect(isAllowedStatement('CREATE SEQUENCE IF NOT EXISTS plimail_x')).toBe(true);
    expect(isAllowedStatement('CREATE SEQUENCE other_x')).toBe(false);
    expect(isAllowedStatement('CREATE OR REPLACE TRIGGER plimail_x AFTER INSERT ON messages')).toBe(true);
    expect(isAllowedStatement('CREATE OR REPLACE TRIGGER other AFTER INSERT ON messages')).toBe(false);
    expect(isAllowedStatement('DROP TRIGGER plimail_x ON messages')).toBe(false);
  });
  it('still holds the plain statements to the allow list', () => {
    expect(isAllowedStatement('CREATE TABLE IF NOT EXISTS t (a int)')).toBe(true);
    expect(isAllowedStatement('DROP TABLE t')).toBe(false);
    expect(isAllowedStatement('CREATE OR REPLACE FUNCTION public.other() RETURNS int')).toBe(false);
  });
});

describe('applying to a database in each state', () => {
  const open = () => {
    const client = new PGlite({ extensions: PGLITE_EXTENSIONS });
    return { client, db: new Kysely<DB>({ dialect: new PGliteDialect(client) }) };
  };
  const tableNames = async (client: PGlite) =>
    (
      await client.query<{ n: string }>(
        "SELECT table_name AS n FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1",
      )
    ).rows.map((r) => r.n);
  const columnsOf = async (client: PGlite, table: string) =>
    (
      await client.query(
        `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`,
        [table],
      )
    ).rows;

  it('a database of the old backend gets the new tables, its own tables and rows stay as they were', async () => {
    const { client, db } = open();
    await ensureBaseSchema(db); // the dump stands for what the old backend left
    const old = await tableNames(client);
    const shapes = await Promise.all(old.map((t) => columnsOf(client, t)));
    await client.query("INSERT INTO users (username, password_hash) VALUES ('alice', 'x')");
    await applyMigrations(db);
    expect((await tableNames(client)).filter((t) => !old.includes(t))).toEqual([
      'account_notification_folders',
      'address_verification_sends',
      'calendar_public_links',
      'calendar_share_recipients',
      'calendar_share_recipients_backfill',
      'calendar_shares',
      'carddav_accounts',
      'carddav_books',
      'carddav_cards',
      'device_token_history',
      'device_tokens',
      'email_account_verifications',
      'folder_sync_exclusions',
      'instance_keys',
      'mail_attachment_uploads',
      'pending_flag_pushes',
      'push_devices',
      'recovery_email_changes',
      'sessions',
      'sync_change_horizons',
      'sync_changes',
      'totp_recovery_codes',
      'user_ai_settings',
      'user_notifications',
      'user_session_epochs',
    ]);
    expect(await Promise.all(old.map((t) => columnsOf(client, t)))).toEqual(shapes);
    expect((await client.query('SELECT username FROM users')).rows).toEqual([{ username: 'alice' }]);
    await client.close();
  });

  it('a second and a third start change nothing and keep the rows, the cascade still works', async () => {
    const { client, db } = open();
    await ensureBaseSchema(db);
    await applyMigrations(db);
    const user = await client.query<{ id: string }>(
      "INSERT INTO users (username, password_hash) VALUES ('bob', 'x') RETURNING id",
    );
    const account = await client.query<{ id: string }>(
      "INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'b', 'b@example.test') RETURNING id",
      [user.rows[0]?.id],
    );
    await client.query(
      "INSERT INTO pending_flag_pushes (account_id, folder, uid, add_flags) VALUES ($1, 'INBOX', 4, '{\\Seen}')",
      [account.rows[0]?.id],
    );
    const before = await tableNames(client);
    const cols = await columnsOf(client, 'pending_flag_pushes');
    await applyMigrations(db);
    await applyMigrations(db);
    expect(await tableNames(client)).toEqual(before);
    expect(await columnsOf(client, 'pending_flag_pushes')).toEqual(cols);
    expect((await client.query('SELECT count(*)::int AS n FROM pending_flag_pushes')).rows).toEqual([
      { n: 1 },
    ]);
    // the old backend deletes accounts with a plain DELETE: the queue rows go with them, no FK error
    await client.query('DELETE FROM email_accounts WHERE id = $1', [account.rows[0]?.id]);
    expect((await client.query('SELECT count(*)::int AS n FROM pending_flag_pushes')).rows).toEqual([
      { n: 0 },
    ]);
    await client.close();
  });

  it('starts racing each other do not fail', async () => {
    const { client, db } = open();
    await ensureBaseSchema(db);
    await Promise.all([applyMigrations(db), applyMigrations(db), applyMigrations(db)]);
    expect(await tableNames(client)).toContain('pending_flag_pushes');
    await client.close();
  });

  it('a failing statement leaves nothing behind, so the next start runs it all again', async () => {
    const { client, db } = open();
    await ensureBaseSchema(db);
    MIGRATIONS.push({
      name: '9999_broken',
      statements: ['CREATE TABLE IF NOT EXISTS probe (x int)', 'SELECT nope()'],
    });
    try {
      await expect(applyMigrations(db)).rejects.toThrow();
    } finally {
      MIGRATIONS.pop();
    }
    const names = await tableNames(client);
    expect(names).not.toContain('probe');
    expect(names).not.toContain('sessions');
    await applyMigrations(db);
    expect(await tableNames(client)).toContain('pending_flag_pushes');
    await client.close();
  });
});

describe('buildIndexesInBackground', () => {
  const logs = () => {
    const lines: [string, unknown, string?][] = [];
    const log = {
      info: (a: unknown, b?: string) => lines.push(['info', a, b]),
      warn: (a: unknown, b?: string) => lines.push(['warn', a, b]),
      error: (a: unknown, b?: string) => lines.push(['error', a, b]),
    } as never;
    return { lines, log };
  };
  const db = {} as never;
  const none = async () => ({ extensions: [], notOwned: [], statements: [] });

  it('logs what it built, nothing when everything was there, and who holds the lock', async () => {
    const { lines, log } = logs();
    await buildIndexesInBackground(db, log, async () => ['idx_messages_search_trgm'], none);
    await buildIndexesInBackground(db, log, async () => [], none);
    await buildIndexesInBackground(db, log, async () => null, none);
    expect(lines.map(([level, a, b]) => [level, b ?? a])).toEqual([
      ['info', 'search indexes built'],
      ['info', 'search indexes: another process is building them'],
    ]);
    expect((lines[0]?.[1] as { built?: string[] } | undefined)?.built).toEqual(['idx_messages_search_trgm']);
  });

  it('never rejects: a failed build is logged as an error', async () => {
    const { lines, log } = logs();
    const boom = new Error('canceling statement due to lock timeout');
    await expect(
      buildIndexesInBackground(
        db,
        log,
        async () => {
          throw boom;
        },
        none,
      ),
    ).resolves.toBeUndefined();
    expect(lines).toEqual([
      ['error', { err: boom }, 'search indexes not built: search works, but scans the messages'],
    ]);
  });

  it('warns once with the SQL to run when the role could not create an extension, and still builds', async () => {
    const { lines, log } = logs();
    const gaps = async () => ({
      extensions: ['unaccent'],
      notOwned: [],
      statements: ['CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;'],
    });
    await buildIndexesInBackground(db, log, async () => ['idx_messages_search_order'], gaps);
    expect(lines.map(([level]) => level)).toEqual(['warn', 'info']);
    expect(lines[0]?.[1]).toEqual({
      extensions: ['unaccent'],
      notOwned: [],
      sql: 'CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;',
    });
  });

  it('stop() cancels the build through its signal and settles once the build let go, logging a warning', async () => {
    const { lines, log } = logs();
    let seen: AbortSignal | undefined;
    const build = (_db: unknown, signal?: AbortSignal) =>
      new Promise<string[]>((_, reject) => {
        seen = signal;
        signal?.addEventListener('abort', () => reject(new IndexBuildStopped(['idx_messages_search_order'])));
      });
    const handle = startIndexBuild(db, log, build, none);
    await vi.waitFor(() => expect(seen).toBeDefined());
    await expect(handle.stop()).resolves.toBeUndefined();
    expect(seen?.aborted).toBe(true);
    expect(lines.map(([level, , msg]) => [level, msg])).toEqual([
      ['warn', 'search index build stopped: the next start resumes it'],
    ]);
    expect((lines[0]?.[1] as { built?: string[] } | undefined)?.built).toEqual(['idx_messages_search_order']);
    // A build already over: stop() resolves at once.
    const over = startIndexBuild(db, log, async () => [], none);
    await over.done;
    await expect(over.stop()).resolves.toBeUndefined();
  });

  it('on the real search setup of a fresh database, finds nothing missing', async () => {
    const t = await createTestDb();
    try {
      const { lines, log } = logs();
      await buildIndexesInBackground(t.db, log);
      expect(lines.filter(([level]) => level !== 'info')).toEqual([]);
    } finally {
      await t.close();
    }
  });
});

describe('search functions (core migration *_search_functions)', () => {
  let t: TestDb;
  afterEach(() => t.close());

  it('fold accents and case, and read recipients of any shape', async () => {
    t = await createTestDb();
    const { rows } = await t.pool.query(
      `SELECT public.plimail_fold('Élève ÇA') AS f,
         public.plimail_search_recipients('[{"name":"Zoë","email":"Z@X.org"}]'::jsonb, '{"email":"a"}'::jsonb) AS r,
         public.plimail_search_recipients('"text"'::jsonb, NULL) AS none`,
    );
    expect(rows[0]).toEqual({ f: 'eleve ca', r: 'zoe\nz@x.org', none: '' });
  });
});

describe('search functions without unaccent', () => {
  it('does not stop the start without unaccent: folds case only and says what to run', async () => {
    // PGlite without the unaccent extension: CREATE EXTENSION fails as it does for a role without the right.
    const client = new PGlite({ extensions: { pg_trgm: PGLITE_EXTENSIONS.pg_trgm } });
    const db = new Kysely<DB>({ dialect: new PGliteDialect(client) });
    try {
      await ensureBaseSchema(db);
      await applyMigrations(db);
      await applyMigrations(db);
      const { rows } = await client.query<{ f: string }>(`SELECT public.plimail_fold('Élève ÇA') AS f`);
      expect(rows[0]?.f).toBe('élève ça');
      expect(await searchSetupGaps(db)).toEqual({
        extensions: ['unaccent'],
        notOwned: [],
        statements: ['CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;'],
      });
    } finally {
      await db.destroy();
    }
  });
});
