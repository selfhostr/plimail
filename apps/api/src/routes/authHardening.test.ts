// Sign-in and recovery hardening on a real schema (PGlite, or the server in PLIMAIL_TEST_DATABASE_URL):
// the email code cannot stand in for TOTP, one answer for every failed password sign-in, forgot-password
// answers before it looks up or mails anything, a recovery address belongs to one account only, and the
// old address hears about a change.
import { createHash } from 'node:crypto';
import { createLogger, type Database } from '@plimail/core';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashPassword } from '../auth/password.ts';
import { backgroundIdle } from '../background.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestAuthServices, createTestDeps, jsonOf, type TestDeps } from '../testing.ts';
import { PgUserDirectory } from '../users.ts';
import { RECOVERY_EMAIL_TAKEN } from './auth.ts';

const XRW = { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' };
const PASSWORD = 'password-123';

let testDb: TestDb;
let db: Database;
let hash: string;

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  hash = await hashPassword(PASSWORD);
});

afterAll(async () => {
  await testDb?.close();
});

beforeEach(async () => {
  await sql`TRUNCATE users, system_settings, auth_events, sessions, invites CASCADE`.execute(db);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await backgroundIdle();
});

function build() {
  const deps = createTestDeps({ appUrl: 'https://mail.example.com' }, db) as TestDeps;
  (deps as { users: unknown }).users = new PgUserDirectory(db, createLogger({ logLevel: 'silent' }));
  deps.auth = createTestAuthServices();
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
      const [pair] = c.split(';');
      const eq = (pair as string).indexOf('=');
      this.cookies.set((pair as string).slice(0, eq), (pair as string).slice(eq + 1));
    }
    return { status: res.status, body: await jsonOf(res) };
  }
  post = (path: string, body: unknown = {}) => this.req('POST', path, body);
}

