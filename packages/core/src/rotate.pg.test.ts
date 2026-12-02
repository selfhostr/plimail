// The rotation against PostgreSQL, on copies of the production tables (CREATE TABLE ... LIKE public.*) in a
// schema of its own, dropped afterwards. Skipped unless PLIMAIL_TEST_DATABASE_URL is set.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decrypt, encrypt, encryptV2, type Keyring, keyId } from './crypto.ts';
import { ENCRYPTED_COLUMNS, rotateEncryptionKey } from './rotate.ts';

const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const OLD = randomUUID().replaceAll('-', '').repeat(2);
const NEW = randomUUID().replaceAll('-', '').repeat(2);
const STRANGER = randomUUID().replaceAll('-', '').repeat(2);
const RING: Keyring = { current: NEW, previous: [OLD] };
const schema = `rotate_${randomUUID().slice(0, 8)}`;

describe.skipIf(!url)('rotateEncryptionKey (postgres)', () => {
  const admin = new pg.Pool({ connectionString: url, max: 1 });
  const pool = new pg.Pool({ connectionString: url, max: 3, options: `-c search_path=${schema}` });
  const q = (text: string, values: unknown[] = []) => pool.query(text, values);
  const accounts = [randomUUID(), randomUUID(), randomUUID()].sort();
  const [a1, a2, a3] = accounts as [string, string, string];

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    for (const table of new Set(ENCRYPTED_COLUMNS.map((c) => c.table))) {
      if (table === 'oidc_providers') continue; // left out on purpose: a missing table is skipped
      // tables of apps/api migrations, absent from this package's schema dump: skipped as missing too
      const { rows } = await admin.query('SELECT to_regclass($1) IS NOT NULL AS ok', [`public.${table}`]);
      if (!rows[0].ok) continue;
      await q(`CREATE TABLE ${table} (LIKE public.${table} INCLUDING DEFAULTS)`);
    }
    // Only the key and the encrypted columns are filled in.
    await q(`DO $$ DECLARE r record; BEGIN
      FOR r IN SELECT table_name, column_name FROM information_schema.columns
               WHERE table_schema = current_schema() AND is_nullable = 'NO' LOOP
        EXECUTE format('ALTER TABLE %I ALTER COLUMN %I DROP NOT NULL', r.table_name, r.column_name);
      END LOOP; END $$`);
    await q(
      `INSERT INTO email_accounts (id, auth_pass, smtp_auth_pass, oauth_access_token, oauth_refresh_token)
       VALUES ($1, $2, $3, NULL, 'legacy plaintext'), ($4, $5, NULL, $6, NULL), ($7, $8, NULL, NULL, NULL)`,
      [
        a1,
        encrypt('pw1', OLD),
        encrypt('smtp1', OLD),
        a2,
        encrypt('pw2', NEW),
        encrypt('tok2', OLD),
        a3,
        encrypt('lost', STRANGER),
      ],
    );
    await q('INSERT INTO users (id, totp_secret) VALUES ($1, $2)', [
      randomUUID(),
      encryptV2('JBSWY3DP', OLD),
    ]);
    await q('INSERT INTO caldav_accounts (id, password) VALUES ($1, $2)', [
      randomUUID(),
      encrypt('dav', OLD),
    ]);
    await q('INSERT INTO ai_codex_credentials (singleton, encrypted_payload) VALUES (true, $1)', [
      encrypt('{"refresh":"r"}', OLD),
    ]);
    await q('INSERT INTO integration_config (id, provider, config) VALUES ($1, $2, $3)', [
      randomUUID(),
      'google',
      JSON.stringify({
        clientId: 'cid',
        clientSecret: encrypt('shh', OLD),
        nested: [{ token: encrypt('t', OLD) }],
      }),
    ]);
    await q('INSERT INTO system_settings (key, value) VALUES ($1, $2), ($3, $4), ($5, $6)', [
      'system_email_config',
      JSON.stringify({ host: 'smtp.example', pass: encrypt('sys', OLD) }),
      'raw_secret',
      encrypt('raw', OLD),
      'theme',
      '"dark"',
    ]);
  });

  afterAll(async () => {
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await Promise.all([pool.end(), admin.end()]);
  });

  const value = async (sql: string) => Object.values((await q(sql)).rows[0] ?? {})[0] as string;

  it('dry run counts what it would rewrite and writes nothing', async () => {
    const before = await value(`SELECT auth_pass FROM email_accounts WHERE id = '${a1}'`);
    const reports = await rotateEncryptionKey({ pool, key: RING, dryRun: true, batchSize: 2 });
    const byName = Object.fromEntries(reports.map((r) => [`${r.table}.${r.column}`, r]));
    expect(byName['email_accounts.auth_pass']).toMatchObject({ rows: 3, rewritten: 1 });
    expect(byName['email_accounts.auth_pass']?.unreadable).toEqual([
      { id: a3, path: 'auth_pass', reason: expect.any(String) },
    ]);
    expect(byName['oidc_providers.client_secret']?.missing).toBe(true);
    expect(await value(`SELECT auth_pass FROM email_accounts WHERE id = '${a1}'`)).toBe(before);
  });

  it('rewrites every known column under the current key, in batches, and a second run rewrites nothing', async () => {
    const reports = await rotateEncryptionKey({ pool, key: RING, batchSize: 1 });
    const total = (rs: typeof reports) => rs.reduce((n, r) => n + r.rewritten, 0);
    // a1: auth_pass, smtp_auth_pass; a2: oauth_access_token; totp (v2 to v1), caldav, codex, integration, 2 settings
    expect(total(reports)).toBe(9);
    expect(reports.flatMap((r) => r.unreadable).map((u) => u.id)).toEqual([a3]);

    const onlyNew = { current: NEW };
    const read = async (sql: string) => decrypt(await value(sql), onlyNew);
    expect(await read(`SELECT auth_pass FROM email_accounts WHERE id = '${a1}'`)).toBe('pw1');
    expect(await read(`SELECT smtp_auth_pass FROM email_accounts WHERE id = '${a1}'`)).toBe('smtp1');
    expect(await value(`SELECT oauth_refresh_token FROM email_accounts WHERE id = '${a1}'`)).toBe(
      'legacy plaintext',
    );
    expect(await read(`SELECT auth_pass FROM email_accounts WHERE id = '${a2}'`)).toBe('pw2');
    expect(await read(`SELECT oauth_access_token FROM email_accounts WHERE id = '${a2}'`)).toBe('tok2');
    expect(await read('SELECT totp_secret FROM users')).toBe('JBSWY3DP');
    expect(await read('SELECT password FROM caldav_accounts')).toBe('dav');
    expect(await read('SELECT encrypted_payload FROM ai_codex_credentials')).toBe('{"refresh":"r"}');
    const config = JSON.parse(await value('SELECT config::text FROM integration_config'));
    expect(config.clientId).toBe('cid');
    expect(decrypt(config.clientSecret, onlyNew)).toBe('shh');
    expect(decrypt(config.nested[0].token, onlyNew)).toBe('t');
    const sys = JSON.parse(
      await value(`SELECT value FROM system_settings WHERE key = 'system_email_config'`),
    );
    expect(sys.host).toBe('smtp.example');
    expect(decrypt(sys.pass, onlyNew)).toBe('sys');
    expect(await read(`SELECT value FROM system_settings WHERE key = 'raw_secret'`)).toBe('raw');
    expect(await value(`SELECT value FROM system_settings WHERE key = 'theme'`)).toBe('"dark"');
    // The value no key opens is untouched.
    expect(decrypt(await value(`SELECT auth_pass FROM email_accounts WHERE id = '${a3}'`), STRANGER)).toBe(
      'lost',
    );

    const again = await rotateEncryptionKey({ pool, key: RING, batchSize: 1 });
    expect(total(again)).toBe(0);
  });

  it('moves to enc:v2 bound to each row and back to v1', async () => {
    await rotateEncryptionKey({ pool, key: RING, format: 'v2' });
    const stored = await value(`SELECT auth_pass FROM email_accounts WHERE id = '${a1}'`);
    expect(stored.startsWith(`enc:v2:${keyId(NEW)}:`)).toBe(true);
    const row = { table: 'email_accounts', column: 'auth_pass', id: a1 };
    expect(decrypt(stored, NEW, undefined, row)).toBe('pw1');
    expect(decrypt(stored, NEW, { error: () => {} }, { ...row, id: a2 })).toBeNull();
    const secret = JSON.parse(await value('SELECT config::text FROM integration_config')).clientSecret;
    const id = await value('SELECT id::text FROM integration_config');
    expect(
      decrypt(secret, NEW, undefined, { table: 'integration_config', column: 'config.clientSecret', id }),
    ).toBe('shh');
    expect(
      (await rotateEncryptionKey({ pool, key: RING, format: 'v2' })).reduce((n, r) => n + r.rewritten, 0),
    ).toBe(0);

    await rotateEncryptionKey({ pool, key: RING, format: 'v1' });
    expect(decrypt(await value(`SELECT auth_pass FROM email_accounts WHERE id = '${a1}'`), NEW)).toBe('pw1');
  });

  it('leaves a row alone when it changed between the read and the write', async () => {
    await q(`UPDATE email_accounts SET auth_pass = $1 WHERE id = $2`, [encrypt('pw1', OLD), a1]);
    const concurrent = encrypt('changed meanwhile', NEW) as string;
    const reports = await rotateEncryptionKey({
      pool,
      key: RING,
      columns: ENCRYPTED_COLUMNS.filter((c) => c.column === 'auth_pass'),
      // Runs after the batch is read and before it is written: a user saving a new password meanwhile.
      onRead: async () => {
        await q('UPDATE email_accounts SET auth_pass = $1 WHERE id = $2', [concurrent, a1]);
      },
    });
    expect(reports[0]).toMatchObject({ rewritten: 0, conflicts: 1 });
    expect(await value(`SELECT auth_pass FROM email_accounts WHERE id = '${a1}'`)).toBe(concurrent);
  });
});
