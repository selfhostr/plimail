import { PGlite } from '@electric-sql/pglite';
import { searchCandidates, TRANSLATE_FROM, TRANSLATE_TO } from '@plimail/calendar';
import { CORE_MIGRATIONS, type DB, IndexBuildStopped, searchSetupGaps } from '@plimail/core';
import { Kysely } from 'kysely';
import { PGliteDialect } from 'kysely-pglite-dialect';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ensureBaseSchema } from './baseline.ts';
import {
  AVATAR_COLOR_COUNT,
  applyMigrations,
  buildIndexesInBackground,
  MIGRATIONS,
  startIndexBuild,
} from './migrations.ts';
import { createTestDb, PGLITE_EXTENSIONS, type TestDb } from './testing/db.ts';

/**
 * Functions only under our own prefix, so CREATE OR REPLACE never replaces one of the old backend.
 * A DO block is allowed only for what plain SQL cannot say (a function body that depends on where an
 * extension lives): its dollar-quoted body must create or replace `public.plimail_*` functions and nothing else.
 */
const PLAIN_OK =
  /^(CREATE (UNLOGGED )?TABLE IF NOT EXISTS|CREATE (UNIQUE )?INDEX IF NOT EXISTS|CREATE EXTENSION IF NOT EXISTS|CREATE OR REPLACE FUNCTION public\.plimail_|CREATE SEQUENCE IF NOT EXISTS plimail_|CREATE OR REPLACE TRIGGER plimail_|INSERT INTO)/;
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
    // The backfill (0019) binds bob's typed address; 0063 then unbinds it, as bob never proved it.
    await applyMigrations(t.db, {
      migrations: MIGRATIONS.filter((m) => m.name <= '0019_calendar_share_recipients'),
    });
    expect(await bound()).toEqual([{ email: 'bob@example.org', user_id: bob }]);
    // Claiming an address afterwards binds nothing on the next start.
    await account(mal, 'later@example.org');
    await applyMigrations(t.db, {
      migrations: MIGRATIONS.filter((m) => m.name <= '0019_calendar_share_recipients'),
    });
    expect(await bound()).toEqual([{ email: 'bob@example.org', user_id: bob }]);
    await applyMigrations(t.db);
    expect(await bound()).toEqual([]);
  });

  it('0063 unbinds a user who never proved the address, and keeps one whose proof expired', async () => {
    t = await createTestDb();
    await applyMigrations(t.db);
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const user = async (name: string) =>
      (await q('INSERT INTO users (username) VALUES ($1) RETURNING id', [name])).rows[0]?.id;
    const [own, bob, eve] = [await user('own'), await user('bob'), await user('eve')];
    const account = async (u: string, email: string, verifiedAt: string | null) => {
      const id = (
        await q(
          "INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'a', $2) RETURNING id",
          [u, email],
        )
      ).rows[0]?.id;
      await q(
        'INSERT INTO email_account_verifications (account_id, user_id, address, account_email, verified_at) VALUES ($1, $2, $3, $3, $4)',
        [id, u, email.toLowerCase(), verifiedAt],
      );
    };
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
    await account(bob, 'bob@example.org', '2000-01-01T00:00:00Z');
    await account(eve, 'eve@example.org', null);
    for (const email of ['bob@example.org', 'eve@example.org']) {
      const id = (
        await q(
          "INSERT INTO calendar_shares (calendar_id, email, status) VALUES ($1, $2, 'active') RETURNING id",
          [cal, email],
        )
      ).rows[0]?.id;
      await q('INSERT INTO calendar_share_recipients (share_id, user_id) VALUES ($1, $2)', [
        id,
        email.startsWith('bob') ? bob : eve,
      ]);
    }
    const m = MIGRATIONS.find((x) => x.name === '0063_calendar_share_unproven_recipients');
    expect(m).toBeDefined();
    for (let run = 0; run < 2; run++) for (const statement of m?.statements ?? []) await q(statement);
    expect(
      (
        await q(
          'SELECT s.email, s.status, r.user_id IS NOT NULL AS bound FROM calendar_shares s LEFT JOIN calendar_share_recipients r ON r.share_id = s.id ORDER BY s.email',
        )
      ).rows,
    ).toEqual([
      { email: 'bob@example.org', status: 'active', bound: true },
      { email: 'eve@example.org', status: 'pending', bound: false },
    ]);
  });

  it('0064 hashes the clear tokens, allows a NULL token, keeps hashes unique and runs again', async () => {
    t = await createTestDb();
    const upTo = MIGRATIONS.filter((m) => m.name < '0064_calendar_public_link_token_hash');
    await applyMigrations(t.db, { migrations: upTo });
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const own = (await q("INSERT INTO users (username) VALUES ('own') RETURNING id")).rows[0]?.id;
    const acc = (
      await q(
        "INSERT INTO caldav_accounts (user_id, name, server_url, username, password) VALUES ($1, 'a', 'https://d.example/', 'u', 'p') RETURNING id",
        [own],
      )
    ).rows[0]?.id;
    const mk = async (n: number) =>
      (
        await q(
          "INSERT INTO calendars (account_id, user_id, url, name) VALUES ($1, $2, $3, 'c') RETURNING id",
          [acc, own, `https://d.example/c${n}/`],
        )
      ).rows[0]?.id;
    const [c1, c2] = [await mk(1), await mk(2)];
    await q("INSERT INTO calendar_public_links (calendar_id, token) VALUES ($1, 'abc')", [c1]);
    await applyMigrations(t.db);
    await applyMigrations(t.db);
    const { rows } = await q('SELECT token, token_hash, token_enc FROM calendar_public_links');
    expect(rows).toEqual([
      {
        token: 'abc',
        token_hash: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
        token_enc: null,
      },
    ]);
    await q("INSERT INTO calendar_public_links (calendar_id, token_hash) VALUES ($1, 'h')", [c2]);
    await expect(
      q("UPDATE calendar_public_links SET token_hash = 'h' WHERE calendar_id = $1", [c1]),
    ).rejects.toThrow();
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

describe('idx_messages_inbox_category_counts (0020)', () => {
  let t: TestDb;
  afterEach(() => t.close());
  const def = async () =>
    (
      await t.pool.query(
        "SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_messages_inbox_category_counts'",
      )
    ).rows[0]?.indexdef as string | undefined;

  it('exists on a fresh database, is built on a database that lacks it, and a restart changes nothing', async () => {
    t = await createTestDb();
    const fresh = await def();
    expect(fresh).toMatch(/\(account_id, category\) INCLUDE \(is_read\)/);
    expect(fresh).toMatch(/WHERE .*is_deleted = false.*folder/s);
    // The database of an install from before this migration: everything else there, the index not yet.
    await t.pool.query('DROP INDEX idx_messages_inbox_category_counts');
    expect(await def()).toBeUndefined();
    await applyMigrations(t.db);
    expect(await def()).toBe(fresh);
    await applyMigrations(t.db);
    expect(await def()).toBe(fresh);
  });
});

describe('0085_drop_unused_message_indexes', () => {
  let t: TestDb;
  afterEach(() => t.close());
  const indexes = async () =>
    (
      await t.pool.query("SELECT indexname FROM pg_indexes WHERE tablename = 'messages' ORDER BY indexname")
    ).rows.map((r) => r.indexname as string);

  it('removes the unused indexes, keeps the ones the reads use, and a restart changes nothing', async () => {
    t = await createTestDb();
    const after = await indexes();
    for (const gone of ['idx_messages_body', 'idx_messages_search_vector', 'idx_messages_read'])
      expect(after).not.toContain(gone);
    for (const kept of [
      'idx_messages_list',
      'idx_messages_list_unread',
      'idx_messages_thread_page',
      'idx_messages_thread_key_lookup',
      'idx_messages_account_message_id_lower',
      'idx_messages_category',
      'idx_messages_thread_count',
      'idx_messages_inbox_category_counts',
    ])
      expect(after).toContain(kept);
    await applyMigrations(t.db);
    expect(await indexes()).toEqual(after);
  });
});

describe('0086_mail_inline_images', () => {
  let t: TestDb;
  afterEach(() => t.close());

  it('keeps one row per image and survives a restart', async () => {
    t = await createTestDb();
    const put = (hash: Buffer) =>
      t.pool.query('INSERT INTO mail_inline_images (hash, type, content) VALUES ($1, $2, $3)', [
        hash,
        'image/png',
        Buffer.from([1, 2, 3]),
      ]);
    await put(Buffer.alloc(32, 7));
    await expect(put(Buffer.alloc(32, 7))).rejects.toThrow();
    await expect(put(Buffer.alloc(31, 7))).rejects.toThrow();
    await applyMigrations(t.db);
    const { rows } = await t.pool.query('SELECT type, octet_length(content) AS n FROM mail_inline_images');
    expect(rows).toEqual([{ type: 'image/png', n: 3 }]);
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

describe('0062_send_idempotency', () => {
  let t: TestDb;
  afterEach(() => t.close());

  it('adds the key table, runs again without error, and goes with its user', async () => {
    t = await createTestDb();
    const m = MIGRATIONS.find((x) => x.name === '0062_send_idempotency');
    expect(m).toBeDefined();
    for (const statement of m?.statements ?? []) await t.pool.query(statement);
    const { rows: users } = await t.pool.query(
      "INSERT INTO users (username, password_hash) VALUES ('erin', 'x') RETURNING id",
    );
    await t.pool.query(
      "INSERT INTO send_idempotency (user_id, key, value, expires_at) VALUES ($1, 'k', NULL, NOW())",
      [users[0].id],
    );
    await t.pool.query('DELETE FROM users WHERE id = $1', [users[0].id]);
    expect((await t.pool.query('SELECT count(*)::int AS n FROM send_idempotency')).rows[0].n).toBe(0);
  });
});

describe('0111_create_keys', () => {
  let t: TestDb;
  afterEach(() => t.close());

  it('adds its two tables, runs again without error, and both go with their user', async () => {
    t = await createTestDb();
    const m = MIGRATIONS.find((x) => x.name === '0111_create_keys');
    expect(m).toBeDefined();
    for (const statement of m?.statements ?? []) await t.pool.query(statement);
    const { rows: users } = await t.pool.query(
      "INSERT INTO users (username, password_hash) VALUES ('erin', 'x') RETURNING id",
    );
    const id = users[0].id;
    await t.pool.query(
      `INSERT INTO create_keys (user_id, key, kind, state, uid, content, claim, claimed_until)
       VALUES ($1, gen_random_uuid(), 'event', 'claimed', 'u', '', gen_random_uuid(), now())`,
      [id],
    );
    await t.pool.query("INSERT INTO calendar_untold_replies (user_id, uid) VALUES ($1, 'u')", [id]);
    await t.pool.query('DELETE FROM users WHERE id = $1', [id]);
    for (const table of ['create_keys', 'calendar_untold_replies']) {
      expect((await t.pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, table).toBe(0);
    }
  });
});

describe('0113_untold_answers', () => {
  let t: TestDb;
  afterEach(() => t.close());

  it('keeps what an older image wrote and writes, and runs again without error', async () => {
    t = await createTestDb();
    const { rows: users } = await t.pool.query(
      "INSERT INTO users (username, password_hash) VALUES ('erin', 'x') RETURNING id",
    );
    const id = users[0].id;
    await t.pool.query('ALTER TABLE calendar_untold_replies DROP COLUMN answers');
    // The statement of the image before.
    const old = `INSERT INTO calendar_untold_replies (user_id, uid) VALUES ($1, $2)
      ON CONFLICT (user_id, uid) DO UPDATE SET at = now()`;
    await t.pool.query(old, [id, 'before']);
    const m = MIGRATIONS.find((x) => x.name === '0113_untold_answers');
    expect(m).toBeDefined();
    for (let i = 0; i < 2; i++) for (const s of m?.statements ?? []) await t.pool.query(s);
    for (const uid of ['before', 'after', 'after']) await t.pool.query(old, [id, uid]);
    const { rows } = await t.pool.query('SELECT uid, answers FROM calendar_untold_replies ORDER BY uid');
    expect(rows).toEqual([
      { uid: 'after', answers: { '': '' } },
      { uid: 'before', answers: { '': '' } },
    ]);
  });
});

describe('0068_account_deletions', () => {
  let t: TestDb;
  afterEach(() => t.close());

  it('adds the table, runs again without error, and goes with its user', async () => {
    t = await createTestDb();
    const m = MIGRATIONS.find((x) => x.name === '0068_account_deletions');
    expect(m).toBeDefined();
    for (const statement of m?.statements ?? []) await t.pool.query(statement);
    const { rows: users } = await t.pool.query(
      "INSERT INTO users (username, password_hash) VALUES ('erin', 'x') RETURNING id",
    );
    await t.pool.query(
      "INSERT INTO account_deletions (user_id, scheduled_for) VALUES ($1, NOW() + interval '7 days')",
      [users[0].id],
    );
    await t.pool.query('DELETE FROM users WHERE id = $1', [users[0].id]);
    expect((await t.pool.query('SELECT count(*)::int AS n FROM account_deletions')).rows[0].n).toBe(0);
  });
});

describe('0071_jmap', () => {
  let t: TestDb;
  afterEach(() => t.close());

  it('adds the JMAP tables, runs again without error, keeps a UID per Email and goes with its account', async () => {
    t = await createTestDb();
    const m = MIGRATIONS.find((x) => x.name === '0071_jmap');
    expect(m).toBeDefined();
    for (let run = 0; run < 2; run++)
      for (const statement of m?.statements ?? []) await t.pool.query(statement);
    const { rows: users } = await t.pool.query(
      "INSERT INTO users (username, password_hash) VALUES ('jo', 'x') RETURNING id",
    );
    const { rows: accounts } = await t.pool.query(
      "INSERT INTO email_accounts (user_id, name, email_address, protocol) VALUES ($1, 'j', 'j@x.test', 'jmap') RETURNING id",
      [users[0].id],
    );
    const account = accounts[0].id;
    const { rows: folders } = await t.pool.query(
      "INSERT INTO folders (account_id, path, name) VALUES ($1, 'INBOX', 'INBOX') RETURNING id",
      [account],
    );
    await t.pool.query(
      "INSERT INTO jmap_accounts (account_id, session_url) VALUES ($1, 'https://x.test/jmap/session')",
      [account],
    );
    expect((await t.pool.query('SELECT epoch, next_uid FROM jmap_accounts')).rows).toEqual([
      { epoch: 1, next_uid: '1' },
    ]);
    await t.pool.query("INSERT INTO jmap_emails (account_id, email_id, uid) VALUES ($1, 'M1', 1)", [account]);
    // one UID per Email: a second Email cannot take it, nor can the same Email be mapped twice
    await expect(
      t.pool.query("INSERT INTO jmap_emails (account_id, email_id, uid) VALUES ($1, 'M2', 1)", [account]),
    ).rejects.toThrow(/duplicate key/);
    await expect(
      t.pool.query("INSERT INTO jmap_emails (account_id, email_id, uid) VALUES ($1, 'M1', 2)", [account]),
    ).rejects.toThrow(/duplicate key/);
    await t.pool.query(
      "INSERT INTO jmap_mailboxes (account_id, mailbox_id, folder_id) VALUES ($1, 'a', $2)",
      [account, folders[0].id],
    );
    await expect(
      t.pool.query("INSERT INTO jmap_mailboxes (account_id, mailbox_id, folder_id) VALUES ($1, 'b', $2)", [
        account,
        folders[0].id,
      ]),
    ).rejects.toThrow(/duplicate key/);
    // the old backend deletes accounts with a plain DELETE: every JMAP row goes with it
    await t.pool.query('DELETE FROM email_accounts WHERE id = $1', [account]);
    for (const table of ['jmap_accounts', 'jmap_emails', 'jmap_mailboxes']) {
      expect((await t.pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, table).toBe(0);
    }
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
    // ours (`plimail_*`, 0056) is the one thing attached to an existing table: no column changes. 0063 and 0064
    // are the audit 5 data fixes (items 21 and 29), approved on 2026-12-06: a DELETE of wrong bindings and the
    // token hash column of calendar_public_links, both idempotent and run under the migrations' lock_timeout.
    // 0066 adds a nullable column to push_devices, a table of this backend (0054) that the old one never had.
    // 0085 drops three indexes of `messages` that nothing in this backend reads (the only DROPs, by name).
    // 0089 adds a nullable column to `users`, a trigger that fills it on insert and the backfill of the existing
    // rows: the old backend never names the column, so it still inserts and reads users after a rollback.
    // 0098 adds a nullable column to chat_message_edits, a table of this backend: an older image ignores it.
    // 0100 adds a nullable column to chat_decorations, a table of this backend (0091), a trigger that fills it, a
    // data fix (the duplicates of a decoration in one organisation lose it) and a unique index: the previous image
    // writes `(user_id, worn)` as before, the trigger gives the row its organisation, and only its second wearer of
    // the same decoration is refused.
    // 0102 adds a nullable column to `messages` and to `email_accounts`, tables of the old backend, and three tables
    // of this one: the old backend never names the columns (its inserts list theirs), so it still runs after a rollback.
    // 0103 adds two tables of this backend and changes nothing else.
    // 0105 adds a second nullable column to `messages`, which the old backend never names either.
    // 0106 adds a nullable column to `scheduled_messages`, which it never names, and to send_idempotency (0062).
    // 0108 adds a nullable column to `messages`, which the old backend never names either.
    // 0109 adds two more, a table of this backend and an index of `messages`: none of them is named by an older image.
    // 0112 adds a column with a constant default to chat_conversation_members, a table of this backend (0074): an older
    // image never names it, and the rows it adds get the default.
    // 0113 adds a column with a default to calendar_untold_replies (0111): an older image names neither it nor all columns.
    // 0114 adds a column with a constant default to chat_conversation_members, like 0112.
    // 0092: one statement points the foreign keys of the chat tables at chat_org_people instead of chat_org_members.
    // It drops and adds constraints of tables of this backend, no column and no row; the rest of 0092 is held to the
    // list like any other.
    const repoint = (s: string) =>
      s.includes("confrelid = 'chat_org_members'::regclass") &&
      s.match(/ALTER TABLE/g)?.length === 2 &&
      !/\b(DELETE|UPDATE|INSERT|TRUNCATE|COLUMN|DROP TABLE)\b/i.test(s);
    let repointed = 0;
    // 0101 adds a column with a constant default to chat_conversation_settings, a table of this backend (0095); 0102 adds two nullable columns.
    for (const m of MIGRATIONS.filter(
      (x) =>
        !/^(000[34]|0063|0064|0066|0085|0089|0098|0100|0101|0102|0103|0105|0106|0108|0109|0112|0113|0114)_/.test(
          x.name,
        ),
    )) {
      for (const s of m.statements) {
        if (m.name === '0092_chat_externals' && repoint(s)) repointed++;
        else expect(isAllowedStatement(s), s).toBe(true);
      }
    }
    expect(repointed).toBe(1);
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
      'account_deletions',
      'account_notification_folders',
      'account_notification_places',
      'account_promotions',
      'address_verification_sends',
      'ai_conversation_messages',
      'ai_conversations',
      'auth_event_details',
      'backup_chunks',
      'body_index_skips',
      'caldav_account_reminder_mutes',
      'calendar_event_search',
      'calendar_public_links',
      'calendar_reminder_mutes',
      'calendar_reminder_pushes',
      'calendar_share_recipients',
      'calendar_share_recipients_backfill',
      'calendar_shares',
      'calendar_subscription_events',
      'calendar_subscriptions',
      'calendar_untold_replies',
      'carddav_accounts',
      'carddav_books',
      'carddav_cards',
      'chat_attachments',
      'chat_bot_channels',
      'chat_bot_commands',
      'chat_bot_messages',
      'chat_bots',
      'chat_conversation_members',
      'chat_conversation_settings',
      'chat_conversations',
      'chat_decorations',
      'chat_link_previews',
      'chat_member_addresses',
      'chat_message_edits',
      'chat_message_replies',
      'chat_messages',
      'chat_org_members',
      'chat_org_people',
      'chat_orgs',
      'chat_post_meta',
      'chat_posts_channels',
      'chat_presence_settings',
      'chat_profile_details',
      'chat_profile_photos',
      'chat_reactions',
      'chat_room_hidden',
      'chat_room_members',
      'chat_rooms',
      'chat_voice_notes',
      'chat_webhooks',
      'create_keys',
      'device_token_history',
      'device_tokens',
      'email_account_verifications',
      'folder_sync_exclusions',
      'instance_keys',
      'jmap_accounts',
      'jmap_emails',
      'jmap_mailboxes',
      'mail_attachment_uploads',
      'mail_autoreply_log',
      'mail_autoreply_settings',
      'mail_inline_images',
      'message_embeddings',
      'message_pins',
      'newsletter_senders',
      'oauth_account_identities',
      'pending_flag_pushes',
      'promotion_moves',
      'promotion_senders',
      'push_device_features',
      'push_devices',
      'push_subscription_sign_ins',
      'recovery_email_changes',
      'send_idempotency',
      'sender_account_state',
      'sender_server_votes',
      'sent_seal_claims',
      'sent_seals',
      'sessions',
      'sync_change_horizons',
      'sync_changes',
      'totp_recovery_codes',
      'user_ai_settings',
      'user_mfa_exemptions',
      'user_notifications',
      'user_session_epochs',
      'user_totp_steps',
    ]);
    // The only changes to tables of the old backend: nullable columns, last, with no default (0089 fills its own
    // by a trigger, 0102 leaves NULL for « not looked at »), so what the old backend reads and writes is as it was.
    const added: Record<string, [string, string][]> = {
      users: [['avatar_color', 'smallint']],
      email_accounts: [['trusted_authserv_id', 'text']],
      messages: [
        ['sender_verified', 'boolean'],
        ['sender_failed', 'boolean'],
        ['unsubscribe_state', 'text'],
        ['list_id', 'text'],
        ['list_post', 'text'],
      ],
      scheduled_messages: [['content', 'jsonb']],
    };
    const after = await Promise.all(old.map((t) => columnsOf(client, t)));
    const expected = shapes.map((shape, i) => {
      const columns = added[old[i] as string] ?? [];
      return [
        ...shape,
        ...columns.map(([column_name, data_type]) => ({
          column_name,
          data_type,
          is_nullable: 'YES',
          column_default: null,
        })),
      ];
    });
    expect(after).toEqual(expected);
    expect((await client.query('SELECT username FROM users')).rows).toEqual([{ username: 'alice' }]);
    expect((await client.query('SELECT avatar_color FROM users')).rows).toEqual([{ avatar_color: 0 }]);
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

describe('0072_calendar_event_search', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  const ics = (summary: string, extra = '') =>
    `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:u\r\nSUMMARY:${summary}\r\n${extra}END:VEVENT\r\nEND:VCALENDAR\r\n`;

  it('writes the letters the search folds, so it stays what calendarSearch.ts expects', () => {
    const m = MIGRATIONS.find((x) => x.name === '0072_calendar_event_search');
    const text = (m?.statements ?? []).join('\n');
    expect(text).toContain(`'${TRANSLATE_FROM}',\n          '${TRANSLATE_TO}'`);
  });

  it('finds an event by an accented, folded or escaped word, follows an update and goes with the event', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const user = (await q("INSERT INTO users (username) VALUES ('u') RETURNING id")).rows[0]?.id;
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
    const add = async (href: string, ical: string) =>
      (
        await q(
          "INSERT INTO calendar_events (calendar_id, user_id, href, ical, range_start) VALUES ($1, $2, $3, $4, '2026-01-01') RETURNING id",
          [cal, user, href, ical],
        )
      ).rows[0]?.id as string;
    const found = async (word: string) =>
      (await searchCandidates(t.db, user, word).execute()).map((r) => r.id).sort();

    // A row written before the migration ran: the migration's last statement fills it.
    const old = await add('old.ics', ics('Caf\u00e9 du matin'));
    await q('DELETE FROM calendar_event_search');
    const m = MIGRATIONS.find((x) => x.name === '0072_calendar_event_search');
    for (const s of m?.statements ?? []) await q(s);
    expect(await found('CAFE')).toEqual([old]);

    // Written after: the trigger fills it. Folded line, escaped comma, upper-case accent.
    const folded = await add('f.ics', ics('Standup\\, team in Z\u00dcRICH', 'LOCATION:Room \r\n 4\r\n'));
    expect(await found('standup, team')).toEqual([folded]);
    expect(await found('zurich')).toEqual([folded]);
    expect(await found('room 4')).toEqual([folded]);
    expect(await found('caf')).toEqual([old]);

    await q('UPDATE calendar_events SET ical = $2 WHERE id = $1', [old, ics('Dentiste')]);
    expect(await found('cafe')).toEqual([]);
    expect(await found('dentiste')).toEqual([old]);

    await q('DELETE FROM calendar_events WHERE id = $1', [folded]);
    expect((await q('SELECT count(*)::int AS n FROM calendar_event_search')).rows[0]?.n).toBe(1);
  });
});

describe('0073_calendar_reminder_pushes', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('keeps one row per user and reminder, and goes with the user', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const user = (await q("INSERT INTO users (username) VALUES ('rp') RETURNING id")).rows[0]?.id;
    const claim = async () =>
      (
        await q(
          `INSERT INTO calendar_reminder_pushes (user_id, key, due_at) VALUES ($1, 'e|r|1', now())
           ON CONFLICT DO NOTHING RETURNING key`,
          [user],
        )
      ).rows.length;
    expect(await claim()).toBe(1);
    expect(await claim()).toBe(0);
    // Running the migrations again keeps the rows.
    await applyMigrations(t.db);
    expect((await q('SELECT count(*)::int AS n FROM calendar_reminder_pushes')).rows[0]?.n).toBe(1);
    await q('DELETE FROM users WHERE id = $1', [user]);
    expect((await q('SELECT count(*)::int AS n FROM calendar_reminder_pushes')).rows[0]?.n).toBe(0);
  });
});

describe('0075_push_device_features', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('keeps each feature of an install once, refuses a blank one, and goes with the install', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const user = (await q("INSERT INTO users (username) VALUES ('pf') RETURNING id")).rows[0]?.id;
    const device = (
      await q(
        `INSERT INTO push_devices (user_id, platform, endpoint, p256dh, auth, app_version, locale)
         VALUES ($1, 'ios', 'https://relay.test/push/x', 'k', 'a', '1', 'fr') RETURNING id`,
        [user],
      )
    ).rows[0]?.id;
    await q("INSERT INTO push_device_features (device_id, feature) VALUES ($1, 'calendar_reminder')", [
      device,
    ]);
    await expect(
      q("INSERT INTO push_device_features (device_id, feature) VALUES ($1, 'calendar_reminder')", [device]),
    ).rejects.toThrow();
    await expect(
      q("INSERT INTO push_device_features (device_id, feature) VALUES ($1, '')", [device]),
    ).rejects.toThrow();
    await applyMigrations(t.db);
    expect((await q('SELECT count(*)::int AS n FROM push_device_features')).rows[0]?.n).toBe(1);
    await q('DELETE FROM push_devices WHERE id = $1', [device]);
    expect((await q('SELECT count(*)::int AS n FROM push_device_features')).rows[0]?.n).toBe(0);
  });
});

describe('0074_chat', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('holds every row in its org and goes with the org, the member and the user', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const user = async (name: string) =>
      (await q('INSERT INTO users (username) VALUES ($1) RETURNING id', [name])).rows[0]?.id as string;
    const org = async (name: string) =>
      (await q('INSERT INTO chat_orgs (name) VALUES ($1) RETURNING id', [name])).rows[0]?.id as string;
    const [ann, bob] = [await user('ann'), await user('bob')];
    const [a, b] = [await org('A'), await org('B')];
    await q(
      "INSERT INTO chat_org_members (org_id, user_id, role) VALUES ($1, $2, 'admin'), ($3, $4, 'member')",
      [a, ann, b, bob],
    );
    // One org per user.
    await expect(
      q('INSERT INTO chat_org_members (org_id, user_id) VALUES ($1, $2)', [b, ann]),
    ).rejects.toThrow();
    const team = (
      await q(
        "INSERT INTO chat_conversations (org_id, kind, name) VALUES ($1, 'team', 'support') RETURNING id",
        [a],
      )
    ).rows[0]?.id as string;
    await expect(
      q("INSERT INTO chat_conversations (org_id, kind, name) VALUES ($1, 'team', 'Support')", [a]),
    ).rejects.toThrow();
    // A member of another org cannot join, and a row cannot claim another org than its conversation's.
    await expect(
      q('INSERT INTO chat_conversation_members (org_id, conversation_id, user_id) VALUES ($1, $2, $3)', [
        a,
        team,
        bob,
      ]),
    ).rejects.toThrow();
    await expect(
      q('INSERT INTO chat_conversation_members (org_id, conversation_id, user_id) VALUES ($1, $2, $3)', [
        b,
        team,
        bob,
      ]),
    ).rejects.toThrow();
    await expect(
      q("INSERT INTO chat_messages (org_id, conversation_id, author_name, body) VALUES ($1, $2, 'x', 'y')", [
        b,
        team,
      ]),
    ).rejects.toThrow();
    await q('INSERT INTO chat_conversation_members (org_id, conversation_id, user_id) VALUES ($1, $2, $3)', [
      a,
      team,
      ann,
    ]);
    await q(
      "INSERT INTO chat_messages (org_id, conversation_id, author_id, author_name, body) VALUES ($1, $2, $3, 'ann', 'hi')",
      [a, team, ann],
    );
    await applyMigrations(t.db);
    expect((await q('SELECT count(*)::int AS n FROM chat_messages')).rows[0]?.n).toBe(1);
    // Leaving the org leaves its conversations; the messages stay.
    await q('DELETE FROM chat_org_members WHERE user_id = $1', [ann]);
    expect((await q('SELECT count(*)::int AS n FROM chat_conversation_members')).rows[0]?.n).toBe(0);
    expect((await q('SELECT count(*)::int AS n FROM chat_messages')).rows[0]?.n).toBe(1);
    await q('DELETE FROM chat_orgs WHERE id = $1', [a]);
    expect((await q('SELECT count(*)::int AS n FROM chat_messages')).rows[0]?.n).toBe(0);
    expect((await q('SELECT count(*)::int AS n FROM chat_conversations')).rows[0]?.n).toBe(0);
  });

  it('deletes the webhooks of a deleted user', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const bob = (await q("INSERT INTO users (username) VALUES ('bob') RETURNING id")).rows[0]?.id;
    const org = (await q("INSERT INTO chat_orgs (name) VALUES ('A') RETURNING id")).rows[0]?.id;
    const team = (
      await q("INSERT INTO chat_conversations (org_id, kind, name) VALUES ($1, 'team', 't') RETURNING id", [
        org,
      ])
    ).rows[0]?.id;
    await q(
      "INSERT INTO chat_webhooks (org_id, conversation_id, name, token_hash, created_by) VALUES ($1, $2, 'w', 'h', $3)",
      [org, team, bob],
    );
    await q('DELETE FROM users WHERE id = $1', [bob]);
    expect((await q('SELECT count(*)::int AS n FROM chat_webhooks')).rows[0]?.n).toBe(0);
  });
});

describe('0076_chat_profile', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('keeps a photo for an organisation member only, and drops it when they leave', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const ann = (await q("INSERT INTO users (username) VALUES ('ann') RETURNING id")).rows[0]?.id;
    const bob = (await q("INSERT INTO users (username) VALUES ('bob') RETURNING id")).rows[0]?.id;
    const org = (await q("INSERT INTO chat_orgs (name) VALUES ('A') RETURNING id")).rows[0]?.id;
    await q('INSERT INTO chat_org_members (org_id, user_id) VALUES ($1, $2)', [org, ann]);
    const photo = (user: unknown, bytes = 10) =>
      q("INSERT INTO chat_profile_photos (user_id, image, etag) VALUES ($1, $2, 'e1')", [
        user,
        Buffer.alloc(bytes, 1),
      ]);
    // Bob is in no organisation: no photo.
    await expect(photo(bob)).rejects.toThrow();
    await expect(photo(ann, 0)).rejects.toThrow();
    await expect(photo(ann, 262145)).rejects.toThrow();
    await photo(ann);
    await applyMigrations(t.db);
    expect((await q('SELECT count(*)::int AS n FROM chat_profile_photos')).rows[0]?.n).toBe(1);
    await q('DELETE FROM chat_org_members WHERE user_id = $1', [ann]);
    expect((await q('SELECT count(*)::int AS n FROM chat_profile_photos')).rows[0]?.n).toBe(0);
  });

  it('keeps one presence setting per user, of a known status, and goes with the user', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const ann = (await q("INSERT INTO users (username) VALUES ('ann') RETURNING id")).rows[0]?.id;
    await q('INSERT INTO chat_presence_settings (user_id) VALUES ($1)', [ann]);
    const row = (await q('SELECT status, calendar_dnd FROM chat_presence_settings')).rows[0];
    expect(row).toEqual({ status: null, calendar_dnd: true });
    await expect(q("UPDATE chat_presence_settings SET status = 'busy'")).rejects.toThrow();
    await q("UPDATE chat_presence_settings SET status = 'dnd'");
    await expect(q('INSERT INTO chat_presence_settings (user_id) VALUES ($1)', [ann])).rejects.toThrow();
    await q('DELETE FROM users WHERE id = $1', [ann]);
    expect((await q('SELECT count(*)::int AS n FROM chat_presence_settings')).rows[0]?.n).toBe(0);
  });
});

