// Second factor and lock screen on a real schema (PGlite, or the server in PLIMAIL_TEST_DATABASE_URL):
// every change to the second factor takes the password and, while TOTP is on, a current code
// (specs/api/auth.md#second-factor-changes); a required second factor never falls back to a weaker one
// when the email code cannot be sent (#authlogin); wrong lock-screen PINs are counted in the database,
// whatever the time between them (#authunlock).
import { createLogger, type Database } from '@plimail/core';
import { sql } from 'kysely';
import { generate } from 'otplib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashPassword } from '../auth/password.ts';
import { decryptTotpSecret, encryptTotpSecret, newTotpSecret } from '../auth/totp.ts';
import { backgroundIdle } from '../background.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  createTestApp,
  createTestAuthServices,
  createTestDeps,
  jsonOf,
  TEST_ENCRYPTION_KEY,
  type TestDeps,
} from '../testing.ts';
import { PgUserDirectory } from '../users.ts';

const XRW = { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' };
const PASSWORD = 'password-123';

let testDb: TestDb;
let db: Database;
let hash: string;
let pinHash: string;
let clock = Date.now();

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  hash = await hashPassword(PASSWORD, 4);
  pinHash = await hashPassword('2468', 4);
});

afterAll(async () => {
  await testDb?.close();
});

beforeEach(async () => {
  clock = Date.now();
  await sql`TRUNCATE users, system_settings, auth_events, sessions, instance_keys CASCADE`.execute(db);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await backgroundIdle();
});

function build() {
  const deps = createTestDeps({ appUrl: 'https://mail.example.com' }, db) as TestDeps;
  (deps as { users: unknown }).users = new PgUserDirectory(db, createLogger({ logLevel: 'silent' }));
  deps.auth = createTestAuthServices(() => clock);
  const { app } = createTestApp(deps);
  return { app, deps };
}

type App = ReturnType<typeof build>['app'];

class Browser {
  readonly cookies = new Map<string, string>();
  readonly app: App;
  constructor(app: App) {
    this.app = app;
  }
  async req(method: string, path: string, body?: unknown) {
    const headers: Record<string, string> = { ...XRW };
    if (this.cookies.size) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await this.app.request(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair = ''] = c.split(';');
      const eq = pair.indexOf('=');
      this.cookies.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
    // biome-ignore lint/suspicious/noExplicitAny: read loosely
    const json: any = await jsonOf(res);
    return { status: res.status, body: json };
  }
  get = (path: string) => this.req('GET', path);
  post = (path: string, body: unknown = {}) => this.req('POST', path, body);
}

