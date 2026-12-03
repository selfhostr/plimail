// TOTP recovery codes on a real schema (PGlite, or the server in PLIMAIL_TEST_DATABASE_URL):
// specs/api/auth.md#totprecoverycodes. Shown once and stored hashed, single use, a new set voids the old
// one, the second factor budget covers them, generating needs a recent re-authentication, and codes of a
// secret replaced behind our back (the old backend after a rollback) never work.
import { createLogger, type Database, decrypt, encrypt } from '@plimail/core';
import { sql } from 'kysely';
import { generate } from 'otplib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashPassword } from '../auth/password.ts';
import { RecoveryKeyUnreadableError, recoveryKey } from '../auth/recoveryCodes.ts';
import { encryptTotpSecret, newTotpSecret } from '../auth/totp.ts';
import { backgroundIdle } from '../background.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  createTestApp,
  createTestAuthServices,
  createTestDeps,
  jsonOf,
  TEST_ENCRYPTION_KEY,
} from '../testing.ts';
import { PgUserDirectory } from '../users.ts';

const XRW = { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' };
const PASSWORD = 'password-123';
const CODE_RE = /^[2-9a-hjkmnp-z]{5}-[2-9a-hjkmnp-z]{5}$/;

let testDb: TestDb;
let db: Database;
let hash: string;

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  hash = await hashPassword(PASSWORD, 4);
});

afterAll(async () => {
  await testDb?.close();
});

beforeEach(async () => {
  await sql`TRUNCATE users, system_settings, auth_events, sessions, instance_keys CASCADE`.execute(db);
});

afterEach(async () => {
  await backgroundIdle();
});

let clock = Date.now();

function build(encryptionKey = TEST_ENCRYPTION_KEY) {
  clock = Date.now();
  const deps = createTestDeps({ encryptionKey }, db);
  (deps as { users: unknown }).users = new PgUserDirectory(db, createLogger({ logLevel: 'silent' }));
  deps.auth = createTestAuthServices(() => clock);
  return createTestApp(deps).app;
}

type App = ReturnType<typeof build>;