describe('0077_chat_v2', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('keeps files and reactions in the org of their conversation and lets them go with it', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const ann = (await q("INSERT INTO users (username) VALUES ('ann') RETURNING id")).rows[0]?.id;
    const [a, b] = [
      (await q("INSERT INTO chat_orgs (name) VALUES ('A') RETURNING id")).rows[0]?.id,
      (await q("INSERT INTO chat_orgs (name) VALUES ('B') RETURNING id")).rows[0]?.id,
    ];
    const team = (
      await q("INSERT INTO chat_conversations (org_id, kind, name) VALUES ($1, 'team', 't') RETURNING id", [
        a,
      ])
    ).rows[0]?.id;
    const msg = (
      await q(
        "INSERT INTO chat_messages (org_id, conversation_id, author_id, author_name, body) VALUES ($1, $2, $3, 'ann', '') RETURNING id",
        [a, team, ann],
      )
    ).rows[0]?.id;
    const file = (org: unknown, message: unknown) =>
      q(
        `INSERT INTO chat_attachments (org_id, conversation_id, message_id, uploaded_by, filename, content_type, size, data)
         VALUES ($1, $2, $3, $4, 'a.txt', 'text/plain', 1, '\\x41')`,
        [org, team, message, ann],
      );
    const react = (org: unknown) =>
      q(
        "INSERT INTO chat_reactions (org_id, conversation_id, message_id, user_id, emoji) VALUES ($1, $2, $3, $4, '👍')",
        [org, team, msg, ann],
      );
    await expect(file(b, msg)).rejects.toThrow();
    await expect(react(b)).rejects.toThrow();
    await file(a, msg);
    await file(a, null);
    await react(a);
    await expect(react(a)).rejects.toThrow();
    await applyMigrations(t.db);
    await q('DELETE FROM users WHERE id = $1', [ann]);
    expect((await q('SELECT count(*)::int AS n FROM chat_reactions')).rows[0]?.n).toBe(0);
    expect((await q('SELECT count(*)::int AS n FROM chat_attachments')).rows[0]?.n).toBe(2);
    await q('DELETE FROM chat_messages WHERE id = $1', [msg]);
    expect((await q('SELECT count(*)::int AS n FROM chat_attachments')).rows[0]?.n).toBe(1);
    await q('DELETE FROM chat_orgs WHERE id = $1', [a]);
    expect((await q('SELECT count(*)::int AS n FROM chat_attachments')).rows[0]?.n).toBe(0);
  });
});