async function addUser(
  username: string,
  set: {
    recovery_email?: string | null;
    totp_enabled?: boolean;
    password_hash?: string | null;
    is_admin?: boolean;
  } = {},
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

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

describe('second factor method', () => {
  it('refuses the email code to a sign-in that asked for TOTP', async () => {
    const { app, deps } = build();
    const id = await addUser('alice', { recovery_email: 'alice@example.com', totp_enabled: true });
    const b = new Browser(app);
    expect(
      (await b.post('/api/auth/login', { username: 'alice', password: PASSWORD })).body.requiresTOTP,
    ).toBe(true);
    expect(await b.post('/api/auth/2fa/send-email-otp')).toEqual({
      status: 400,
      body: { error: 'No pending authentication' },
    });
    expect(deps.auth.mailer.sent).toEqual([]);
    // Even a valid, unused code of the user (say, left from another flow) does not complete the sign-in.
    await db
      .insertInto('email_otp_tokens')
      .values({ user_id: id, code_hash: sha256('123456'), expires_at: new Date(Date.now() + 60_000) })
      .execute();
    expect(await b.post('/api/auth/2fa/verify-email-otp', { code: '123456' })).toEqual({
      status: 400,
      body: { error: 'No pending authentication' },
    });
    expect((await b.req('GET', '/api/auth/me')).status).toBe(401);
  });

  it('still takes the email code from a sign-in that asked for it', async () => {
    const { app, deps } = build();
    await addUser('alice', { recovery_email: 'alice@example.com' });
    await db.insertInto('system_settings').values({ key: 'mfa_enforcement', value: 'required' }).execute();
    const b = new Browser(app);
    expect(
      (await b.post('/api/auth/login', { username: 'alice', password: PASSWORD })).body.requiresEmailOTP,
    ).toBe(true);
    expect((await b.post('/api/auth/2fa/send-email-otp')).body).toEqual({
      ok: true,
      emailHint: 'a***e@example.com',
    });
    const code = /code is: (\d{6})/.exec(deps.auth.mailer.sent.at(-1)?.text ?? '')?.[1];
    expect((await b.post('/api/auth/2fa/verify-email-otp', { code })).body.user.username).toBe('alice');
  });
});

describe('password sign-in answers', () => {
  it('answers an account without a password like a wrong password', async () => {
    const { app } = build();
    await addUser('sso-only', { password_hash: null });
    const r = await new Browser(app).post('/api/auth/login', { username: 'sso-only', password: 'whatever!' });
    expect(r).toEqual({ status: 401, body: { error: 'Invalid credentials' } });
  });
});

describe('forgot-password', () => {
  it('answers before the lookup and the mail are done', async () => {
    const { app, deps } = build();
    const alice = await addUser('alice', { recovery_email: 'alice@example.com' });
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const send = deps.auth.mailer.send.bind(deps.auth.mailer);
    deps.auth.mailer.send = async (mail, opts) => {
      await gate;
      return send(mail, opts);
    };
    const answer = new Browser(app).post('/api/auth/forgot-password', { email: 'alice@example.com' });
    const timeout = new Promise((resolve) => setTimeout(() => resolve('timeout'), 2000));
    expect(await Promise.race([answer, timeout])).toEqual({ status: 200, body: { ok: true } });
    release();
    await vi.waitFor(async () => {
      expect(await db.selectFrom('password_reset_tokens').select('user_id').execute()).toHaveLength(1);
    });
    expect(deps.auth.mailer.sent.map((m) => m.to)).toEqual(['alice@example.com']);
    // System email only: no option that would let the mailer pick a personal account.
    expect(alice).toBeTruthy();
    expect(deps.auth.mailer.sent[0]?.opts).toBeUndefined();
  });

  it('answers the same, and stores no link, when the system email is missing or failing', async () => {
    const { app, deps } = build();
    await addUser('alice', { recovery_email: 'alice@example.com' });
    const anon = new Browser(app);
    const unknown = await anon.post('/api/auth/forgot-password', { email: 'nobody@example.com' });
    for (const fail of [true, 'smtp down']) {
      deps.auth.mailer.fail = fail;
      const r = await anon.post('/api/auth/forgot-password', { email: 'alice@example.com' });
      expect(r).toEqual(unknown);
      expect(r).toEqual({ status: 200, body: { ok: true } });
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(deps.auth.mailer.sent).toEqual([]);
    expect(await db.selectFrom('password_reset_tokens').select('user_id').execute()).toEqual([]);
  });

  it('mails no account when several share the recovery email', async () => {
    const { app, deps } = build();
    // Written directly: the routes now refuse a shared address, but rows from before may have one.
    await addUser('alice', { recovery_email: 'shared@example.com' });
    await addUser('bob', { recovery_email: 'Shared@example.com' });
    await addUser('carol', { recovery_email: 'carol@example.com' });
    const anon = new Browser(app);
    expect((await anon.post('/api/auth/forgot-password', { email: 'shared@example.com' })).body).toEqual({
      ok: true,
    });
    expect((await anon.post('/api/auth/forgot-password', { email: 'carol@example.com' })).body).toEqual({
      ok: true,
    });
    await vi.waitFor(() => expect(deps.auth.mailer.sent).toHaveLength(1));
    // Give the shared lookup the same time to (not) send.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(deps.auth.mailer.sent.map((m) => m.to)).toEqual(['carol@example.com']);
    expect(await db.selectFrom('password_reset_tokens').select('user_id').execute()).toHaveLength(1);
  });
});

describe('recovery email ownership', () => {
  it('refuses an address another account holds, in the profile and in the admin editor', async () => {
    const { app } = build();
    const root = await addUser('root', { is_admin: true });
    await addUser('alice', { recovery_email: 'alice@example.com' });
    const bobId = await addUser('bob');
    const bob = await signIn(app, 'bob');
    expect(
      await bob.req('PATCH', '/api/auth/profile/recovery-email', { email: ' ALICE@example.com ' }),
    ).toEqual({
      status: 409,
      body: { error: RECOVERY_EMAIL_TAKEN },
    });
    expect(
      (await bob.req('PATCH', '/api/auth/profile/recovery-email', { email: 'bob@example.com' })).body,
    ).toEqual({
      ok: true,
    });
    // Saving one's own address again is not a conflict.
    expect(
      (await bob.req('PATCH', '/api/auth/profile/recovery-email', { email: 'bob@example.com' })).status,
    ).toBe(200);

    const admin = await signIn(app, 'root');
    expect(root).toBeTruthy();
    const r = await admin.req('PATCH', `/api/admin/users/${bobId}`, {
      username: 'robert',
      recoveryEmail: 'alice@example.com',
    });
    expect(r).toEqual({ status: 409, body: { error: RECOVERY_EMAIL_TAKEN } });
    // All or nothing: the rename in the same request is rolled back.
    const row = await db
      .selectFrom('users')
      .select(['username', 'recovery_email'])
      .where('id', '=', bobId)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ username: 'bob', recovery_email: 'bob@example.com' });
  });

  it('registers from an invite whose email another account holds, without copying it', async () => {
    const { app } = build();
    const root = await addUser('root', { is_admin: true, recovery_email: 'taken@example.com' });
    await db
      .insertInto('invites')
      .values({
        email: 'taken@example.com',
        token: 'a'.repeat(64),
        created_by: root,
        expires_at: new Date(Date.now() + 60_000),
      })
      .execute();
    const r = await new Browser(app).post('/api/auth/register', {
      username: 'dave',
      password: PASSWORD,
      inviteToken: 'a'.repeat(64),
    });
    expect(r.body.user?.username).toBe('dave');
    const dave = await db
      .selectFrom('users')
      .select('recovery_email')
      .where('username', '=', 'dave')
      .executeTakeFirstOrThrow();
    expect(dave.recovery_email).toBeNull();
  });
});