class Browser {
  readonly cookies = new Map<string, string>();
  /** The TOTP secret of the user signed in here, once `setup` turned TOTP on. */
  secret = '';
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

/** A user with TOTP on, and a browser signed in a moment ago (before TOTP was turned on). */
async function setup(app: App, username = 'alice', passwordHash: string | null = hash) {
  const { id } = await db
    .insertInto('users')
    .values({ username, password_hash: hash })
    .returning('id')
    .executeTakeFirstOrThrow();
  const b = new Browser(app);
  expect((await b.post('/api/auth/login', { username, password: PASSWORD })).status).toBe(200);
  const secret = newTotpSecret();
  await db
    .updateTable('users')
    .set({
      totp_enabled: true,
      totp_secret: encryptTotpSecret(secret, TEST_ENCRYPTION_KEY),
      password_hash: passwordHash,
    })
    .where('id', '=', id)
    .execute();
  b.secret = secret;
  return { id, b, secret };
}

/** A code of the next 30 s step: each TOTP code is taken once. */
async function freshCode(secret: string): Promise<string> {
  clock += 30 * 1000;
  return generate({ secret, epoch: Math.floor(clock / 1000) });
}

/** The re-authentication of a second-factor change: the password and a current TOTP code. */
async function confirm(b: Browser) {
  return { password: PASSWORD, currentCode: await freshCode(b.secret) };
}

async function generateCodes(b: Browser): Promise<string[]> {
  const r = await b.post('/api/totp/recovery-codes', await confirm(b));
  expect(r.status).toBe(200);
  return r.body.codes;
}

/** A new browser through the password step, waiting at the second factor. */
async function pendingSignIn(app: App, username = 'alice') {
  const b = new Browser(app);
  const r = await b.post('/api/auth/login', { username, password: PASSWORD });
  expect(r.body).toEqual({ requiresTOTP: true, deviceTrustAvailable: true });
  return b;
}

const events = async (type: string) =>
  (await sql<{ n: string }>`SELECT count(*) AS n FROM auth_events WHERE event_type = ${type}`.execute(db))
    .rows[0]?.n;

describe('generating recovery codes', () => {
  it('shows ten readable codes once and stores only keyed hashes of them', async () => {
    const app = build();
    const { id, b } = await setup(app);
    expect((await b.get('/api/totp/recovery-codes')).body).toEqual({
      remaining: 0,
      used: 0,
      generatedAt: null,
    });
    const codes = await generateCodes(b);
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) expect(code).toMatch(CODE_RE);
    const rows = await sql<{
      code_hash: string;
    }>`SELECT code_hash FROM totp_recovery_codes WHERE user_id = ${id}`.execute(db);
    expect(rows.rows).toHaveLength(10);
    const stored = JSON.stringify(rows.rows);
    for (const code of codes) {
      expect(stored).not.toContain(code);
      expect(stored).not.toContain(code.replace('-', ''));
    }
    const status = (await b.get('/api/totp/recovery-codes')).body;
    expect(status).toMatchObject({ remaining: 10, used: 0 });
    expect(typeof status.generatedAt).toBe('string');
    await backgroundIdle();
    expect(await events('recovery_codes_generated')).toBe('1');
  });

  it('needs TOTP to be on', async () => {
    const app = build();
    const { id, b } = await setup(app);
    await db
      .updateTable('users')
      .set({ totp_enabled: false, totp_secret: null })
      .where('id', '=', id)
      .execute();
    expect(await b.post('/api/totp/recovery-codes', { password: PASSWORD })).toEqual({
      status: 400,
      body: { error: 'Turn on two-factor authentication first.', code: 'totp_disabled' },
    });
  });

  it('needs the password every time, even right after the sign-in', async () => {
    const app = build();
    const { b } = await setup(app);
    const currentCode = await freshCode(b.secret);
    expect(await b.post('/api/totp/recovery-codes', { currentCode })).toEqual({
      status: 403,
      body: { error: 'Enter your current password to generate recovery codes.', code: 'reauth_required' },
    });
    expect(await b.post('/api/totp/recovery-codes', { password: 'wrong-password', currentCode })).toEqual({
      status: 403,
      body: { error: 'The current password is wrong', code: 'wrong_password' },
    });
    expect((await b.post('/api/totp/recovery-codes', { password: PASSWORD, currentCode })).status).toBe(200);
  });

  it('needs a current TOTP code or a recovery code besides the password', async () => {
    const app = build();
    const { id, b } = await setup(app);
    expect(await b.post('/api/totp/recovery-codes', { password: PASSWORD })).toEqual({
      status: 403,
      body: {
        error: 'Enter a code from your authenticator app, or a recovery code, to generate recovery codes.',
        code: 'code_required',
      },
    });
    expect(await b.post('/api/totp/recovery-codes', { password: PASSWORD, currentCode: '000000' })).toEqual({
      status: 403,
      body: { error: 'Invalid code', code: 'wrong_code' },
    });
    const [first] = await generateCodes(b);
    // A recovery code stands in for the authenticator, once.
    const r = await b.post('/api/totp/recovery-codes', { password: PASSWORD, currentCode: first });
    expect(r.status).toBe(200);
    const rows = await sql<{
      n: string;
    }>`SELECT count(*) AS n FROM totp_recovery_codes WHERE user_id = ${id}`.execute(db);
    expect(rows.rows[0]?.n).toBe('10');
    await backgroundIdle();
    expect(await events('recovery_code_used')).toBe('1');
    expect(await events('totp_fail')).toBe('1');
  });

  it('never takes the same TOTP code twice', async () => {
    const app = build();
    const { b } = await setup(app);
    const body = await confirm(b);
    expect((await b.post('/api/totp/recovery-codes', body)).status).toBe(200);
    expect(await b.post('/api/totp/recovery-codes', body)).toEqual({
      status: 403,
      body: { error: 'Invalid code', code: 'wrong_code' },
    });
  });

  it('asks an account without password to sign in again once the sign-in is old', async () => {
    const app = build();
    const { b } = await setup(app, 'alice', null);
    // Within 10 minutes of the sign-in, the current code completes it.
    const soon = await b.post('/api/totp/recovery-codes', { currentCode: await freshCode(b.secret) });
    expect(soon.status).toBe(200);
    clock += 10 * 60 * 1000 + 1;
    expect(await b.post('/api/totp/recovery-codes', { currentCode: await freshCode(b.secret) })).toEqual({
      status: 403,
      body: {
        error: 'Sign out and sign in again, then generate recovery codes within 10 minutes.',
        code: 'reauth_required',
      },
    });
  });

  it('allows five generations per 15 minutes', async () => {
    const app = build();
    const { b } = await setup(app);
    for (let i = 0; i < 5; i++) {
      expect((await b.post('/api/totp/recovery-codes', await confirm(b))).status).toBe(200);
    }
    const r = await b.post('/api/totp/recovery-codes', await confirm(b));
    expect(r).toEqual({ status: 429, body: { error: 'Too many attempts. Try again later.' } });
  });
});