describe('0078_chat_v21', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('keeps the edit dates of a message in its org and lets them go with the message', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const ann = (await q("INSERT INTO users (username) VALUES ('ann') RETURNING id")).rows[0]?.id;
    const [a, b] = [
      (await q("INSERT INTO chat_orgs (name) VALUES ('A') RETURNING id")).rows[0]?.id,
      (await q("INSERT INTO chat_orgs (name) VALUES ('B') RETURNING id")).rows[0]?.id,
    ];
    const team = (
      await q("INSERT INTO chat_conversations (org_id, kind, name) VALUES ($1, 'team', 't') RETURNING id", [
        a,
      ])
    ).rows[0]?.id;
    const msg = (
      await q(
        "INSERT INTO chat_messages (org_id, conversation_id, author_id, author_name, body) VALUES ($1, $2, $3, 'ann', 'x') RETURNING id",
        [a, team, ann],
      )
    ).rows[0]?.id;
    const mark = (org: unknown, edited: string | null, deleted: string | null) =>
      q(
        'INSERT INTO chat_message_edits (message_id, org_id, conversation_id, edited_at, deleted_at) VALUES ($1, $2, $3, $4, $5)',
        [msg, org, team, edited, deleted],
      );
    await expect(mark(b, 'now', null)).rejects.toThrow();
    await expect(mark(a, null, null)).rejects.toThrow();
    await mark(a, 'now', null);
    await expect(mark(a, null, 'now')).rejects.toThrow();
    await applyMigrations(t.db);
    expect((await q('SELECT count(*)::int AS n FROM chat_message_edits')).rows[0]?.n).toBe(1);
    await q('DELETE FROM chat_messages WHERE id = $1', [msg]);
    expect((await q('SELECT count(*)::int AS n FROM chat_message_edits')).rows[0]?.n).toBe(0);
  });
});

