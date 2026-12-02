// ENCRYPTION_KEY rotation (docs/CONFIG.md): the app runs with ENCRYPTION_KEY=<new> and
// ENCRYPTION_KEY_PREVIOUS=<old> while `rotate-encryption-key` rewrites the columns. Meanwhile everything
// the old key sealed must still open, and everything written is sealed with the new key, in enc:v1 (the
// format the old backend reads, so going back to it stays possible).
import { readFileSync } from 'node:fs';
import { createLogger, decrypt, encrypt, encryptionKeyring } from '@plimail/core';
import { aad, open, seal } from '@plimail/smtp';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SettingsMailer } from './auth/mailer.ts';
import { hashPassword } from './auth/password.ts';
import { decryptTotpSecret, encryptTotpSecret } from './auth/totp.ts';
import { PgSessionStore } from './pgSessionStore.ts';
import { loopToken } from './send/ruleForwarder.ts';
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
      isPublicHost: async () => true,
      createTransport: (options) => {
        passes.push((options as { auth?: { pass?: string } }).auth?.pass);
        return { sendMail: async () => {}, close: () => {} } as never;
      },
    });
    await mailer.send({ to: 'a@example.com', subject: 's', text: 't' });
    expect(passes).toEqual(['pw']);
  });
});