describe('signing in with a recovery code', () => {
  it('takes a code in place of the TOTP code, once, and never remembers the device', async () => {
    const app = build();
    const { b: owner } = await setup(app);
    const [first, second] = await generateCodes(owner);
    const b = await pendingSignIn(app);
    // As typed: upper case, spaces, no hyphen.
    const typed = ` ${(first as string).replace('-', ' ').toUpperCase()} `;
    const r = await b.post('/api/auth/2fa/challenge', { code: typed, rememberDevice: true });
    expect(r.status).toBe(200);
    expect(r.body.user.username).toBe('alice');
    expect(r.body.recoveryCodesRemaining).toBe(9);
    expect(b.cookies.has('mf_td')).toBe(false);
    expect((await b.get('/api/auth/me')).status).toBe(200);
    expect((await owner.get('/api/totp/recovery-codes')).body).toMatchObject({ remaining: 9, used: 1 });

    const again = await pendingSignIn(app);
    expect(await again.post('/api/auth/2fa/challenge', { code: first })).toEqual({
      status: 401,
      body: { error: 'Invalid code' },
    });
    expect((await again.post('/api/auth/2fa/challenge', { code: second })).status).toBe(200);
    await backgroundIdle();
    expect(await events('recovery_code_used')).toBe('2');
    expect(await events('recovery_code_fail')).toBe('1');
    expect(await events('totp_success')).toBe('0');
  });

  it('lets two requests race with one code and signs in only one of them', async () => {
    const app = build();
    const { b: owner } = await setup(app);
    const [code] = await generateCodes(owner);
    const [x, y] = [await pendingSignIn(app), await pendingSignIn(app)];
    const statuses = (
      await Promise.all([
        x.post('/api/auth/2fa/challenge', { code }),
        y.post('/api/auth/2fa/challenge', { code }),
      ])
    ).map((r) => r.status);
    expect(statuses.sort()).toEqual([200, 401]);
  });

  it('does not take a code of another user', async () => {
    const app = build();
    const { b: alice } = await setup(app, 'alice');
    await setup(app, 'bob');
    const [code] = await generateCodes(alice);
    const b = await pendingSignIn(app, 'bob');
    expect((await b.post('/api/auth/2fa/challenge', { code })).status).toBe(401);
  });

  it('voids every earlier code when a new set is generated', async () => {
    const app = build();
    const { b: owner } = await setup(app);
    const old = await generateCodes(owner);
    const fresh = await generateCodes(owner);
    expect(fresh.filter((c) => old.includes(c))).toEqual([]);
    const b = await pendingSignIn(app);
    expect((await b.post('/api/auth/2fa/challenge', { code: old[0] })).status).toBe(401);
    expect((await b.post('/api/auth/2fa/challenge', { code: fresh[0] })).status).toBe(200);
  });

  it('shares the second factor budget with TOTP codes: the sixth try is 429, even with a good code', async () => {
    const app = build();
    const { b: owner, secret } = await setup(app);
    const [good] = await generateCodes(owner);
    const b = await pendingSignIn(app);
    for (let i = 0; i < 3; i++) {
      expect((await b.post('/api/auth/2fa/challenge', { code: 'zzzzz-zzzzz' })).status).toBe(401);
    }
    expect((await b.post('/api/auth/2fa/challenge', { code: '000000' })).status).toBe(401);
    expect((await b.post('/api/auth/2fa/challenge', { code: 'not a code' })).status).toBe(401);
    expect(await b.post('/api/auth/2fa/challenge', { code: good })).toMatchObject({
      status: 429,
      body: { error: 'Too many attempts. Please log in again.' },
    });
    const totp = await generate({ secret, epoch: Math.floor(clock / 1000) });
    expect((await b.post('/api/auth/2fa/challenge', { code: totp })).status).toBe(429);
    // The code was not spent by the refused attempt.
    expect((await owner.get('/api/totp/recovery-codes')).body.remaining).toBe(10);
  });

  it('still takes the TOTP code itself', async () => {
    const app = build();
    const { b: owner, secret } = await setup(app);
    await generateCodes(owner);
    const b = await pendingSignIn(app);
    // The next step: the current one went to generating the codes, and a TOTP code is taken once.
    const code = await freshCode(secret);
    const r = await b.post('/api/auth/2fa/challenge', { code });
    expect(r.status).toBe(200);
    expect(r.body.recoveryCodesRemaining).toBeUndefined();
  });
});