describe('0079_chat_profile_custom', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('keeps the profile details of an organisation member only, and drops them when they leave', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const ann = (await q("INSERT INTO users (username) VALUES ('ann') RETURNING id")).rows[0]?.id;
    const bob = (await q("INSERT INTO users (username) VALUES ('bob') RETURNING id")).rows[0]?.id;
    const org = (await q("INSERT INTO chat_orgs (name) VALUES ('A') RETURNING id")).rows[0]?.id;
    await q('INSERT INTO chat_org_members (org_id, user_id) VALUES ($1, $2)', [org, ann]);
    const details = (user: unknown, title: string | null = 'Manager') =>
      q(
        "INSERT INTO chat_profile_details (user_id, status_text, status_emoji, job_title) VALUES ($1, 'Away', '🏖️', $2)",
        [user, title],
      );
    await expect(details(bob)).rejects.toThrow();
    await expect(details(ann, '')).rejects.toThrow();
    await expect(details(ann, 'x'.repeat(1001))).rejects.toThrow();
    await details(ann);
    await expect(details(ann)).rejects.toThrow();
    await applyMigrations(t.db);
    expect((await q('SELECT count(*)::int AS n FROM chat_profile_details')).rows[0]?.n).toBe(1);
    await q('DELETE FROM chat_org_members WHERE user_id = $1', [ann]);
    expect((await q('SELECT count(*)::int AS n FROM chat_profile_details')).rows[0]?.n).toBe(0);
  });
});

describe('0080_calendar_reminder_mutes', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('keeps one mute per calendar and per account, and lets them go with their owner', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const user = (await q("INSERT INTO users (username) VALUES ('mu') RETURNING id")).rows[0]?.id;
    const account = (
      await q(
        "INSERT INTO caldav_accounts (user_id, name, server_url, username, password) VALUES ($1, 'a', 'https://x', 'u', 'p') RETURNING id",
        [user],
      )
    ).rows[0]?.id;
    const cal = (
      await q(
        "INSERT INTO calendars (account_id, user_id, url, name) VALUES ($1, $2, '/c', 'c') RETURNING id",
        [account, user],
      )
    ).rows[0]?.id;
    await q('INSERT INTO calendar_reminder_mutes (calendar_id, user_id) VALUES ($1, $2)', [cal, user]);
    await expect(
      q('INSERT INTO calendar_reminder_mutes (calendar_id, user_id) VALUES ($1, $2)', [cal, user]),
    ).rejects.toThrow();
    await q('INSERT INTO caldav_account_reminder_mutes (account_id, user_id) VALUES ($1, $2)', [
      account,
      user,
    ]);
    // Running the migrations again keeps the rows.
    await applyMigrations(t.db);
    expect((await q('SELECT count(*)::int AS n FROM calendar_reminder_mutes')).rows[0]?.n).toBe(1);
    // The calendar goes with its account, and its mute with it; the account's own mute goes with the account.
    await q('DELETE FROM caldav_accounts WHERE id = $1', [account]);
    expect((await q('SELECT count(*)::int AS n FROM calendar_reminder_mutes')).rows[0]?.n).toBe(0);
    expect((await q('SELECT count(*)::int AS n FROM caldav_account_reminder_mutes')).rows[0]?.n).toBe(0);
  });
});

