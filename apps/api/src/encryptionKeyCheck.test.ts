// ops-security K1: the boot check that ENCRYPTION_KEY opens the stored data, on the real schema (PGlite, or the
// lab Postgres with PLIMAIL_TEST_DATABASE_URL).
import { encrypt } from '@plimail/core';
import { afterEach, describe, expect, it } from 'vitest';
import { readOnly } from './baseline.ts';
import {
  ENCRYPTED_COLUMNS,
  encryptionKeyCheckDisabled,
  keyVerdict,
  runEncryptionKeyCheck,
  sampleEncryptedValues,
} from './encryptionKeyCheck.ts';
import { createTestDb, type TestDb } from './testing/db.ts';

const KEY = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const U = '00000000-0000-0000-0000-000000000001';
const ACC = '00000000-0000-0000-0000-0000000000aa';
const SECRET = 'JBSWY3DPEHPK3PXP-do-not-log';

function capture() {
  const lines = { stdout: [] as string[], stderr: [] as string[] };
  return {
    lines,
    out: { stdout: (l: string) => lines.stdout.push(l), stderr: (l: string) => lines.stderr.push(l) },
  };
}

async function seed(t: TestDb, key: string): Promise<void> {
  await t.pool.query('INSERT INTO users (id, username, totp_secret) VALUES ($1, $2, $3)', [
    U,
    'u1',
    encrypt(SECRET, key),
  ]);
  await t.pool.query(
    "INSERT INTO email_accounts (id, user_id, name, email_address, auth_pass) VALUES ($1, $2, 'A', 'a@x.org', $3)",
    [ACC, U, encrypt('imap-password', key)],
  );
  await t.pool.query("INSERT INTO instance_keys (name, value) VALUES ('totp_recovery_codes', $1)", [
    encrypt('recovery-key', key),
  ]);
}

describe('the encrypted columns', () => {
  it('start with instance_keys and cover the account and two-factor secrets', () => {
    expect(ENCRYPTED_COLUMNS[0]).toEqual({ table: 'instance_keys', column: 'value' });
    const names = ENCRYPTED_COLUMNS.map((c) => `${c.table}.${c.column}`);
    expect(names).toEqual(
      expect.arrayContaining([
        'users.totp_secret',
        'email_accounts.auth_pass',
        'email_accounts.oauth_refresh_token',
        'calendar_public_links.token_enc',
      ]),
    );
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('keyVerdict', () => {
  it('passes an empty instance and a key that opens every sample', () => {
    expect(keyVerdict({ opened: [], failed: [] })).toMatchObject({ ok: true });
    expect(keyVerdict({ opened: ['users.totp_secret'], failed: [] })).toEqual({
      ok: true,
      note: 'encryption key ok: 1 encrypted value(s) decrypt',
    });
  });

  it('refuses when no sample opens, naming the columns and the override', () => {
    const v = keyVerdict({ opened: [], failed: ['instance_keys.value', 'users.totp_secret'] });
    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(v.error).toContain('ENCRYPTION_KEY does not open the stored data');
    expect(v.error).toContain('instance_keys.value, users.totp_secret');
    expect(v.error).toContain('ENCRYPTION_KEY_CHECK_DISABLED=1');
  });

  it('only warns when some samples open and others do not', () => {
    const v = keyVerdict({ opened: ['instance_keys.value'], failed: ['users.totp_secret'] });
    expect(v).toMatchObject({ ok: true });
    expect(v.ok && v.warning).toContain('users.totp_secret');
  });
});

describe('encryptionKeyCheckDisabled', () => {
  it('is on only for 1 or true', () => {
    expect(encryptionKeyCheckDisabled({})).toBe(false);
    expect(encryptionKeyCheckDisabled({ ENCRYPTION_KEY_CHECK_DISABLED: 'yes' })).toBe(false);
    expect(encryptionKeyCheckDisabled({ ENCRYPTION_KEY_CHECK_DISABLED: '1' })).toBe(true);
    expect(encryptionKeyCheckDisabled({ ENCRYPTION_KEY_CHECK_DISABLED: 'true' })).toBe(true);
  });
});

describe('sampling the database', () => {
  let t: TestDb | undefined;
  afterEach(async () => {
    await t?.close();
    t = undefined;
  });

  it('finds nothing to check on a fresh schema, and ignores legacy plaintext', async () => {
    t = await createTestDb();
    expect(await sampleEncryptedValues(t.db, KEY)).toEqual({ opened: [], failed: [] });
    await t.pool.query("INSERT INTO users (id, username, totp_secret) VALUES ($1, 'u1', 'PLAINSECRET')", [U]);
    expect(await sampleEncryptedValues(t.db, KEY)).toEqual({ opened: [], failed: [] });
  });

  it('opens the samples with the right key and fails them all with another', async () => {
    t = await createTestDb();
    await seed(t, KEY);
    const right = await sampleEncryptedValues(t.db, KEY);
    expect(right).toEqual({
      opened: ['instance_keys.value', 'users.totp_secret', 'email_accounts.auth_pass'],
      failed: [],
    });
    const wrong = await sampleEncryptedValues(t.db, OTHER);
    expect(wrong.opened).toEqual([]);
    expect(wrong.failed).toEqual(right.opened);
  });

  it('skips a column the schema lacks', async () => {
    t = await createTestDb();
    await seed(t, KEY);
    const sample = await sampleEncryptedValues(t.db, KEY, [
      { table: 'no_such_table', column: 'value' },
      { table: 'users', column: 'no_such_column' },
      { table: 'users', column: 'totp_secret' },
    ]);
    expect(sample).toEqual({ opened: ['users.totp_secret'], failed: [] });
  });

  it('--check-config=schema: passes with the key, refuses another, never prints a value', async () => {
    t = await createTestDb();
    await seed(t, KEY);
    const db = t.db;
    const ok = capture();
    expect(await readOnly(db, (trx) => runEncryptionKeyCheck(trx, {}, KEY, ok.out))).toBe(0);
    expect(ok.lines.stdout).toEqual(['encryption key ok: 3 encrypted value(s) decrypt']);

    const bad = capture();
    expect(await readOnly(db, (trx) => runEncryptionKeyCheck(trx, {}, OTHER, bad.out))).toBe(1);
    expect(bad.lines.stderr.join('\n')).toContain('ENCRYPTION_KEY does not open the stored data');

    const skipped = capture();
    const env = { ENCRYPTION_KEY_CHECK_DISABLED: '1' };
    expect(await readOnly(db, (trx) => runEncryptionKeyCheck(trx, env, OTHER, skipped.out))).toBe(0);
    expect(skipped.lines.stderr).toEqual([
      'warning: encryption key check skipped (ENCRYPTION_KEY_CHECK_DISABLED)',
    ]);

    const all = [ok, bad, skipped].flatMap((c) => [...c.lines.stdout, ...c.lines.stderr]).join('\n');
    for (const secret of [SECRET, 'imap-password', 'recovery-key', 'enc:v1:'])
      expect(all).not.toContain(secret);
  });
});