describe('turning TOTP on and off in Settings', () => {
  it('shows the first set of codes when TOTP is enabled, once', async () => {
    const app = build();
    const { b } = await setup(app);
    await db.updateTable('users').set({ totp_enabled: false, totp_secret: null }).execute();
    const pending = await b.get('/api/totp/setup');
    const code = await generate({ secret: pending.body.secret, epoch: Math.floor(clock / 1000) });
    const r = await b.post('/api/totp/enable', { code, password: PASSWORD });
    expect(r.status).toBe(200);
    expect(r.body.recoveryCodes).toHaveLength(10);
    for (const c of r.body.recoveryCodes) expect(c).toMatch(CODE_RE);
    expect((await b.get('/api/totp/recovery-codes')).body).toMatchObject({ remaining: 10, used: 0 });
    // One code of that set opens the sign-in later: they are real codes, not a decoration.
    const c = await pendingSignIn(app);
    expect((await c.post('/api/auth/2fa/challenge', { code: r.body.recoveryCodes[0] })).status).toBe(200);
  });

  it('needs the authenticator or a recovery code besides the password to turn it off', async () => {
    const app = build();
    const { b } = await setup(app);
    const codes = await generateCodes(b);
    const none = await b.post('/api/totp/disable', { password: PASSWORD });
    expect([none.status, none.body.code]).toEqual([403, 'code_required']);
    // The Settings dialog sends the current code as `code`.
    const wrong = await b.post('/api/totp/disable', { password: PASSWORD, code: '000000' });
    expect([wrong.status, wrong.body]).toEqual([403, { error: 'Invalid code', code: 'wrong_code' }]);
    expect((await b.get('/api/totp/recovery-codes')).body.remaining).toBe(10);
    const used = await b.post('/api/totp/disable', { password: PASSWORD, code: codes[0] });
    expect(used.status).toBe(200);
  });
});

