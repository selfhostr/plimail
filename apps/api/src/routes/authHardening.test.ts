// Sign-in and recovery hardening on a real schema (PGlite, or the server in PLIMAIL_TEST_DATABASE_URL):
// the email code cannot stand in for TOTP, one answer for every failed password sign-in, forgot-password
// answers before it looks up or mails anything, a recovery address belongs to one account only, and a
// new one becomes active only from the link mailed to it, after which the old address hears about it.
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

function build(now: () => number = Date.now) {
  const deps = createTestDeps({ appUrl: 'https://mail.example.com' }, db) as TestDeps;
  (deps as { users: unknown }).users = new PgUserDirectory(db, createLogger({ logLevel: 'silent' }));
  deps.auth = createTestAuthServices(now);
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
    const code = /sign-in code: (\d{6})/.exec(deps.auth.mailer.sent.at(-1)?.text ?? '')?.[1];
    expect((await b.post('/api/auth/2fa/verify-email-otp', { code })).body.user.username).toBe('alice');
  });
});

describe('the language of what the server writes', () => {
  const speak = (username: string, language: string) =>
    db
      .updateTable('users')
      .set({ preferences: sql`jsonb_build_object('language', ${language}::text)` })
      .where('username', '=', username)
      .execute();
  const last = (deps: TestDeps) => deps.auth.mailer.sent.at(-1);

  it('is the one chosen in the settings, whatever the browser asks for', async () => {
    const { app, deps } = build();
    await addUser('alice', { recovery_email: 'alice@example.com' });
    await speak('alice', 'de');
    const r = await app.request('/api/auth/forgot-password', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'test',
        'accept-language': 'it',
      },
      body: JSON.stringify({ email: 'alice@example.com' }),
    });
    expect(r.status).toBe(200);
    await backgroundIdle();
    expect(last(deps)?.subject).toBe('Ihr Plimail-Passwort zurücksetzen');
    expect(last(deps)?.html).toContain('<html lang="de">');
    expect(last(deps)?.text).toMatch(/https:\/\/mail\.example\.com\/\?reset_token=[0-9a-f]{64}/);
  });

  it('follows the browser when nothing was chosen, on the page of a link that says nothing too', async () => {
    const { app } = build();
    for (const [accept, title] of [
      ['fr-CH,fr;q=0.9', 'Lien non valable'],
      ['de', 'Link nicht gültig'],
      ['it', 'Link non valido'],
      ['es', 'Link not valid'],
    ] as const) {
      const path = `/recovery-email/confirm?token=${'0'.repeat(64)}`;
      for (const method of ['GET', 'POST']) {
        const res = await app.request(path, { method, headers: { 'accept-language': accept } });
        expect(res.status).toBe(400);
        expect(await res.text()).toContain(`<h1>${title}</h1>`);
      }
    }
  });

  it('is the same from the mail to the page of its link and the notice to the old address', async () => {
    const { app, deps } = build();
    await addUser('alice', { recovery_email: 'old@example.com' });
    await speak('alice', 'fr');
    const alice = await signIn(app, 'alice');
    await alice.req('PATCH', '/api/auth/profile/recovery-email', {
      email: 'new@example.com',
      currentPassword: PASSWORD,
    });
    expect(last(deps)?.subject).toBe('Confirmez votre adresse de secours Plimail');
    // the address is not proven yet: the mail names no account
    expect(last(deps)?.text).not.toContain('alice');
    const path = LINK_RE.exec(last(deps)?.text ?? '')?.[1] as string;
    const page = await open(app, 'GET', path);
    expect(page.html).toContain('<html lang="fr">');
    expect(page.html).toContain('<button type="submit">Confirmer</button>');
    expect((await open(app, 'POST', path)).html).toContain('Adresse de secours confirmée');
    await backgroundIdle();
    expect(last(deps)).toMatchObject({
      to: 'old@example.com',
      subject: 'Votre adresse de secours Plimail a changé',
    });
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
    // Written directly: the routes refuse a shared address and the unique index (migration 0004) forbids
    // one, so the index is lifted for this test; the handler still has to cope with a database that lacks it.
    await sql`DROP INDEX users_recovery_email_lower_key`.execute(db);
    try {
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
    } finally {
      await sql`DELETE FROM users WHERE username IN ('alice', 'bob', 'carol')`.execute(db);
      await sql`CREATE UNIQUE INDEX users_recovery_email_lower_key ON users (lower(recovery_email)) WHERE recovery_email IS NOT NULL`.execute(
        db,
      );
    }
  });
});

