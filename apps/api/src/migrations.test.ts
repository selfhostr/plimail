import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations } from './migrations.ts';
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