describe('recovery codes and the TOTP secret', () => {
  it('are deleted when TOTP is turned off', async () => {
    const app = build();
    const { id, b } = await setup(app);
    await generateCodes(b);
    expect((await b.post('/api/totp/disable', await confirm(b))).status).toBe(200);
    const n = await sql<{
      n: string;
    }>`SELECT count(*) AS n FROM totp_recovery_codes WHERE user_id = ${id}`.execute(db);
    expect(n.rows[0]?.n).toBe('0');
  });

  it('never work with a secret set by the old backend after a rollback (it ignores the table)', async () => {
    const app = build();
    const { id, b: owner } = await setup(app);
    const codes = await generateCodes(owner);
    // The old backend turns TOTP off and on again: a new secret, the table untouched.
    await db
      .updateTable('users')
      .set({ totp_enabled: false, totp_secret: null })
      .where('id', '=', id)
      .execute();
    await db
      .updateTable('users')
      .set({ totp_enabled: true, totp_secret: encryptTotpSecret(newTotpSecret(), TEST_ENCRYPTION_KEY) })
      .where('id', '=', id)
      .execute();
    expect((await owner.get('/api/totp/recovery-codes')).body).toEqual({
      remaining: 0,
      used: 0,
      generatedAt: null,
    });
    const b = await pendingSignIn(app);
    expect((await b.post('/api/auth/2fa/challenge', { code: codes[0] })).status).toBe(401);
  });

  it('leave the users table as the old backend knows it', async () => {
    const app = build();
    const { id, b } = await setup(app);
    const read = () =>
      sql`SELECT password_hash, totp_enabled, totp_secret FROM users WHERE id = ${id}`.execute(db);
    const before = await read();
    await generateCodes(b);
    const after = await read();
    expect(after.rows).toEqual(before.rows);
    await sql`DELETE FROM users WHERE id = ${id}`.execute(db);
    const n = await sql<{ n: string }>`SELECT count(*) AS n FROM totp_recovery_codes`.execute(db);
    expect(n.rows[0]?.n).toBe('0');
  });
});

