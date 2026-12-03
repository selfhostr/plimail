import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { CORE_MIGRATIONS, type DB } from '@plimail/core';
import { Kysely } from 'kysely';
import { PGliteDialect } from 'kysely-pglite-dialect';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureBaseSchema } from './baseline.ts';
import { applyMigrations, MIGRATIONS } from './migrations.ts';
import { createTestDb, type TestDb } from './testing/db.ts';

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

  it('only creates objects or inserts, never alters or drops an existing table', () => {
    // 0003 and 0004 are the data migrations agreed on #49 (option A), guarded and idempotent.
    for (const m of MIGRATIONS.filter((x) => !/^000[34]_/.test(x.name))) {
      for (const s of m.statements) {
        expect(s.trimStart()).toMatch(/^(CREATE TABLE IF NOT EXISTS|CREATE INDEX IF NOT EXISTS|INSERT INTO)/);
      }
    }
  });
});

describe('applying to a database in each state', () => {
  const open = () => {
    const client = new PGlite({ extensions: { pg_trgm } });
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
      'carddav_accounts',
      'carddav_books',
      'carddav_cards',
      'folder_sync_exclusions',
      'pending_flag_pushes',
      'recovery_email_changes',
      'sessions',
      'user_ai_settings',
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