describe('0081_body_index_skips', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('keeps one skip per message, and lets it go with its message or its account', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const user = (await q("INSERT INTO users (username) VALUES ('bi') RETURNING id")).rows[0]?.id;
    const account = (
      await q(
        "INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'a', 'bi@x.test') RETURNING id",
        [user],
      )
    ).rows[0]?.id;
    const msg = async (uid: number) =>
      (
        await q("INSERT INTO messages (account_id, uid, folder) VALUES ($1, $2, 'INBOX') RETURNING id", [
          account,
          uid,
        ])
      ).rows[0]?.id;
    const m1 = await msg(1);
    const m2 = await msg(2);
    await q("INSERT INTO body_index_skips (message_id, account_id, reason) VALUES ($1, $2, 'too_big')", [
      m1,
      account,
    ]);
    await expect(
      q("INSERT INTO body_index_skips (message_id, account_id, reason) VALUES ($1, $2, 'gone')", [
        m1,
        account,
      ]),
    ).rejects.toThrow();
    await q("INSERT INTO body_index_skips (message_id, account_id, reason) VALUES ($1, $2, 'gone')", [
      m2,
      account,
    ]);
    await applyMigrations(t.db);
    expect((await q('SELECT count(*)::int AS n FROM body_index_skips')).rows[0]?.n).toBe(2);
    await q('DELETE FROM messages WHERE id = $1', [m1]);
    expect((await q('SELECT count(*)::int AS n FROM body_index_skips')).rows[0]?.n).toBe(1);
    await q('DELETE FROM email_accounts WHERE id = $1', [account]);
    expect((await q('SELECT count(*)::int AS n FROM body_index_skips')).rows[0]?.n).toBe(0);
  });
});

describe('0082_message_embeddings', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('keeps one vector per message, and lets it go with its message or its account', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const user = (await q("INSERT INTO users (username) VALUES ('se') RETURNING id")).rows[0]?.id;
    const account = (
      await q(
        "INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'a', 'se@x.test') RETURNING id",
        [user],
      )
    ).rows[0]?.id;
    const msg = async (uid: number) =>
      (
        await q("INSERT INTO messages (account_id, uid, folder) VALUES ($1, $2, 'INBOX') RETURNING id", [
          account,
          uid,
        ])
      ).rows[0]?.id;
    const m1 = await msg(1);
    const m2 = await msg(2);
    const put = (id: string) =>
      q(
        "INSERT INTO message_embeddings (message_id, account_id, model, dims, vec) VALUES ($1, $2, 'm', 4, '\\x0000803f01020304')",
        [id, account],
      );
    await put(m1);
    await expect(put(m1)).rejects.toThrow();
    await put(m2);
    await applyMigrations(t.db);
    expect((await q('SELECT count(*)::int AS n FROM message_embeddings')).rows[0]?.n).toBe(2);
    await q('DELETE FROM messages WHERE id = $1', [m1]);
    expect((await q('SELECT count(*)::int AS n FROM message_embeddings')).rows[0]?.n).toBe(1);
    await q('DELETE FROM email_accounts WHERE id = $1', [account]);
    expect((await q('SELECT count(*)::int AS n FROM message_embeddings')).rows[0]?.n).toBe(0);
  });
});

describe('0083_chat_voice_notes', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('holds one row per file, in the org of its conversation, and lets it go with the file', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const [a, b] = [
      (await q("INSERT INTO chat_orgs (name) VALUES ('A') RETURNING id")).rows[0]?.id,
      (await q("INSERT INTO chat_orgs (name) VALUES ('B') RETURNING id")).rows[0]?.id,
    ];
    const team = (
      await q("INSERT INTO chat_conversations (org_id, kind, name) VALUES ($1, 'team', 't') RETURNING id", [
        a,
      ])
    ).rows[0]?.id;
    const file = (
      await q(
        `INSERT INTO chat_attachments (org_id, conversation_id, filename, content_type, size, data)
         VALUES ($1, $2, 'v.webm', 'audio/webm', 1, '\\x41') RETURNING id`,
        [a, team],
      )
    ).rows[0]?.id;
    const note = (org: unknown, ms: number, wave: number[]) =>
      q(
        'INSERT INTO chat_voice_notes (attachment_id, org_id, conversation_id, duration_ms, waveform) VALUES ($1, $2, $3, $4, $5)',
        [file, org, team, ms, wave],
      );
    await expect(note(b, 1000, [1])).rejects.toThrow();
    await expect(note(a, 300_001, [1])).rejects.toThrow();
    await expect(note(a, 0, [1])).rejects.toThrow();
    await expect(note(a, 1000, [])).rejects.toThrow();
    await note(a, 1000, [1, 50, 100]);
    await expect(note(a, 1000, [1])).rejects.toThrow();
    await applyMigrations(t.db);
    expect((await q('SELECT status FROM chat_voice_notes')).rows[0]?.status).toBe('pending');
    await q('DELETE FROM chat_attachments WHERE id = $1', [file]);
    expect((await q('SELECT count(*)::int AS n FROM chat_voice_notes')).rows[0]?.n).toBe(0);
  });
});

describe('0084_chat_posts', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('keeps a posts flag per channel and a title or parent per message, and lets them go with their rows', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const [a, b] = [
      (await q("INSERT INTO chat_orgs (name) VALUES ('A') RETURNING id")).rows[0]?.id,
      (await q("INSERT INTO chat_orgs (name) VALUES ('B') RETURNING id")).rows[0]?.id,
    ];
    const team = (
      await q("INSERT INTO chat_conversations (org_id, kind, name) VALUES ($1, 'team', 't') RETURNING id", [
        a,
      ])
    ).rows[0]?.id;
    await expect(
      q('INSERT INTO chat_posts_channels (conversation_id, org_id) VALUES ($1, $2)', [team, b]),
    ).rejects.toThrow();
    await q('INSERT INTO chat_posts_channels (conversation_id, org_id) VALUES ($1, $2)', [team, a]);
    const msg = async () =>
      (
        await q(
          "INSERT INTO chat_messages (org_id, conversation_id, author_name, body) VALUES ($1, $2, 'x', 'b') RETURNING id",
          [a, team],
        )
      ).rows[0]?.id;
    const [post, reply] = [await msg(), await msg()];
    const meta = (id: unknown, title: string | null, parent: unknown, org: unknown = a) =>
      q(
        'INSERT INTO chat_post_meta (message_id, org_id, conversation_id, title, parent_id) VALUES ($1, $2, $3, $4, $5)',
        [id, org, team, title, parent],
      );
    await expect(meta(post, '', null)).rejects.toThrow();
    await expect(meta(post, 't', reply)).rejects.toThrow();
    await expect(meta(post, 't', null, b)).rejects.toThrow();
    await meta(post, 'Hello', null);
    await meta(reply, null, post);
    await applyMigrations(t.db);
    expect((await q('SELECT count(*)::int AS n FROM chat_post_meta')).rows[0]?.n).toBe(2);
    await q('DELETE FROM chat_messages WHERE id = $1', [post]);
    expect((await q('SELECT count(*)::int AS n FROM chat_post_meta')).rows[0]?.n).toBe(0);
    await q('DELETE FROM chat_conversations WHERE id = $1', [team]);
    expect((await q('SELECT count(*)::int AS n FROM chat_posts_channels')).rows[0]?.n).toBe(0);
  });
});

describe('0087_chat_rooms', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('keeps rooms per org with unique names, and a membership goes with the room or the org membership', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const [a, b] = [
      (await q("INSERT INTO chat_orgs (name) VALUES ('A') RETURNING id")).rows[0]?.id,
      (await q("INSERT INTO chat_orgs (name) VALUES ('B') RETURNING id")).rows[0]?.id,
    ];
    const user = (await q("INSERT INTO users (username, password_hash) VALUES ('u', 'x') RETURNING id"))
      .rows[0]?.id;
    await q('INSERT INTO chat_org_members (org_id, user_id) VALUES ($1, $2)', [a, user]);
    const room = (name: string, org: unknown = a, access = 'org', max: number | null = null) =>
      q(
        'INSERT INTO chat_rooms (org_id, name, access, max_participants) VALUES ($1, $2, $3, $4) RETURNING id',
        [org, name, access, max],
      );
    const id = (await room('Lobby')).rows[0]?.id;
    await expect(room('lobby')).rejects.toThrow();
    await room('Lobby', b);
    await expect(room('x', a, 'secret')).rejects.toThrow();
    await expect(room('y', a, 'org', 1)).rejects.toThrow();
    await expect(room('z', a, 'org', 51)).rejects.toThrow();
    await room('w', a, 'org', 50);
    const member = (org: unknown) =>
      q('INSERT INTO chat_room_members (org_id, room_id, user_id) VALUES ($1, $2, $3)', [org, id, user]);
    await expect(member(b)).rejects.toThrow();
    await member(a);
    await applyMigrations(t.db);
    await q('DELETE FROM chat_org_members WHERE user_id = $1', [user]);
    expect((await q('SELECT count(*)::int AS n FROM chat_room_members')).rows[0]?.n).toBe(0);
    await q('INSERT INTO chat_org_members (org_id, user_id) VALUES ($1, $2)', [a, user]);
    await member(a);
    await q('DELETE FROM chat_rooms WHERE id = $1', [id]);
    expect((await q('SELECT count(*)::int AS n FROM chat_room_members')).rows[0]?.n).toBe(0);
  });
});

describe('0088_chat_bots', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('keeps bots per org with unique names and prefixes; their rows follow the bot, the channel and the message', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const [a, b] = [
      (await q("INSERT INTO chat_orgs (name) VALUES ('A') RETURNING id")).rows[0]?.id,
      (await q("INSERT INTO chat_orgs (name) VALUES ('B') RETURNING id")).rows[0]?.id,
    ];
    const bot = (name: string, prefix: string, org: unknown = a, hash = `h-${name}-${org}`) =>
      q('INSERT INTO chat_bots (org_id, name, prefix, token_hash) VALUES ($1, $2, $3, $4) RETURNING id', [
        org,
        name,
        prefix,
        hash,
      ]);
    const id = (await bot('Snake', '!')).rows[0]?.id;
    await expect(bot('snake', '?')).rejects.toThrow();
    await expect(bot('Other', '!')).rejects.toThrow();
    await expect(bot('Bad', 'ab')).rejects.toThrow();
    await expect(bot('Long', '!!!')).rejects.toThrow();
    await expect(bot('Same', '?', a, 'h-Snake-' + a)).rejects.toThrow();
    await bot('Snake', '!', b);
    await q(
      "INSERT INTO chat_bot_commands (bot_id, name, description, position) VALUES ($1, 'play', 'x', 0)",
      [id],
    );
    await expect(
      q("INSERT INTO chat_bot_commands (bot_id, name, description, position) VALUES ($1, 'Play', 'x', 1)", [
        id,
      ]),
    ).rejects.toThrow();
    const conv = (
      await q(
        "INSERT INTO chat_conversations (org_id, kind, name) VALUES ($1, 'team', 'bots') RETURNING id",
        [a],
      )
    ).rows[0]?.id;
    await expect(
      q('INSERT INTO chat_bot_channels (org_id, conversation_id) VALUES ($1, $2)', [b, conv]),
    ).rejects.toThrow();
    await q('INSERT INTO chat_bot_channels (org_id, conversation_id) VALUES ($1, $2)', [a, conv]);
    const msg = (
      await q(
        "INSERT INTO chat_messages (org_id, conversation_id, author_name, body) VALUES ($1, $2, 'Snake', 'hi') RETURNING id",
        [a, conv],
      )
    ).rows[0]?.id;
    await q('INSERT INTO chat_bot_messages (message_id, bot_id) VALUES ($1, $2)', [msg, id]);
    await applyMigrations(t.db);
    await q('DELETE FROM chat_bots WHERE id = $1', [id]);
    expect((await q('SELECT count(*)::int AS n FROM chat_bot_commands')).rows[0]?.n).toBe(0);
    const row = (await q('SELECT bot_id FROM chat_bot_messages WHERE message_id = $1', [msg])).rows[0];
    expect(row).toEqual({ bot_id: null });
    await q('DELETE FROM chat_conversations WHERE id = $1', [conv]);
    expect((await q('SELECT count(*)::int AS n FROM chat_bot_channels')).rows[0]?.n).toBe(0);
    expect((await q('SELECT count(*)::int AS n FROM chat_bot_messages')).rows[0]?.n).toBe(0);
  });
});