describe('recovery codes and a key rotation', () => {
  const KEY_B = 'ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100';
  const silent = { error: () => {} };

  /** What a rotation of ENCRYPTION_KEY does: every encrypted value decrypted with A, stored under B. */
  async function rotate(table: 'users' | 'instance_keys', column: string) {
    const rows = await sql<{ k: string; v: string | null }>`
      SELECT ${sql.ref(table === 'users' ? 'id' : 'name')}::text AS k, ${sql.ref(column)} AS v
      FROM ${sql.table(table)}`.execute(db);
    for (const { k, v } of rows.rows) {
      if (!v) continue;
      const clear = decrypt(v, TEST_ENCRYPTION_KEY, silent);
      expect(clear).toBeTruthy();
      await sql`UPDATE ${sql.table(table)} SET ${sql.ref(column)} = ${encrypt(clear, KEY_B)}
        WHERE ${sql.ref(table === 'users' ? 'id' : 'name')}::text = ${k}`.execute(db);
    }
  }

  it('keep working once the instance key and the TOTP secret are re-encrypted under a new key', async () => {
    const { b: owner } = await setup(build());
    const codes = await generateCodes(owner);
    const stored = await sql<{ value: string }>`SELECT value FROM instance_keys`.execute(db);
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0]?.value.startsWith('enc:v1:')).toBe(true);
    await rotate('users', 'totp_secret');
    await rotate('instance_keys', 'value');

    const app = build(KEY_B);
    const b = await pendingSignIn(app);
    const r = await b.post('/api/auth/2fa/challenge', { code: codes[0] });
    expect(r.status).toBe(200);
    expect(r.body.recoveryCodesRemaining).toBe(9);
  });

  it('keeps one key for the instance: a second user and a second set reuse it', async () => {
    const app = build();
    const { b: alice } = await setup(app, 'alice');
    const { b: bob } = await setup(app, 'bob');
    // Two requests together, each with a code of the same clock step.
    const aliceBody = await confirm(alice);
    const bobBody = {
      password: PASSWORD,
      currentCode: await generate({ secret: bob.secret, epoch: Math.floor(clock / 1000) }),
    };
    const [a, b] = [
      alice.post('/api/totp/recovery-codes', aliceBody),
      bob.post('/api/totp/recovery-codes', bobBody),
    ];
    expect((await Promise.all([a, b])).map((r) => r.status)).toEqual([200, 200]);
    await generateCodes(alice);
    const n = await sql<{ n: string }>`SELECT count(*) AS n FROM instance_keys`.execute(db);
    expect(n.rows[0]?.n).toBe('1');
    expect((await alice.get('/api/totp/recovery-codes')).body.remaining).toBe(10);
    expect((await bob.get('/api/totp/recovery-codes')).body.remaining).toBe(10);
  });

  it('never replaces a key it cannot decrypt, and refuses the codes instead', async () => {
    const app = build();
    const { b: owner } = await setup(app);
    const codes = await generateCodes(owner);
    await sql`UPDATE instance_keys SET value = ${encrypt('a'.repeat(64), KEY_B)}`.execute(db);
    const b = await pendingSignIn(app);
    expect((await b.post('/api/auth/2fa/challenge', { code: codes[0] })).status).toBe(500);
    expect((await owner.post('/api/totp/recovery-codes', await confirm(owner))).status).toBe(500);
    const after = await sql<{ value: string }>`SELECT value FROM instance_keys`.execute(db);
    expect(decrypt(after.rows[0]?.value, KEY_B, silent)).toBe('a'.repeat(64));
  });

  it('stores the key with its purpose prefix and refuses an encrypted value without it', async () => {
    const app = build();
    const { b: owner } = await setup(app);
    const codes = await generateCodes(owner);
    const stored = await sql<{ value: string }>`SELECT value FROM instance_keys`.execute(db);
    const clear = decrypt(stored.rows[0]?.value, TEST_ENCRYPTION_KEY, silent);
    expect(clear).toMatch(/^totp-recovery-key:v1:[0-9a-f]{64}$/);

    // A ciphertext of another column (say an IMAP password chosen by whoever can write to the database),
    // a valid enc:v1 value under the right key, but holding a bare hex key: never taken as the HMAC key.
    const forged = encrypt('b'.repeat(64), TEST_ENCRYPTION_KEY);
    await sql`UPDATE instance_keys SET value = ${forged}`.execute(db);
    const b = await pendingSignIn(app);
    expect((await b.post('/api/auth/2fa/challenge', { code: codes[0] })).status).toBe(500);
    expect((await owner.get('/api/totp/recovery-codes')).status).toBe(500);
    expect((await owner.post('/api/totp/recovery-codes', await confirm(owner))).status).toBe(500);
    const logged: string[] = [];
    const spy = { error: (_obj: object, msg: string) => void logged.push(msg) };
    await expect(recoveryKey(db, TEST_ENCRYPTION_KEY, spy, { create: true })).rejects.toBeInstanceOf(
      RecoveryKeyUnreadableError,
    );
    expect(logged).toContain('TOTP recovery code key unreadable');
    const after = await sql<{ value: string }>`SELECT value FROM instance_keys`.execute(db);
    expect(after.rows[0]?.value).toBe(forged);

    // The same prefix with another version, or a prefix with a short key, is refused as well.
    for (const bad of [`totp-recovery-key:v2:${'c'.repeat(64)}`, `totp-recovery-key:v1:${'c'.repeat(63)}`]) {
      await sql`UPDATE instance_keys SET value = ${encrypt(bad, TEST_ENCRYPTION_KEY)}`.execute(db);
      expect((await owner.get('/api/totp/recovery-codes')).status).toBe(500);
    }
  });
});
