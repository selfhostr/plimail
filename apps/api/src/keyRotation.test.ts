// ENCRYPTION_KEY rotation (docs/CONFIG.md): the app runs with ENCRYPTION_KEY=<new> and
// ENCRYPTION_KEY_PREVIOUS=<old> while `rotate-encryption-key` rewrites the columns. Meanwhile everything
// the old key sealed must still open, and everything written is sealed with the new key, in enc:v1 (the
// format the old backend reads, so going back to it stays possible).
import { readdirSync, readFileSync } from 'node:fs';
import { createLogger, decrypt, ENCRYPTED_COLUMNS, encrypt, encryptionKeyring } from '@plimail/core';
import { aad, open, seal } from '@plimail/smtp';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SettingsMailer } from './auth/mailer.ts';
import { hashPassword } from './auth/password.ts';
import { decryptTotpSecret, encryptTotpSecret } from './auth/totp.ts';
import { PgSessionStore } from './pgSessionStore.ts';
import { loopToken } from './send/ruleForwarder.ts';
import { smtpConnector } from './send/sending.ts';
import { createTestDb, type TestDb } from './testing/db.ts';
import { createTestApp, createTestAuthServices, createTestDeps } from './testing.ts';
import { PgUserDirectory } from './users.ts';

const OLD_KEY = 'a1'.repeat(32);
const NEW_KEY = 'b2'.repeat(32);
const ring = encryptionKeyring({ encryptionKey: NEW_KEY, encryptionKeyPrevious: OLD_KEY });
const silent = { error: () => {} };
const log = createLogger({ logLevel: 'silent' });

// A secret, an instant and the code it gives (otplib 12, as in auth/totp.test.ts).
const TOTP = { secret: 'HEIUOGRTDRKEAFYMK5STIUKGNUWUETT7', epochMs: 1796132490000, token: '300129' };

describe('main.ts', () => {
  it('hands the keyring, never the bare current key, to whatever encrypts or decrypts', () => {
    const main = readFileSync(new URL('./main.ts', import.meta.url), 'utf8');
    expect(main).toContain('encryptionKeyring(config)');
    expect(main).not.toMatch(/config\.encryptionKey\b/);
    // the one connector every user-account send goes through (sends, scheduled sends, invitations, rule forwards)
    expect(main).toMatch(/smtpConnector\(sendStore, encryptionKey, process\.env, log, \{ tokens \}\)/);
  });
});

// Every source file that encrypts a value into the database, and the columns it writes. The rotation rewrites
// ENCRYPTED_COLUMNS only: a column left out keeps the old key and turns unreadable once ENCRYPTION_KEY_PREVIOUS
// is removed. A new encrypt() call fails the test below until its columns are named here and listed there.
const ENCRYPTING_FILES: Record<string, string[]> = {
  'apps/api/src/ai/key.ts': ['user_ai_settings.api_key'],
  'apps/api/src/auth/recoveryCodes.ts': ['instance_keys.value'],
  'apps/api/src/auth/totp.ts': ['users.totp_secret'],
  'apps/api/src/oauth/tokens.ts': ['email_accounts.oauth_access_token', 'email_accounts.oauth_refresh_token'],
  'apps/api/src/routes/accounts.ts': ['email_accounts.auth_pass', 'email_accounts.smtp_auth_pass'],
  'apps/api/src/routes/addressBooks.ts': ['carddav_accounts.password'],
  'apps/api/src/routes/adminSettings.ts': ['system_settings.value'],
  'apps/api/src/routes/auth.ts': ['users.totp_secret'],
  'apps/api/src/routes/calendar.ts': ['caldav_accounts.password'],
  'apps/api/src/routes/totp.ts': ['users.totp_secret'],
};
// Not columns to rewrite: the crypto itself, and test helpers.
const NOT_WRITERS =
  /(^packages\/core\/src\/(crypto|rotate)\.ts$|\.test\.ts$|\/testKit\.ts$|\/testing(\/|\.ts$))/;