describe('0089_user_avatar_color', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  const colours = async (names: string[]) =>
    (
      await t.pool.query(
        // In the order of `names`: two users made in the same millisecond have no order of their own.
        'SELECT avatar_color FROM users WHERE username = ANY($1::text[]) ORDER BY array_position($1::text[], username::text)',
        [names],
      )
    ).rows.map((r) => r.avatar_color as number);

  it('spreads the users that exist over the palette in creation order, and runs again', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    // A database from before 0089: no column, no trigger.
    await q('DROP TRIGGER plimail_user_avatar_color ON users');
    await q('ALTER TABLE users DROP COLUMN avatar_color');
    const n = AVATAR_COLOR_COUNT * 2 + 3;
    for (let i = 0; i < n; i++) {
      await q("INSERT INTO users (username, created_at) VALUES ($1, now() - ($2 || ' minutes')::interval)", [
        `u${i}`,
        String(n - i),
      ]);
    }
    await applyMigrations(t.db);
    const names = Array.from({ length: n }, (_, i) => `u${i}`);
    const got = await colours(names);
    expect(got).toEqual(names.map((_, i) => i % AVATAR_COLOR_COUNT));
    await applyMigrations(t.db);
    expect(await colours(names)).toEqual(got);
  });

  it('gives a new user the least used index, the lowest first, whatever inserts it', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const first = AVATAR_COLOR_COUNT;
    // No reuse while a free index remains: one user each, in order.
    for (let i = 0; i < first; i++) await q('INSERT INTO users (username) VALUES ($1)', [`n${i}`]);
    expect(await colours(Array.from({ length: first }, (_, i) => `n${i}`))).toEqual(
      Array.from({ length: first }, (_, i) => i),
    );
    // A freed index is the next one; then the lowest again.
    await q("DELETE FROM users WHERE username = 'n3'");
    await q("INSERT INTO users (username) VALUES ('again')");
    expect(await colours(['again'])).toEqual([3]);
    await q("INSERT INTO users (username) VALUES ('second')");
    expect(await colours(['second'])).toEqual([0]);
    // One statement with several rows counts the rows it has just inserted.
    await q("INSERT INTO users (username) VALUES ('m1'), ('m2'), ('m3')");
    expect(await colours(['m1', 'm2', 'm3'])).toEqual([1, 2, 3]);
    // An index set by hand (a restore) is kept.
    await q("INSERT INTO users (username, avatar_color) VALUES ('kept', 7)");
    expect(await colours(['kept'])).toEqual([7]);
  });
});

describe('0091_chat_decorations', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('keeps one decoration per user, and one address per member and per organisation, that go with them', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const user = async (name: string) =>
      (await q('INSERT INTO users (username) VALUES ($1) RETURNING id', [name])).rows[0]?.id;
    const [ann, bob] = [await user('ann'), await user('bob')];
    const [a, b] = [
      (await q("INSERT INTO chat_orgs (name) VALUES ('A') RETURNING id")).rows[0]?.id,
      (await q("INSERT INTO chat_orgs (name) VALUES ('B') RETURNING id")).rows[0]?.id,
    ];
    await q('INSERT INTO chat_org_members (org_id, user_id) VALUES ($1, $2), ($1, $3)', [a, ann, bob]);
    await applyMigrations(t.db);
    await q('INSERT INTO chat_decorations (user_id, worn) VALUES ($1, $2)', [ann, 'or']);
    await expect(q('INSERT INTO chat_decorations (user_id) VALUES ($1)', [ann])).rejects.toThrow();
    await expect(q("UPDATE chat_decorations SET worn = ''")).rejects.toThrow();
    const address = (org: unknown, who: unknown, text: string) =>
      q('INSERT INTO chat_member_addresses (org_id, user_id, address) VALUES ($1, $2, $3)', [org, who, text]);
    await address(a, ann, 'ann@example.test');
    await expect(address(a, bob, 'ann@example.test')).rejects.toThrow();
    await expect(address(a, ann, 'other@example.test')).rejects.toThrow();
    await expect(address(a, bob, 'Bob@Example.test')).rejects.toThrow();
    await expect(address(b, bob, 'bob@example.test')).rejects.toThrow();
    await address(a, bob, 'bob@example.test');
    await q('DELETE FROM chat_org_members WHERE user_id = $1', [bob]);
    expect((await q('SELECT count(*)::int AS n FROM chat_member_addresses')).rows[0]?.n).toBe(1);
    await q('DELETE FROM users WHERE id = $1', [ann]);
    expect((await q('SELECT count(*)::int AS n FROM chat_decorations')).rows[0]?.n).toBe(0);
    expect((await q('SELECT count(*)::int AS n FROM chat_member_addresses')).rows[0]?.n).toBe(0);
  });
});

describe('0100_chat_decoration_unique', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('keeps the first to have chosen a decoration of each organisation, and is repeatable', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    // The database of the first release: no index yet, so that several people may wear the same decoration.
    await q('DROP INDEX chat_decorations_org_worn');
    const user = async (name: string) =>
      (await q('INSERT INTO users (username) VALUES ($1) RETURNING id', [name])).rows[0]?.id;
    const [ann, bob, cy, dee, eve] = [
      await user('ann'),
      await user('bob'),
      await user('cy'),
      await user('dee'),
      await user('eve'),
    ];
    const [a, b] = [
      (await q("INSERT INTO chat_orgs (name) VALUES ('A') RETURNING id")).rows[0]?.id,
      (await q("INSERT INTO chat_orgs (name) VALUES ('B') RETURNING id")).rows[0]?.id,
    ];
    await q('INSERT INTO chat_org_members (org_id, user_id) VALUES ($1, $2), ($1, $3), ($1, $4), ($5, $6)', [
      a,
      ann,
      bob,
      cy,
      b,
      dee,
    ]);
    // The first release let several wear the same one: bob chose it first, then ann, and cy has another. In the
    // other organisation dee has it too (it is not shared), and eve is in none.
    const wear = (who: unknown, worn: string, at: string) =>
      q('INSERT INTO chat_decorations (user_id, worn, updated_at) VALUES ($1, $2, $3)', [who, worn, at]);
    await wear(ann, 'or', '2026-12-02T10:00:00Z');
    await wear(bob, 'or', '2026-12-01T10:00:00Z');
    await wear(cy, 'argent', '2026-12-03T10:00:00Z');
    await wear(dee, 'or', '2026-12-04T10:00:00Z');
    await wear(eve, 'or', '2026-12-05T10:00:00Z');
    await applyMigrations(t.db);
    const worn = async () =>
      Object.fromEntries(
        (
          await q('SELECT u.username, d.worn FROM chat_decorations d JOIN users u ON u.id = d.user_id')
        ).rows.map((r) => [r.username, r.worn]),
      );
    const expected = { ann: null, bob: 'or', cy: 'argent', dee: 'or', eve: 'or' };
    expect(await worn()).toEqual(expected);
    // Run again (the migrations run at every start): nothing left to change.
    await applyMigrations(t.db);
    expect(await worn()).toEqual(expected);
    // The index refuses a second one, the organisation follows the user, the row goes with the membership.
    await expect(q("UPDATE chat_decorations SET worn = 'or' WHERE user_id = $1", [ann])).rejects.toThrow();
    await q("UPDATE chat_decorations SET worn = 'cosmos' WHERE user_id = $1", [ann]);
    expect((await q('SELECT org_id FROM chat_decorations WHERE user_id = $1', [ann])).rows[0]?.org_id).toBe(
      a,
    );
    await q('DELETE FROM chat_org_members WHERE user_id = $1', [bob]);
    await q("UPDATE chat_decorations SET worn = 'or' WHERE user_id = $1", [ann]);
    expect(
      (await q('SELECT count(*)::int AS n FROM chat_decorations WHERE user_id = $1', [bob])).rows[0]?.n,
    ).toBe(0);
  });
});

describe('0090_chat_link_previews', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('keeps one preview per address of a message, in its organisation, and goes with the message', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const org = async (name: string) =>
      (await q('INSERT INTO chat_orgs (name) VALUES ($1) RETURNING id', [name])).rows[0]?.id;
    const [a, b] = [await org('A'), await org('B')];
    const conv = (
      await q("INSERT INTO chat_conversations (org_id, kind, name) VALUES ($1, 'team', 'g') RETURNING id", [
        a,
      ])
    ).rows[0]?.id;
    const msg = (
      await q(
        "INSERT INTO chat_messages (org_id, conversation_id, author_name, body) VALUES ($1, $2, 'x', 'b') RETURNING id",
        [a, conv],
      )
    ).rows[0]?.id;
    const add = (url: string, org: unknown = a) =>
      q(
        `INSERT INTO chat_link_previews (message_id, org_id, conversation_id, position, url, site_name, title)
          VALUES ($1, $2, $3, 0, $4, 's', 't')`,
        [msg, org, conv, url],
      );
    await add('https://example.com/');
    await expect(add('https://example.com/')).rejects.toThrow();
    await expect(add('https://example.com/b', b)).rejects.toThrow();
    // The longest address still fits in the unique index.
    await add(`https://example.com/${Array.from({ length: 1980 }, (_, i) => (i * 7919) % 10).join('')}`);
    await applyMigrations(t.db);
    expect((await q('SELECT count(*)::int AS n FROM chat_link_previews')).rows[0]?.n).toBe(2);
    await q('DELETE FROM chat_messages WHERE id = $1', [msg]);
    expect((await q('SELECT count(*)::int AS n FROM chat_link_previews')).rows[0]?.n).toBe(0);
  });
});