async function addUser(
  username: string,
  set: { recovery_email?: string | null; lock_pin_hash?: string } = {},
) {
  const row = await db
    .insertInto('users')
    .values({ username, password_hash: hash, ...set })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

async function signIn(app: App, username: string) {
  const b = new Browser(app);
  const r = await b.post('/api/auth/login', { username, password: PASSWORD });
  expect(r.body.user?.username).toBe(username);
  return b;
}

/** Turns TOTP on behind the routes' back, as a sign-in from before would find it. */
async function turnOnTotp(id: string): Promise<string> {
  const secret = newTotpSecret();
  await db
    .updateTable('users')
    .set({ totp_enabled: true, totp_secret: encryptTotpSecret(secret, TEST_ENCRYPTION_KEY) })
    .where('id', '=', id)
    .execute();
  return secret;
}

/** A code of the next 30 s step: each TOTP code is taken once. */
async function freshCode(secret: string): Promise<string> {
  clock += 30 * 1000;
  return generate({ secret, epoch: Math.floor(clock / 1000) });
}

async function storedSecret(id: string): Promise<string | null> {
  const row = await db.selectFrom('users').select('totp_secret').where('id', '=', id).executeTakeFirst();
  return decryptTotpSecret(row?.totp_secret ?? null, TEST_ENCRYPTION_KEY, { error: () => {} });
}

const recoveryRows = async (id: string) =>
  Number(
    (
      await sql<{
        n: string;
      }>`SELECT count(*) AS n FROM totp_recovery_codes WHERE user_id = ${id}`.execute(db)
    ).rows[0]?.n,
  );

describe('turning TOTP on', () => {
  it('takes the password even right after the sign-in', async () => {
    const { app } = build();
    const id = await addUser('alice');
    const b = await signIn(app, 'alice');
    const { secret } = (await b.get('/api/totp/setup')).body;
    const code = await generate({ secret, epoch: Math.floor(clock / 1000) });
    expect(await b.post('/api/totp/enable', { code })).toEqual({
      status: 403,
      body: {
        error: 'Enter your current password to turn on two-factor authentication.',
        code: 'reauth_required',
      },
    });
    expect((await b.post('/api/totp/enable', { code, password: 'wrong-password' })).body.code).toBe(
      'wrong_password',
    );
    expect(await storedSecret(id)).toBeNull();
    const r = await b.post('/api/totp/enable', { code, password: PASSWORD });
    expect(r.status).toBe(200);
    expect(r.body.recoveryCodes).toHaveLength(10);
    expect(await storedSecret(id)).toBe(secret);
  });
});

describe('replacing the authenticator', () => {
  it('takes a code of the current one, and leaves secret and recovery codes alone without it', async () => {
    const { app } = build();
    const id = await addUser('alice');
    const b = await signIn(app, 'alice');
    const old = await turnOnTotp(id);
    const codes = (
      await b.post('/api/totp/recovery-codes', { password: PASSWORD, currentCode: await freshCode(old) })
    ).body.codes;
    expect(codes).toHaveLength(10);

    const { secret } = (await b.get('/api/totp/setup')).body;
    const newCode = await generate({ secret, epoch: Math.floor(clock / 1000) });
    // The password alone does not replace the authenticator, and the codes stay.
    expect(await b.post('/api/totp/enable', { code: newCode, password: PASSWORD })).toEqual({
      status: 403,
      body: {
        error: 'Enter a code from your authenticator app, or a recovery code, to replace your authenticator.',
        code: 'code_required',
      },
    });
    expect(
      (await b.post('/api/totp/enable', { code: newCode, password: PASSWORD, currentCode: '000000' })).body,
    ).toEqual({ error: 'Invalid code', code: 'wrong_code' });
    expect(await storedSecret(id)).toBe(old);
    expect(await recoveryRows(id)).toBe(10);

    // A recovery code of the current set does it.
    const r = await b.post('/api/totp/enable', { code: newCode, password: PASSWORD, currentCode: codes[0] });
    expect(r.status).toBe(200);
    expect(r.body.recoveryCodes).toHaveLength(10);
    expect(await storedSecret(id)).toBe(secret);
    // The new set replaced the old one.
    expect(r.body.recoveryCodes).not.toContain(codes[1]);
    expect(await recoveryRows(id)).toBe(10);
  });
});

describe('turning TOTP off', () => {
  it('takes the password and a current code or recovery code', async () => {
    const { app } = build();
    const id = await addUser('alice');
    const b = await signIn(app, 'alice');
    const secret = await turnOnTotp(id);
    expect(await b.post('/api/totp/disable', {})).toEqual({
      status: 400,
      body: { error: 'Password required' },
    });
    expect((await b.post('/api/totp/disable', { password: PASSWORD })).body.code).toBe('code_required');
    const code = await freshCode(secret);
    expect((await b.post('/api/totp/disable', { password: 'nope-nope', currentCode: code })).body.code).toBe(
      'wrong_password',
    );
    expect(await storedSecret(id)).toBe(secret);
    expect(await b.post('/api/totp/disable', { password: PASSWORD, currentCode: code })).toEqual({
      status: 200,
      body: { ok: true },
    });
    expect(await storedSecret(id)).toBeNull();
  });

  it('counts every try against the TOTP settings budget', async () => {
    const { app } = build();
    const id = await addUser('alice');
    const b = await signIn(app, 'alice');
    const secret = await turnOnTotp(id);
    for (let i = 0; i < 5; i++) {
      expect((await b.post('/api/totp/disable', { password: PASSWORD, currentCode: '111111' })).status).toBe(
        403,
      );
    }
    const r = await b.post('/api/totp/disable', { password: PASSWORD, currentCode: await freshCode(secret) });
    expect(r.status).toBe(429);
    expect(await storedSecret(id)).toBe(secret);
  });
});

describe('required second factor and the email code', () => {
  async function required() {
    await db.insertInto('system_settings').values({ key: 'mfa_enforcement', value: 'required' }).execute();
  }

  it('refuses the sign-in when the code cannot be sent, and offers no enrollment', async () => {
    const { app, deps } = build();
    await required();
    await addUser('alice', { recovery_email: 'alice@example.com' });
    for (const fail of [true, 'smtp down']) {
      deps.auth.mailer.fail = fail;
      const b = new Browser(app);
      expect(await b.post('/api/auth/login', { username: 'alice', password: PASSWORD })).toEqual({
        status: 503,
        body: {
          error: 'The sign-in code could not be sent. Try again later or contact an administrator.',
          code: 'email_code_unavailable',
        },
      });
      expect((await b.get('/api/auth/2fa/enrollment/setup')).body).toEqual({
        error: 'No pending enrollment',
      });
      expect((await b.post('/api/auth/2fa/enrollment/enable', { code: '123456' })).status).toBe(400);
      expect((await b.get('/api/auth/me')).status).toBe(401);
    }
    const row = await db
      .selectFrom('users')
      .select('totp_enabled')
      .where('username', '=', 'alice')
      .executeTakeFirst();
    expect(row?.totp_enabled).toBeFalsy();
  });

  it('refuses the sign-in while sending is switched off', async () => {
    const { app, deps } = build();
    await required();
    await addUser('alice', { recovery_email: 'alice@example.com' });
    vi.stubEnv('SMTP_DISABLED', '1');
    const r = await new Browser(app).post('/api/auth/login', { username: 'alice', password: PASSWORD });
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('email_code_unavailable');
    expect(deps.auth.mailer.sent).toEqual([]);
  });

  it('limits the codes sent by sign-ins, and still never falls back', async () => {
    const { app, deps } = build();
    await required();
    await addUser('alice', { recovery_email: 'alice@example.com' });
    for (let i = 0; i < 3; i++) {
      const r = await new Browser(app).post('/api/auth/login', { username: 'alice', password: PASSWORD });
      expect(r.body.requiresEmailOTP).toBe(true);
    }
    const r = await new Browser(app).post('/api/auth/login', { username: 'alice', password: PASSWORD });
    expect(r).toEqual({
      status: 429,
      body: {
        error: 'Too many code requests. Please wait before requesting another.',
        code: 'email_code_rate_limited',
      },
    });
    expect(deps.auth.mailer.sent).toHaveLength(3);
  });

  it('still enrolls an account with neither TOTP nor recovery address, but not one that got either since', async () => {
    const { app } = build();
    await required();
    const id = await addUser('bob');
    const b = new Browser(app);
    expect((await b.post('/api/auth/login', { username: 'bob', password: PASSWORD })).body).toEqual({
      requiresMFAEnrollment: true,
    });
    const { secret } = (await b.get('/api/auth/2fa/enrollment/setup')).body;
    // In between, TOTP was turned on from another session.
    const current = await turnOnTotp(id);
    const code = await generate({ secret, epoch: Math.floor(clock / 1000) });
    expect(await b.post('/api/auth/2fa/enrollment/enable', { code })).toEqual({
      status: 400,
      body: { error: 'No pending enrollment' },
    });
    expect(await storedSecret(id)).toBe(current);

    await db
      .updateTable('users')
      .set({ totp_enabled: false, totp_secret: null })
      .where('id', '=', id)
      .execute();
    const again = new Browser(app);
    await again.post('/api/auth/login', { username: 'bob', password: PASSWORD });
    const fresh = (await again.get('/api/auth/2fa/enrollment/setup')).body.secret;
    const ok = await again.post('/api/auth/2fa/enrollment/enable', {
      code: await generate({ secret: fresh, epoch: Math.floor(clock / 1000) }),
    });
    expect(ok.body.user.username).toBe('bob');
  });
});

describe('lock screen PIN', () => {
  async function locked(app: App, username = 'alice') {
    const b = await signIn(app, username);
    expect((await b.post('/api/auth/lock')).status).toBe(200);
    return b;
  }
  const failures = async () =>
    (await sql<{ failures: number }>`SELECT failures FROM user_lock_pin_attempts`.execute(db)).rows.map(
      (r) => r.failures,
    );

  it('waits longer after each failure, and a try inside the wait is not counted', async () => {
    const { app } = build();
    await addUser('alice', { lock_pin_hash: pinHash });
    const b = await locked(app);
    expect(await b.post('/api/auth/unlock', { pin: '0000' })).toEqual({
      status: 401,
      body: { error: 'Incorrect PIN', attemptsLeft: 4, retryAfter: 0 },
    });
    expect(await b.post('/api/auth/unlock', { pin: '0000' })).toEqual({
      status: 401,
      body: { error: 'Incorrect PIN', attemptsLeft: 3, retryAfter: 15 },
    });
    // Even the right PIN waits.
    expect(await b.post('/api/auth/unlock', { pin: '2468' })).toEqual({
      status: 429,
      body: { error: 'Too many attempts. Wait before trying again.', retryAfter: 15 },
    });
    expect(await failures()).toEqual([2]);
    clock += 15 * 1000;
    expect((await b.post('/api/auth/unlock', { pin: '0000' })).body.retryAfter).toBe(30);
    clock += 30 * 1000;
    expect(await b.post('/api/auth/unlock', { pin: '2468' })).toEqual({ status: 200, body: { ok: true } });
    expect(await failures()).toEqual([]);
  });

  it('signs out at the fifth failure however far apart, across sessions and restarts', async () => {
    const first = build();
    await addUser('alice', { lock_pin_hash: pinHash });
    const a = await locked(first.app);
    expect((await a.post('/api/auth/unlock', { pin: '0000' })).status).toBe(401);
    expect((await a.post('/api/auth/unlock', { pin: '1111' })).status).toBe(401);
    // A restart (new process, nothing in memory) and a day later, in another session of the user.
    clock += 24 * 60 * 60 * 1000;
    const second = build();
    const b = await locked(second.app);
    expect((await b.post('/api/auth/unlock', { pin: '2222' })).body.attemptsLeft).toBe(2);
    clock += 24 * 60 * 60 * 1000;
    expect((await b.post('/api/auth/unlock', { pin: '3333' })).body.attemptsLeft).toBe(1);
    clock += 24 * 60 * 60 * 1000;
    expect(await b.post('/api/auth/unlock', { pin: '4444' })).toEqual({
      status: 401,
      body: { error: 'Too many attempts', signedOut: true },
    });
    expect((await b.get('/api/auth/me')).status).toBe(401);
    // The count starts over for the next sign-in, which took the password again.
    expect(await failures()).toEqual([]);
  });

  it('counts attempts sent together, and applies the wait to all of them', async () => {
    const { app } = build();
    await addUser('alice', { lock_pin_hash: pinHash });
    const b = await locked(app);
    await b.post('/api/auth/unlock', { pin: '0000' });
    clock += 60 * 1000;
    const answers = await Promise.all(
      ['1000', '1001', '1002', '1003', '1004'].map((pin) => b.post('/api/auth/unlock', { pin })),
    );
    // One went through (failure 2, with a wait set at once); the others met that wait.
    expect(answers.map((r) => r.status).sort()).toEqual([401, 429, 429, 429, 429]);
    expect(await failures()).toEqual([2]);
  });

  it('starts over when a new PIN is set', async () => {
    const { app } = build();
    const id = await addUser('alice', { lock_pin_hash: pinHash });
    const b = await signIn(app, 'alice');
    await sql`INSERT INTO user_lock_pin_attempts (user_id, failures) VALUES (${id}, 3)`.execute(db);
    expect((await b.post('/api/auth/lock-pin', { pin: '13579', currentPin: '2468' })).status).toBe(200);
    expect(await failures()).toEqual([]);
  });
});