describe('recovery email ownership', () => {
  it('refuses an address another account holds in the admin editor', async () => {
    const { app } = build();
    await addUser('root', { is_admin: true });
    await addUser('alice', { recovery_email: 'alice@example.com' });
    const bobId = await addUser('bob', { recovery_email: 'bob@example.com' });
    const admin = await signIn(app, 'root');
    await admin.post('/api/admin/backup/confirm', { password: PASSWORD });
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

const LINK_RE = /https:\/\/mail\.example\.com(\/recovery-email\/confirm\?token=[0-9a-f]{64})/;

async function activeAddress(username: string) {
  const row = await db
    .selectFrom('users')
    .select('recovery_email')
    .where('username', '=', username)
    .executeTakeFirstOrThrow();
  return row.recovery_email;
}

/** The confirmation path mailed to `to`, from the last such mail. */
function linkTo(deps: TestDeps, to: string): string {
  const mail = deps.auth.mailer.sent.filter((m) => m.to === to).at(-1);
  expect(mail?.subject).toBe('Confirm your Plimail recovery email');
  const path = LINK_RE.exec(mail?.text ?? '')?.[1];
  expect(path).toBeTruthy();
  return path as string;
}

async function open(app: App, method: 'GET' | 'POST', path: string) {
  // A plain browser: no session cookie, no X-Requested-With (a link in a mail, then a form).
  const res = await app.request(path, { method });
  return { status: res.status, type: res.headers.get('content-type') ?? '', html: await res.text() };
}

describe('recovery email change by link', () => {
  it('keeps the old address until the link mailed to the new one is used, once', async () => {
    const { app, deps } = build();
    await addUser('alice', { recovery_email: 'old@example.com' });
    const alice = await signIn(app, 'alice');
    expect(
      await alice.req('PATCH', '/api/auth/profile/recovery-email', {
        email: ' New@Example.com ',
        currentPassword: PASSWORD,
      }),
    ).toEqual({ status: 200, body: { ok: true } });

    // Nothing changed yet: reset links and sign-in codes still go to the old address.
    expect(await activeAddress('alice')).toBe('old@example.com');
    expect((await alice.req('GET', '/api/auth/profile/recovery-email')).body).toMatchObject({
      email: 'old@example.com',
      pendingEmail: 'new@example.com',
    });
    // One mail, to the new address, through the system email only (no fallback to a user's box).
    expect(deps.auth.mailer.sent).toHaveLength(1);
    expect(deps.auth.mailer.sent[0]?.opts).toBeUndefined();
    const path = linkTo(deps, 'new@example.com');
    // Only the hash of the token is stored.
    const token = path.split('=')[1] as string;
    const { rows } = await testDb.pool.query('SELECT token_hash FROM recovery_email_changes');
    expect(rows).toEqual([{ token_hash: sha256(token) }]);

    // Opening the link changes nothing by itself (mail scanners follow links).
    const page = await open(app, 'GET', path);
    expect(page.status).toBe(200);
    expect(page.type).toContain('text/html');
    expect(page.html).toContain('new@example.com');
    expect(page.html).toContain(`<form method="post" action="${path}">`);
    expect(await activeAddress('alice')).toBe('old@example.com');

    const done = await open(app, 'POST', path);
    expect(done.status).toBe(200);
    expect(done.html).toContain('Recovery email confirmed');
    expect(await activeAddress('alice')).toBe('new@example.com');
    expect((await alice.req('GET', '/api/auth/profile/recovery-email')).body).toMatchObject({
      email: 'new@example.com',
      pendingEmail: null,
    });
    // The old address hears about it, with the new one masked.
    await vi.waitFor(() => expect(deps.auth.mailer.sent).toHaveLength(2));
    expect(deps.auth.mailer.sent[1]).toMatchObject({
      to: 'old@example.com',
      subject: 'Your Plimail recovery email was changed',
    });
    expect(deps.auth.mailer.sent[1]?.text).toContain('n*w@example.com');

    // A link works once.
    expect((await open(app, 'POST', path)).status).toBe(400);
    expect((await open(app, 'GET', path)).status).toBe(400);
  });

  it('answers the same for an address another account holds, and the link then fails', async () => {
    const { app, deps } = build();
    await addUser('alice', { recovery_email: 'alice@example.com' });
    await addUser('bob', { recovery_email: 'bob@example.com' });
    const bob = await signIn(app, 'bob');
    // No 409 any more: the answer does not tell whether an account uses the address.
    expect(
      await bob.req('PATCH', '/api/auth/profile/recovery-email', {
        email: ' ALICE@example.com ',
        currentPassword: PASSWORD,
      }),
    ).toEqual({ status: 200, body: { ok: true } });
    expect(await activeAddress('alice')).toBe('alice@example.com');
    expect(await activeAddress('bob')).toBe('bob@example.com');
    const path = linkTo(deps, 'alice@example.com');
    const r = await open(app, 'POST', path);
    expect(r.status).toBe(409);
    expect(r.html).toContain('already the recovery email of another');
    expect(await activeAddress('alice')).toBe('alice@example.com');
    expect(await activeAddress('bob')).toBe('bob@example.com');
    // The pending address is not a claim: alice can still save her own address.
    const alice = await signIn(app, 'alice');
    expect(
      (
        await alice.req('PATCH', '/api/auth/profile/recovery-email', {
          email: 'alice@example.com',
          currentPassword: PASSWORD,
        })
      ).status,
    ).toBe(200);
  });

  it('lets two accounts wait for the same address; the first link wins', async () => {
    const { app, deps } = build();
    await addUser('alice');
    await addUser('bob');
    const alice = await signIn(app, 'alice');
    const bob = await signIn(app, 'bob');
    await alice.req('PATCH', '/api/auth/profile/recovery-email', {
      email: 'shared@example.com',
      currentPassword: PASSWORD,
    });
    const aliceLink = linkTo(deps, 'shared@example.com');
    await bob.req('PATCH', '/api/auth/profile/recovery-email', {
      email: 'shared@example.com',
      currentPassword: PASSWORD,
    });
    const bobLink = linkTo(deps, 'shared@example.com');
    expect((await open(app, 'POST', bobLink)).status).toBe(200);
    expect((await open(app, 'POST', aliceLink)).status).toBe(409);
    expect(await activeAddress('bob')).toBe('shared@example.com');
    expect(await activeAddress('alice')).toBeNull();
  });

  it('expires the link after 24 hours, and a newer request voids the older link', async () => {
    let t = Date.now();
    const { app, deps } = build(() => t);
    await addUser('alice');
    const alice = await signIn(app, 'alice');
    await alice.req('PATCH', '/api/auth/profile/recovery-email', {
      email: 'first@example.com',
      currentPassword: PASSWORD,
    });
    const first = linkTo(deps, 'first@example.com');
    await alice.req('PATCH', '/api/auth/profile/recovery-email', {
      email: 'second@example.com',
      currentPassword: PASSWORD,
    });
    const second = linkTo(deps, 'second@example.com');
    expect((await open(app, 'POST', first)).status).toBe(400);
    t += 24 * 60 * 60 * 1000 + 1;
    expect((await alice.req('GET', '/api/auth/profile/recovery-email')).body.pendingEmail).toBeNull();
    expect((await open(app, 'POST', second)).status).toBe(400);
    expect(await activeAddress('alice')).toBeNull();
  });

  it('voids a pending address when the password is reset or changed', async () => {
    const { app, deps } = build();
    const id = await addUser('alice', { recovery_email: 'alice@example.com' });
    const alice = await signIn(app, 'alice');
    await alice.req('PATCH', '/api/auth/profile/recovery-email', {
      email: 'intruder@example.com',
      currentPassword: PASSWORD,
    });
    const link = linkTo(deps, 'intruder@example.com');
    await alice.post('/api/auth/password', { currentPassword: PASSWORD, newPassword: 'password-456' });
    expect((await open(app, 'POST', link)).status).toBe(400);

    await alice.req('PATCH', '/api/auth/profile/recovery-email', {
      email: 'intruder@example.com',
      currentPassword: 'password-456',
    });
    const again = linkTo(deps, 'intruder@example.com');
    await db
      .insertInto('password_reset_tokens')
      .values({ user_id: id, token_hash: sha256('reset-token'), expires_at: new Date(Date.now() + 60_000) })
      .execute();
    expect(
      (
        await new Browser(app).post('/api/auth/reset-password', {
          token: 'reset-token',
          password: 'password-789',
        })
      ).status,
    ).toBe(200);
    expect((await open(app, 'POST', again)).status).toBe(400);
    expect(await activeAddress('alice')).toBe('alice@example.com');
  });

  it('removes the address at once, drops a pending one, and tells the old address', async () => {
    const { app, deps } = build();
    await addUser('alice', { recovery_email: 'old@example.com' });
    const alice = await signIn(app, 'alice');
    await alice.req('PATCH', '/api/auth/profile/recovery-email', {
      email: 'new@example.com',
      currentPassword: PASSWORD,
    });
    const link = linkTo(deps, 'new@example.com');
    expect(
      await alice.req('PATCH', '/api/auth/profile/recovery-email', {
        email: null,
        currentPassword: PASSWORD,
      }),
    ).toEqual({
      status: 200,
      body: { ok: true },
    });
    expect(await activeAddress('alice')).toBeNull();
    await vi.waitFor(() => expect(deps.auth.mailer.sent).toHaveLength(2));
    expect(deps.auth.mailer.sent[1]).toMatchObject({ to: 'old@example.com' });
    expect(deps.auth.mailer.sent[1]?.text).toContain('was removed');
    expect((await open(app, 'POST', link)).status).toBe(400);
  });

  it('limits the links per user, and refuses a bad token without a lookup', async () => {
    const { app, deps } = build();
    await addUser('alice');
    const alice = await signIn(app, 'alice');
    for (let i = 0; i < 5; i++) {
      const r = await alice.req('PATCH', '/api/auth/profile/recovery-email', {
        email: `a${i}@example.com`,
        currentPassword: PASSWORD,
      });
      expect(r.status).toBe(200);
    }
    const r = await alice.req('PATCH', '/api/auth/profile/recovery-email', {
      email: 'a5@example.com',
      currentPassword: PASSWORD,
    });
    expect(r).toEqual({ status: 429, body: { error: 'Too many recovery email changes. Try again later.' } });
    expect(deps.auth.mailer.sent).toHaveLength(5);
    for (const path of ['/recovery-email/confirm', '/recovery-email/confirm?token=%3Cscript%3E']) {
      const page = await open(app, 'GET', path);
      expect(page.status).toBe(400);
      expect(page.html).not.toContain('<script>');
    }
  });

  it('answers 500 and keeps nothing when the confirmation mail fails', async () => {
    const { app, deps } = build();
    await addUser('alice', { recovery_email: 'old@example.com' });
    const alice = await signIn(app, 'alice');
    deps.auth.mailer.fail = true;
    const r = await alice.req('PATCH', '/api/auth/profile/recovery-email', {
      email: 'new@example.com',
      currentPassword: PASSWORD,
    });
    expect(r.status).toBe(500);
    expect((await alice.req('GET', '/api/auth/profile/recovery-email')).body).toMatchObject({
      email: 'old@example.com',
      pendingEmail: null,
    });
  });

  it('sends nothing while SMTP_DISABLED is set: a new address is refused, removal still works', async () => {
    const { app, deps } = build();
    await addUser('alice', { recovery_email: 'old@example.com' });
    const alice = await signIn(app, 'alice');
    vi.stubEnv('SMTP_DISABLED', '1');
    const r = await alice.req('PATCH', '/api/auth/profile/recovery-email', {
      email: 'new@example.com',
      currentPassword: PASSWORD,
    });
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('smtp_disabled');
    expect(await activeAddress('alice')).toBe('old@example.com');
    expect(
      (
        await alice.req('PATCH', '/api/auth/profile/recovery-email', {
          email: null,
          currentPassword: PASSWORD,
        })
      ).status,
    ).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(deps.auth.mailer.sent).toEqual([]);
  });
});