describe('0092_chat_externals', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  const FKS = [
    'chat_conversation_members',
    'chat_profile_details',
    'chat_profile_photos',
    'chat_room_members',
  ];
  const pointingAt = async (table: string) =>
    (
      await t.pool.query(
        `SELECT conrelid::regclass::text AS tab FROM pg_constraint
         WHERE contype = 'f' AND confrelid = to_regclass($1) ORDER BY 1`,
        [table],
      )
    ).rows.map((r) => r.tab as string);

  async function fixture() {
    t = await createTestDb();
    const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;
    const user = async (name: string) =>
      (await q('INSERT INTO users (username) VALUES ($1) RETURNING id', [name]))[0]?.id as string;
    const org = async (name: string) =>
      (await q('INSERT INTO chat_orgs (name) VALUES ($1) RETURNING id', [name]))[0]?.id as string;
    const join = (o: string, u: string) =>
      q('INSERT INTO chat_org_members (org_id, user_id) VALUES ($1, $2)', [o, u]);
    const team = async (o: string, name: string) =>
      (
        await q("INSERT INTO chat_conversations (org_id, kind, name) VALUES ($1, 'team', $2) RETURNING id", [
          o,
          name,
        ])
      )[0]?.id as string;
    const enter = (o: string, c: string, u: string) =>
      q('INSERT INTO chat_conversation_members (org_id, conversation_id, user_id) VALUES ($1, $2, $3)', [
        o,
        c,
        u,
      ]);
    const count = async (table: string) => Number((await q(`SELECT count(*)::int AS n FROM ${table}`))[0]?.n);
    return { q, user, org, join, team, enter, count };
  }

  it('takes over the members and the foreign keys of an older database, and runs again', async () => {
    const f = await fixture();
    // As before 0092: no table, no trigger, the keys on chat_org_members.
    await f.q('DROP TRIGGER plimail_chat_member_joined ON chat_org_members');
    await f.q('DROP TRIGGER plimail_chat_member_left ON chat_org_members');
    await f.q('DROP TABLE chat_org_people CASCADE');
    for (const tab of ['chat_conversation_members', 'chat_room_members'])
      await f.q(`ALTER TABLE ${tab} ADD CONSTRAINT ${tab}_org_id_user_id_fkey
        FOREIGN KEY (org_id, user_id) REFERENCES chat_org_members(org_id, user_id) ON DELETE CASCADE`);
    for (const tab of ['chat_profile_photos', 'chat_profile_details'])
      await f.q(`ALTER TABLE ${tab} ADD CONSTRAINT ${tab}_user_id_fkey
        FOREIGN KEY (user_id) REFERENCES chat_org_members(user_id) ON DELETE CASCADE`);
    expect(await pointingAt('chat_org_members')).toEqual(FKS);
    const [org, ann] = [await f.org('A'), await f.user('ann')];
    await f.join(org, ann);
    await f.enter(org, await f.team(org, 'support'), ann);

    await applyMigrations(t.db);
    await applyMigrations(t.db);
    expect(await f.q('SELECT org_id, user_id, external FROM chat_org_people')).toEqual([
      { org_id: org, user_id: ann, external: false },
    ]);
    expect(await pointingAt('chat_org_members')).toEqual([]);
    // 0100: the decoration of a person goes with their membership.
    expect(await pointingAt('chat_org_people')).toEqual(
      [...FKS, 'chat_decorations'].sort((a, b) => a.localeCompare(b)),
    );
    expect(await f.count('chat_conversation_members')).toBe(1);
  });

  it('follows the members whatever writes them: joining, leaving, one org per user', async () => {
    const f = await fixture();
    const [a, b, ann] = [await f.org('A'), await f.org('B'), await f.user('ann')];
    await f.join(a, ann);
    expect(await f.count('chat_org_people')).toBe(1);
    await f.enter(a, await f.team(a, 'support'), ann);
    await expect(f.enter(b, await f.team(b, 'support'), ann)).rejects.toThrow();
    await f.q('DELETE FROM chat_org_members WHERE user_id = $1', [ann]);
    expect(await f.count('chat_org_people')).toBe(0);
    expect(await f.count('chat_conversation_members')).toBe(0);
    await f.join(b, ann);
    await f.q('DELETE FROM users WHERE id = $1', [ann]);
    expect(await f.count('chat_org_people')).toBe(0);
    expect(await f.count('chat_org_members')).toBe(0);
  });

  it('keeps an external person out of the members, in conversations, and one org at a time', async () => {
    const f = await fixture();
    const [a, b, ann, eve] = [await f.org('A'), await f.org('B'), await f.user('ann'), await f.user('eve')];
    await f.join(a, ann);
    await f.q('INSERT INTO chat_org_people (org_id, user_id, external) VALUES ($1, $2, TRUE)', [a, eve]);
    // What an older image reads: in no organisation.
    expect(await f.q('SELECT 1 FROM chat_org_members WHERE user_id = $1', [eve])).toEqual([]);
    await f.enter(a, await f.team(a, 'support'), eve);
    // Another org cannot take them (unique violation, the 409 of chatAdmin.setMember), an older image included.
    await expect(f.join(b, eve)).rejects.toMatchObject({ code: '23505' });
    // Made a member by any image: a member like the others, still in their conversations.
    await f.join(a, eve);
    expect(await f.q('SELECT external FROM chat_org_people WHERE user_id = $1', [eve])).toEqual([
      { external: false },
    ]);
    expect(await f.count('chat_conversation_members')).toBe(1);
    // Made external: the member's row goes, the person and their conversations stay.
    await f.q('UPDATE chat_org_people SET external = TRUE WHERE user_id = $1', [eve]);
    await f.q('DELETE FROM chat_org_members WHERE user_id = $1', [eve]);
    expect(await f.count('chat_org_people')).toBe(2);
    expect(await f.count('chat_conversation_members')).toBe(1);
    await f.q('DELETE FROM chat_orgs WHERE id = $1', [a]);
    expect(await f.count('chat_org_people')).toBe(0);
    expect(await f.count('chat_conversation_members')).toBe(0);
  });
});

describe('0093_admin_user_accounts', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('ends the exemption of a person when their two-factor turns on, and only then', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const [ann, bob] = (
      await q("INSERT INTO users (username) VALUES ('ann'), ('bob') RETURNING id")
    ).rows.map((r) => r.id);
    await applyMigrations(t.db);
    await q('INSERT INTO user_mfa_exemptions (user_id) VALUES ($1), ($2)', [ann, bob]);
    const exempt = async () =>
      (await q('SELECT user_id FROM user_mfa_exemptions')).rows.map((r) => r.user_id);
    await q("UPDATE users SET display_name = 'Ann' WHERE id = $1", [ann]);
    await q('UPDATE users SET totp_enabled = FALSE WHERE id = $1', [ann]);
    expect((await exempt()).sort()).toEqual([ann, bob].sort());
    await q("UPDATE users SET totp_enabled = TRUE, totp_secret = 'x' WHERE id = $1", [ann]);
    expect(await exempt()).toEqual([bob]);
    // Off again: the exemption does not come back.
    await q('UPDATE users SET totp_enabled = FALSE WHERE id = $1', [ann]);
    expect(await exempt()).toEqual([bob]);
    await q('DELETE FROM users WHERE id = $1', [bob]);
    expect(await exempt()).toEqual([]);
  });

  it('keeps a detail with its event, bounded, and drops it with the event', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const id = (
      await q("INSERT INTO auth_events (event_type, success) VALUES ('admin_mail_add', TRUE) RETURNING id")
    ).rows[0]?.id;
    await expect(q('INSERT INTO auth_event_details VALUES ($1, $2)', [id, ''])).rejects.toThrow();
    await expect(
      q('INSERT INTO auth_event_details VALUES ($1, $2)', [id, 'x'.repeat(501)]),
    ).rejects.toThrow();
    await q('INSERT INTO auth_event_details VALUES ($1, $2)', [id, 'ann@example.test']);
    await q('DELETE FROM auth_events WHERE id = $1', [id]);
    expect((await q('SELECT count(*)::int AS n FROM auth_event_details')).rows[0]?.n).toBe(0);
  });
});

describe('0095_chat_mute', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('keeps a member’s choices on their membership, and the hidden rooms on the room and the user', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const id = async (text: string, values: unknown[] = []) => (await q(text, values)).rows[0]?.id as string;
    const count = async (table: string) => (await q(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]?.n;
    const org = await id("INSERT INTO chat_orgs (name) VALUES ('A') RETURNING id");
    const [ann, bob] = [
      await id("INSERT INTO users (username) VALUES ('ann') RETURNING id"),
      await id("INSERT INTO users (username) VALUES ('bob') RETURNING id"),
    ];
    const joinOrg = (user: string) =>
      q('INSERT INTO chat_org_members (org_id, user_id) VALUES ($1, $2)', [org, user]);
    await joinOrg(ann);
    await joinOrg(bob);
    const team = await id(
      "INSERT INTO chat_conversations (org_id, kind, name) VALUES ($1, 'team', 'support') RETURNING id",
      [org],
    );
    const join = (user: string) =>
      q('INSERT INTO chat_conversation_members (org_id, conversation_id, user_id) VALUES ($1, $2, $3)', [
        org,
        team,
        user,
      ]);
    const set = (user: string, value: string) =>
      q(
        'INSERT INTO chat_conversation_settings (conversation_id, user_id, notifications) VALUES ($1, $2, $3)',
        [team, user, value],
      );
    await join(ann);
    // Only a member has choices, and only the four values exist.
    await expect(set(bob, 'none')).rejects.toThrow();
    await expect(set(ann, 'never')).rejects.toThrow();
    await set(ann, 'phone');
    await join(bob);
    await set(bob, 'none');
    await applyMigrations(t.db);
    expect(
      (await q('SELECT notifications, hidden FROM chat_conversation_settings WHERE user_id = $1', [ann]))
        .rows,
    ).toEqual([{ notifications: 'phone', hidden: false }]);
    // Leaving the conversation clears the choice of the one who leaves, and it is not back with them.
    await q('DELETE FROM chat_conversation_members WHERE user_id = $1', [ann]);
    await join(ann);
    expect((await q('SELECT user_id FROM chat_conversation_settings')).rows).toEqual([{ user_id: bob }]);

    const room = await id("INSERT INTO chat_rooms (org_id, name) VALUES ($1, 'Lobby') RETURNING id", [org]);
    for (const user of [ann, bob])
      await q('INSERT INTO chat_room_hidden (room_id, user_id) VALUES ($1, $2)', [room, user]);
    await q('DELETE FROM chat_org_members WHERE user_id = $1', [bob]);
    expect(await count('chat_conversation_settings')).toBe(0);
    await q('DELETE FROM users WHERE id = $1', [bob]);
    expect((await q('SELECT user_id FROM chat_room_hidden')).rows).toEqual([{ user_id: ann }]);
    await q('DELETE FROM chat_rooms WHERE id = $1', [room]);
    expect(await count('chat_room_hidden')).toBe(0);
  });
});