describe('recovery email change notice', () => {
  it('tells the old address, in the background, when the address changes or is removed', async () => {
    const { app, deps } = build();
    await addUser('alice', { recovery_email: 'old@example.com' });
    const alice = await signIn(app, 'alice');
    await alice.req('PATCH', '/api/auth/profile/recovery-email', { email: 'new@example.com' });
    await vi.waitFor(() => expect(deps.auth.mailer.sent).toHaveLength(1));
    expect(deps.auth.mailer.sent[0]).toMatchObject({
      to: 'old@example.com',
      subject: 'Your Plimail recovery email was changed',
    });
    expect(deps.auth.mailer.sent[0]?.text).toContain('n*w@example.com');
    expect(deps.auth.mailer.sent[0]?.text).not.toContain('new@example.com');
    // Same address again: no notice.
    await alice.req('PATCH', '/api/auth/profile/recovery-email', { email: 'new@example.com' });
    await alice.req('PATCH', '/api/auth/profile/recovery-email', { email: null });
    await vi.waitFor(() => expect(deps.auth.mailer.sent).toHaveLength(2));
    expect(deps.auth.mailer.sent[1]?.to).toBe('new@example.com');
    expect(deps.auth.mailer.sent[1]?.text).toContain('was removed');
  });

  it('answers without waiting for the notice, and sends none while SMTP_DISABLED is set', async () => {
    const { app, deps } = build();
    await addUser('alice', { recovery_email: 'old@example.com' });
    const alice = await signIn(app, 'alice');
    deps.auth.mailer.send = () => new Promise(() => {});
    const answer = alice.req('PATCH', '/api/auth/profile/recovery-email', { email: 'new@example.com' });
    const timeout = new Promise((resolve) => setTimeout(() => resolve('timeout'), 2000));
    expect(await Promise.race([answer, timeout])).toEqual({ status: 200, body: { ok: true } });

    const { app: app2, deps: deps2 } = build();
    const bob = await addUser('bob', { recovery_email: 'bob-old@example.com' });
    expect(bob).toBeTruthy();
    const b = await signIn(app2, 'bob');
    vi.stubEnv('SMTP_DISABLED', '1');
    expect(
      (await b.req('PATCH', '/api/auth/profile/recovery-email', { email: 'bob-new@example.com' })).status,
    ).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(deps2.auth.mailer.sent).toEqual([]);
  });
});