describe('ENCRYPTED_COLUMNS', () => {
  const root = new URL('../../../', import.meta.url);
  const sources = ['apps/api/src', ...readdirSync(new URL('packages/', root)).map((p) => `packages/${p}/src`)]
    .flatMap((dir) => {
      try {
        return readdirSync(new URL(`${dir}/`, root), { recursive: true }).map((f) => `${dir}/${f}`);
      } catch {
        return [];
      }
    })
    .filter((f) => f.endsWith('.ts') && !NOT_WRITERS.test(f));
  const encrypting = sources.filter((f) =>
    /\b(encrypt|encryptV2|encryptTotpSecret)\(/.test(
      readFileSync(new URL(f, root), 'utf8').replace(/^\s*(\/\/|\*).*$/gm, ''),
    ),
  );

  it('names the columns of every file that encrypts', () => {
    expect(encrypting.sort()).toEqual(Object.keys(ENCRYPTING_FILES).sort());
  });

  it('lists, for the rotation, every column the code encrypts into', () => {
    const listed = new Set(ENCRYPTED_COLUMNS.map((c) => `${c.table}.${c.column}`));
    const left = Object.values(ENCRYPTING_FILES)
      .flat()
      .filter((c) => !listed.has(c));
    expect(left).toEqual([]);
  });
});

describe('values the previous key sealed', () => {
  it('TOTP secrets open with the keyring, not with the new key alone', () => {
    const stored = encrypt(TOTP.secret, OLD_KEY);
    expect(decryptTotpSecret(stored, ring, silent)).toBe(TOTP.secret);
    expect(decryptTotpSecret(stored, NEW_KEY, silent)).toBeNull();
  });

  it('scheduled messages open with the keyring', () => {
    const where = aad.payload({ id: 'm1', user_id: 'u1', version: 1 });
    const sealed = seal({ v: 1, subject: 'later' }, OLD_KEY, where);
    expect(open(sealed, ring, where)).toEqual({ v: 1, subject: 'later' });
    expect(open(sealed, NEW_KEY, where)).toBeNull();
  });

  it('new values are sealed with the current key, in enc:v1', () => {
    const stored = encryptTotpSecret(TOTP.secret, ring);
    expect(stored).toMatch(/^enc:v1:/);
    expect(decrypt(stored, NEW_KEY)).toBe(TOTP.secret);
    expect(decrypt(stored, OLD_KEY, silent)).toBeNull();
  });

  it('the SMTP connector, built as main.ts builds it, sends with a password the previous key sealed', async () => {
    const account = {
      id: 'a1',
      user_id: 'u1',
      email_address: 'ann@example.org',
      auth_user: 'ann',
      auth_pass: encrypt('pw', OLD_KEY),
      smtp_auth_user: null,
      smtp_auth_pass: null,
      smtp_host: 'smtp.example.org',
      smtp_port: 587,
      smtp_tls: 'STARTTLS',
      imap_skip_tls_verify: false,
      oauth_provider: null,
    } as never;
    const store = {
      connectionPolicy: async () => ({
        allowInsecureTls: false,
        allowPrivateHosts: false,
        allowNonstandardPorts: false,
      }),
    };
    const send = async (key: typeof ring | string) => {
      const passes: unknown[] = [];
      const connect = smtpConnector(store, key, {}, log, {
        lookup: async () => ['93.184.216.34'],
        createTransport: (options) => ({
          async sendMail() {
            passes.push((options as { auth?: { pass?: string } }).auth?.pass);
            return { messageId: '<m@x>', accepted: ['b@example.org'], rejected: [] } as never;
          },
          close() {},
        }),
      });
      await (await connect(account))({
        from: 'ann@example.org',
        to: 'b@example.org',
        subject: 's',
        text: 't',
      });
      return passes;
    };
    expect(await send(ring)).toEqual(['pw']);
    await expect(send(NEW_KEY)).rejects.toThrow();
  });

  it('rule-forward loop tokens keep the current key', () => {
    expect(loopToken(ring, 'a@example.org')).toBe(loopToken(NEW_KEY, 'a@example.org'));
  });
});

describe('during a rotation, on a real database', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await sql`TRUNCATE users, system_settings, auth_events, sessions CASCADE`.execute(t.db);
  });

  async function signInWithTotp(key: typeof ring | string) {
    await t.pool.query(
      'INSERT INTO users (username, password_hash, totp_secret, totp_enabled) VALUES ($1, $2, $3, true)',
      ['alice', await hashPassword('password-123', 4), encrypt(TOTP.secret, OLD_KEY)],
    );
    const deps = createTestDeps({ encryptionKey: key }, t.db);
    (deps as { auth: unknown }).auth = createTestAuthServices(() => TOTP.epochMs);
    (deps as { sessions: unknown }).sessions = new PgSessionStore(t.db);
    (deps as { users: unknown }).users = new PgUserDirectory(t.db, log);
    const { app } = createTestApp(deps);
    const headers: Record<string, string> = {
      'X-Requested-With': 'Plimail',
      'Content-Type': 'application/json',
      'X-Forwarded-For': '198.51.100.1',
    };
    const login = await app.request('/api/auth/login', {
      method: 'POST',
      headers,
      body: JSON.stringify({ username: 'alice', password: 'password-123' }),
    });
    expect(await login.json()).toMatchObject({ requiresTOTP: true });
    headers.Cookie = login.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
    return app.request('/api/auth/2fa/challenge', {
      method: 'POST',
      headers,
      body: JSON.stringify({ code: TOTP.token }),
    });
  }

  it('signs in with a TOTP secret the previous key sealed', async () => {
    expect((await signInWithTotp(ring)).status).toBe(200);
  });

  it('refuses that sign-in with the new key alone (what the keyring is for)', async () => {
    expect((await signInWithTotp(NEW_KEY)).status).toBe(401);
  });

  it('sends system email with a password the previous key sealed', async () => {
    await t.db
      .insertInto('system_settings')
      .values({
        key: 'system_email_config',
        value: JSON.stringify({ host: 'smtp.example.org', user: 'sys', pass: encrypt('pw', OLD_KEY) }),
      })
      .execute();
    const passes: unknown[] = [];
    const mailer = new SettingsMailer(t.db, ring, log, {
      resolve: async () => ['93.184.216.34'],
      createTransport: (options) => {
        passes.push((options as { auth?: { pass?: string } }).auth?.pass);
        return { sendMail: async () => {}, close: () => {} } as never;
      },
    });
    await mailer.send({ to: 'a@example.com', subject: 's', text: 't' });
    expect(passes).toEqual(['pw']);
  });
});