describe('0097_chat_admins_everywhere', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('puts the admins in every team and closed room of their org, all read, and nobody anywhere else', async () => {
    t = await createTestDb();
    const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;
    const id = async (text: string, values: unknown[]) => (await q(`${text} RETURNING id`, values))[0]?.id;
    const org = (name: string) => id('INSERT INTO chat_orgs (name) VALUES ($1)', [name]);
    const user = (name: string) => id('INSERT INTO users (username) VALUES ($1)', [name]);
    const [a, b] = [await org('A'), await org('B')];
    const [boss, ann, eve, other] = [
      await user('boss'),
      await user('ann'),
      await user('eve'),
      await user('o'),
    ];
    for (const [o, u, role] of [
      [a, boss, 'admin'],
      [a, ann, 'member'],
      [b, other, 'admin'],
    ])
      await q('INSERT INTO chat_org_members (org_id, user_id, role) VALUES ($1, $2, $3)', [o, u, role]);
    await q('INSERT INTO chat_org_people (org_id, user_id, external) VALUES ($1, $2, TRUE)', [a, eve]);
    const conv = (kind: string, name: string | null, key: string | null) =>
      id('INSERT INTO chat_conversations (org_id, kind, name, direct_key) VALUES ($1, $2, $3, $4)', [
        a,
        kind,
        name,
        key,
      ]);
    const [empty, pair, direct] = [
      await conv('team', 'empty', null),
      await conv('team', 'pair', null),
      await conv('direct', null, 'x:y'),
    ];
    const enter = (c: string, u: string) =>
      q('INSERT INTO chat_conversation_members (org_id, conversation_id, user_id) VALUES ($1, $2, $3)', [
        a,
        c,
        u,
      ]);
    for (const c of [pair, direct]) for (const u of [ann, eve]) await enter(c, u);
    for (const c of [pair, direct])
      await q(
        "INSERT INTO chat_messages (org_id, conversation_id, author_name, body) VALUES ($1, $2, 'x', 'b')",
        [a, c],
      );
    const room = (name: string, access: string) =>
      id('INSERT INTO chat_rooms (org_id, name, access) VALUES ($1, $2, $3)', [a, name, access]);
    const [open, closed, hidden] = [
      await room('open', 'org'),
      await room('closed', 'members'),
      await room('hidden', 'hidden'),
    ];
    const members = async (table: string, column: string, of: string) =>
      (await q(`SELECT user_id FROM ${table} WHERE ${column} = $1`, [of])).map((r) => r.user_id).sort();
    const inConv = (c: string) => members('chat_conversation_members', 'conversation_id', c);
    const inRoom = (r: string) => members('chat_room_members', 'room_id', r);

    for (let run = 0; run < 2; run++) {
      await applyMigrations(t.db);
      expect(await inConv(empty)).toEqual([boss]);
      expect(await inConv(pair)).toEqual([ann, boss, eve].sort());
      expect(await inConv(direct)).toEqual([ann, eve].sort());
      expect([await inRoom(open), await inRoom(closed), await inRoom(hidden)]).toEqual([[], [boss], [boss]]);
    }
    // Everything read for the admin put in; the others' marks are as they were.
    const [seen] = await q(
      `SELECT last_read_seq = (SELECT max(seq) FROM chat_messages WHERE conversation_id = $1) AS all_read
       FROM chat_conversation_members WHERE conversation_id = $1 AND user_id = $2`,
      [pair, boss],
    );
    expect(seen?.all_read).toBe(true);
    expect(
      (
        await q('SELECT last_read_seq::int AS n FROM chat_conversation_members WHERE user_id = $1', [ann])
      ).map((r) => r.n),
    ).toEqual([0, 0]);
  });
});

describe('0112_chat_unopened', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('marks nobody who was a member before, nor whom an older image adds, and a restart keeps the marks', async () => {
    t = await createTestDb();
    const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;
    const id = async (text: string, values: unknown[] = []) =>
      (await q(`${text} RETURNING id`, values))[0]?.id as string;
    const org = await id("INSERT INTO chat_orgs (name) VALUES ('A')");
    const team = await id(
      "INSERT INTO chat_conversations (org_id, kind, name) VALUES ($1, 'team', 'support')",
      [org],
    );
    // As every image before 0112 writes a member.
    const join = async (name: string) => {
      const user = await id('INSERT INTO users (username) VALUES ($1)', [name]);
      await q('INSERT INTO chat_org_members (org_id, user_id) VALUES ($1, $2)', [org, user]);
      await q(
        'INSERT INTO chat_conversation_members (org_id, conversation_id, user_id) VALUES ($1, $2, $3)',
        [org, team, user],
      );
      return user;
    };
    const marks = async () =>
      Object.fromEntries(
        (
          await q(
            'SELECT u.username, m.unopened FROM chat_conversation_members m JOIN users u ON u.id = m.user_id',
          )
        ).map((r) => [r.username, r.unopened]),
      );
    // The database of the version before, with its members.
    await q('ALTER TABLE chat_conversation_members DROP COLUMN unopened');
    await join('ann');
    const bob = await join('bob');
    await applyMigrations(t.db);
    expect(await marks()).toEqual({ ann: false, bob: false });
    await join('cat');
    expect(await marks()).toEqual({ ann: false, bob: false, cat: false });
    await q('UPDATE chat_conversation_members SET unopened = true WHERE user_id = $1', [bob]);
    await applyMigrations(t.db);
    expect(await marks()).toEqual({ ann: false, bob: true, cat: false });
  });
});

describe('0099_chat_replies', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('keeps which message a reply answers, runs again without error, and goes with either of them', async () => {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const id = async (text: string, values: unknown[] = []) => (await q(text, values)).rows[0]?.id as string;
    const org = await id("INSERT INTO chat_orgs (name) VALUES ('A') RETURNING id");
    const team = await id(
      "INSERT INTO chat_conversations (org_id, kind, name) VALUES ($1, 'team', 'support') RETURNING id",
      [org],
    );
    const say = (text: string) =>
      id(
        "INSERT INTO chat_messages (org_id, conversation_id, author_name, body) VALUES ($1, $2, 'Ann', $3) RETURNING id",
        [org, team, text],
      );
    const [first, second, third] = [await say('one'), await say('two'), await say('three')];
    const reply = (message: string, to: string | null) =>
      q(
        'INSERT INTO chat_message_replies (message_id, org_id, conversation_id, reply_to) VALUES ($1, $2, $3, $4)',
        [message, org, team, to],
      );
    await expect(reply(second, null)).rejects.toThrow();
    await expect(reply(second, second)).rejects.toThrow();
    await reply(second, first);
    await reply(third, second);
    await expect(reply(third, first)).rejects.toThrow();
    await applyMigrations(t.db);
    const left = async () =>
      (await q('SELECT message_id FROM chat_message_replies ORDER BY message_id')).rows.map(
        (r) => r.message_id,
      );
    expect(await left()).toEqual([second, third].sort());
    await q('DELETE FROM chat_messages WHERE id = $1', [first]);
    expect(await left()).toEqual([third]);
    await q('DELETE FROM chat_messages WHERE id = $1', [third]);
    expect(await left()).toEqual([]);
  });
});

describe('0101_notification_places', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  it('changes nobody: accounts notify everywhere or stay muted, no conversation is an exception', async () => {
    t = await createTestDb();
    const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;
    const id = async (text: string, values: unknown[] = []) => (await q(text, values))[0]?.id as string;
    // As before the migration.
    await q('DROP TABLE account_notification_places');
    await q('ALTER TABLE chat_conversation_settings DROP COLUMN everywhere');
    const ann = await id("INSERT INTO users (username) VALUES ('ann') RETURNING id");
    const account = (name: string, muted: boolean) =>
      id(
        `INSERT INTO email_accounts (user_id, name, email_address, notifications_muted)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [ann, name, `${name}@example.org`, muted],
      );
    const loud = await account('loud', false);
    await account('muted', true);
    const org = await id("INSERT INTO chat_orgs (name) VALUES ('Example') RETURNING id");
    await q('INSERT INTO chat_org_members (org_id, user_id) VALUES ($1, $2)', [org, ann]);
    const team = await id(
      "INSERT INTO chat_conversations (org_id, kind, name) VALUES ($1, 'team', 'support') RETURNING id",
      [org],
    );
    await q('INSERT INTO chat_conversation_members (org_id, conversation_id, user_id) VALUES ($1, $2, $3)', [
      org,
      team,
      ann,
    ]);
    await q(
      "INSERT INTO chat_conversation_settings (conversation_id, user_id, notifications) VALUES ($1, $2, 'phone')",
      [team, ann],
    );

    await applyMigrations(t.db);
    const places = () => q('SELECT account_id, places FROM account_notification_places');
    expect(await places()).toEqual([]);
    expect(await q('SELECT name, notifications_muted AS muted FROM email_accounts ORDER BY name')).toEqual([
      { name: 'loud', muted: false },
      { name: 'muted', muted: true },
    ]);
    expect(await q('SELECT notifications, everywhere FROM chat_conversation_settings')).toEqual([
      { notifications: 'phone', everywhere: false },
    ]);

    // A choice made since is kept by the next start and tells the offline clients; the mute is not a place.
    const changes = async () =>
      (await q("SELECT seq FROM sync_changes WHERE kind = 'account' AND entity_id = $1", [loud]))[0]?.seq;
    const before = await changes();
    await q("INSERT INTO account_notification_places (account_id, places) VALUES ($1, 'computer')", [loud]);
    expect(await changes()).not.toBe(before);
    await applyMigrations(t.db);
    expect(await places()).toEqual([{ account_id: loud, places: 'computer' }]);
    await expect(q("UPDATE account_notification_places SET places = 'none'")).rejects.toThrow();
    await q('DELETE FROM email_accounts WHERE id = $1', [loud]);
    expect(await places()).toEqual([]);
  });
});
