// Who can still get in, and who can be kept out: a reset or an administrator ends every way in, the lock PIN is
// tried a few times per session, and wrong passwords typed by strangers do not lock the owner out.
import { createHash } from 'node:crypto';
import { createLogger, type Database } from '@plimail/core';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pruneExpiredCodes } from '../auth/expiredCodes.ts';
import { hashPassword } from '../auth/password.ts';
import { backgroundIdle } from '../background.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestAuthServices, createTestDeps, jsonOf, type TestDeps } from '../testing.ts';
import { PgUserDirectory } from '../users.ts';

const PASSWORD = 'password-123';
const HOME = '198.51.100.7';
const MINUTE = 60_000;

let testDb: TestDb;
let db: Database;
let hash: string;
let pinHash: string;
let now: number;

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  // The cheapest bcrypt: a comparison costs what the stored hash says, and these tests count over a hundred of them.
  // At the real cost they took longer than a test may on a loaded machine.
  hash = await hashPassword(PASSWORD, 4);
  pinHash = await hashPassword('4821', 4);
});
afterAll(async () => {
  await testDb?.close();
});
beforeEach(async () => {
  now = Date.now();
  await sql`TRUNCATE users, system_settings, auth_events, sessions, invites CASCADE`.execute(db);
});
afterEach(() => backgroundIdle());

function build() {
  const deps = createTestDeps({ appUrl: 'https://mail.example.com' }, db) as TestDeps;
  (deps as { users: unknown }).users = new PgUserDirectory(db, createLogger({ logLevel: 'silent' }));
  deps.auth = createTestAuthServices(() => now);
  return { app: createTestApp(deps).app, deps };
}
type App = ReturnType<typeof build>['app'];

class Client {
  readonly cookies = new Map<string, string>();
  bearer: string | null = null;
  readonly app: App;
  readonly ip: string;
  constructor(app: App, ip = HOME) {
    this.app = app;
    this.ip = ip;
  }
  async req(method: string, path: string, body?: unknown) {
    const headers: Record<string, string> = {
      'X-Requested-With': 'Plimail',
      'Content-Type': 'application/json',
      'X-Forwarded-For': this.ip,
    };
    if (this.bearer) headers.Authorization = `Bearer ${this.bearer}`;
    else if (this.cookies.size) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await this.app.request(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) {
      const pair = c.split(';')[0] as string;
      const eq = pair.indexOf('=');
      this.cookies.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
    return { status: res.status, body: await jsonOf(res), retry: Number(res.headers.get('retry-after')) };
  }
  post = (path: string, body: unknown = {}) => this.req('POST', path, body);
  login = (username: string, password = PASSWORD) => this.post('/api/auth/login', { username, password });
  device = (username: string, password = PASSWORD) =>
    this.post('/api/auth/device-login', { username, password, deviceName: 'phone', platform: 'ios' });
}

async function addUser(username: string, set: Record<string, unknown> = {}) {
  const row = await db
    .insertInto('users')
    .values({ username, password_hash: hash, ...set } as never)
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

async function signedIn(app: App, username: string, ip = HOME) {
  const c = new Client(app, ip);
  expect((await c.login(username)).status).toBe(200);
  // The sign-in is in the log, where a known address is read.
  await backgroundIdle();
  return c;
}

const count = async (table: string, id: string) =>
  Number(
    (
      await sql<{ n: string }>`SELECT count(*) AS n FROM ${sql.table(table)} WHERE user_id = ${id}`.execute(
        db,
      )
    ).rows[0]?.n,
  );
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

async function addWaysIn(id: string) {
  await sql`INSERT INTO passkeys (user_id, credential_id, public_key, counter, transports, device_type, backed_up, aaguid, name)
    VALUES (${id}, 'cred', ${Buffer.from('k')}, 0, '[]'::jsonb, 'singleDevice', false, '00000000-0000-0000-0000-000000000000', 'x')`.execute(
    db,
  );
  await db
    .insertInto('trusted_devices')
    .values({ user_id: id, token_hash: sha256('trusted'), expires_at: new Date(now + 86_400_000) })
    .execute();
}

/** Strangers at `n` addresses type ten wrong passwords each: the account-wide limit is well passed. */
async function strangers(app: App, username: string, n = 4) {
  for (let a = 0; a < n; a++) {
    const c = new Client(app, `203.0.113.${a + 1}`);
    for (let i = 0; i < 10; i++) await c.login(username, 'wrong');
  }
}

describe('every way in ends', () => {
  it('with a password reset, and the person is told', async () => {
    const { app, deps } = build();
    const id = await addUser('alice', { recovery_email: 'alice@example.com' });
    const browser = await signedIn(app, 'alice');
    const phone = new Client(app);
    phone.bearer = (await phone.device('alice')).body.token;
    expect((await phone.req('GET', '/api/auth/me')).status).toBe(200);
    await addWaysIn(id);
    await sql`INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
      VALUES (${id}, ${sha256('tok')}, NOW() + interval '1 hour')`.execute(db);

    const r = await new Client(app).post('/api/auth/reset-password', {
      token: 'tok',
      password: 'new-password-1',
    });
    expect(r.status).toBe(200);
    expect(await count('passkeys', id)).toBe(0);
    expect(await count('trusted_devices', id)).toBe(0);
    expect((await browser.req('GET', '/api/auth/me')).status).toBe(401);
    expect((await phone.req('GET', '/api/auth/me')).status).toBe(401);
    await backgroundIdle();
    expect(deps.auth.mailer.sent).toHaveLength(1);
    expect(deps.auth.mailer.sent[0]).toMatchObject({ to: 'alice@example.com' });
    expect(deps.auth.mailer.sent[0]?.text).toMatch(/passkeys/);
  });

  it.each([
    ['signing the person out everywhere', 'sessions/revoke', {}],
    ['setting a new password', 'password', { password: 'new-password-1' }],
  ])('with an administrator %s', async (_, path, body) => {
    const { app, deps } = build();
    const id = await addUser('alice', { recovery_email: 'alice@example.com' });
    await addUser('root', { is_admin: true });
    await addWaysIn(id);
    const admin = await signedIn(app, 'root');
    expect((await admin.post('/api/admin/backup/confirm', { password: PASSWORD })).status).toBe(200);
    expect((await admin.post(`/api/admin/users/${id}/${path}`, body)).status).toBe(200);
    expect(await count('passkeys', id)).toBe(0);
    expect(await count('trusted_devices', id)).toBe(0);
    await backgroundIdle();
    expect(deps.auth.mailer.sent.map((m) => m.to)).toEqual(['alice@example.com']);
  });

  it('but the passkeys stay when the person changes a password they know', async () => {
    const { app } = build();
    const id = await addUser('alice');
    await addWaysIn(id);
    const c = await signedIn(app, 'alice');
    const r = await c.post('/api/auth/password', {
      currentPassword: PASSWORD,
      newPassword: 'new-password-1',
    });
    expect(r.status).toBe(200);
    expect(await count('passkeys', id)).toBe(1);
    expect(await count('trusted_devices', id)).toBe(0);
  });
});

describe('the lock PIN', () => {
  const guess = (c: Client, currentPin: string) => c.req('DELETE', '/api/auth/lock-pin', { currentPin });

  it('is refused after five wrong ones, the right one too, on this session only', async () => {
    const { app } = build();
    await addUser('alice', { lock_pin_hash: pinHash });
    const other = await signedIn(app, 'alice');
    const mine = await signedIn(app, 'alice');
    for (let i = 0; i < 5; i++) expect((await guess(other, `000${i}`)).status).toBe(403);
    expect(await guess(other, '4821')).toMatchObject({ status: 429, body: { code: 'rate_limited' } });
    expect((await other.post('/api/auth/lock-pin', { pin: '1111', currentPin: '4821' })).status).toBe(429);
    // The other sessions of the account lose nothing: the PIN unlocks, a mistake is one mistake.
    await mine.post('/api/auth/lock');
    expect(await mine.post('/api/auth/unlock', { pin: '0000' })).toMatchObject({
      status: 401,
      body: { attemptsLeft: 4 },
    });
    expect((await mine.post('/api/auth/unlock', { pin: '4821' })).status).toBe(200);
    expect((await guess(mine, '4821')).status).toBe(200);
  });

  it('counts tries sent together', async () => {
    const { app } = build();
    await addUser('alice', { lock_pin_hash: pinHash });
    const c = await signedIn(app, 'alice');
    const all = await Promise.all(Array.from({ length: 12 }, (_, i) => guess(c, String(1000 + i))));
    expect(all.filter((r) => r.status === 403)).toHaveLength(5);
    expect(all.filter((r) => r.status === 429)).toHaveLength(7);
  });

  it('gives fifteen tries a day', async () => {
    const { app } = build();
    await addUser('alice', { lock_pin_hash: pinHash });
    const c = await signedIn(app, 'alice');
    let compared = 0;
    for (let round = 0; round < 6; round++) {
      for (let i = 0; i < 5; i++) if ((await guess(c, '0000')).status === 403) compared++;
      now += 16 * MINUTE;
    }
    expect(compared).toBe(15);
  });

  it('still signs out at the fifth wrong one of the lock screen', async () => {
    const { app } = build();
    await addUser('alice', { lock_pin_hash: pinHash });
    const c = await signedIn(app, 'alice');
    await c.post('/api/auth/lock');
    for (let left = 4; left > 0; left--) {
      expect((await c.post('/api/auth/unlock', { pin: '0000' })).body.attemptsLeft).toBe(left);
    }
    expect((await c.post('/api/auth/unlock', { pin: '0000' })).body.signedOut).toBe(true);
    expect((await c.req('GET', '/api/auth/me')).status).toBe(401);
  });
});

describe('wrong passwords typed by strangers', () => {
  it('hold back nothing of the owner at a known address: web, app, password change', async () => {
    const { app } = build();
    await addUser('alice');
    const open = await signedIn(app, 'alice');
    await strangers(app, 'alice');
    expect((await new Client(app).login('alice')).status).toBe(200);
    expect((await new Client(app).device('alice')).status).toBe(200);
    const change = { currentPassword: PASSWORD, newPassword: 'new-password-1' };
    expect((await open.post('/api/auth/password', change)).status).toBe(200);
  });

  it('know an IPv6 address by its network', async () => {
    const { app } = build();
    await addUser('alice');
    await signedIn(app, 'alice', '2001:db8:1:2::1');
    await strangers(app, 'alice');
    expect((await new Client(app, '2001:db8:1:2:aaaa::9').login('alice')).status).toBe(200);
  });

  it('hold back no browser the account trusts, even at the address they come from', async () => {
    const { app } = build();
    const id = await addUser('alice');
    await addWaysIn(id);
    const stranger = new Client(app, HOME);
    for (let i = 0; i < 12; i++) await stranger.login('alice', 'wrong');
    expect((await new Client(app, HOME).login('alice')).status).toBe(429);
    const known = new Client(app, HOME);
    known.cookies.set('mf_td', 'trusted');
    expect((await known.login('alice')).status).toBe(200);
    // Its budget is its own, not an open door; and it is worth nothing for another account.
    await addUser('bob');
    const other = new Client(app, HOME);
    other.cookies.set('mf_td', 'trusted');
    expect((await other.login('bob')).status).toBe(429);
    let compared = 0;
    for (let i = 0; i < 20; i++) if ((await known.login('alice', 'wrong')).status === 401) compared++;
    expect(compared).toBeLessThanOrEqual(10);
  });

  it('slow a new place down, a minute at most when it is alone, instead of refusing it for the hour', async () => {
    const { app } = build();
    await addUser('alice');
    await strangers(app, 'alice');
    const away = new Client(app, '192.0.2.50');
    // Someone took the turn of this minute.
    await new Client(app, '203.0.113.99').login('alice', 'wrong');
    const wait = await away.login('alice');
    expect(wait.status).toBe(429);
    expect(wait.retry).toBeLessThanOrEqual(60);
    now += MINUTE;
    expect((await away.login('alice')).status).toBe(200);
  });

  it('are still few: many addresses together get 30 an hour, then one a minute', async () => {
    const { app } = build();
    await addUser('alice');
    let compared = 0;
    for (let minute = 0; minute < 30; minute++) {
      for (let a = 0; a < 6; a++) {
        const r = await new Client(app, `203.0.${minute}.${a + 1}`).login('alice', 'wrong');
        if (r.status === 401) compared++;
      }
      now += MINUTE;
    }
    // 30 in the first five minutes, then the 25 minutes left.
    expect(compared).toBe(55);
  });

  it('are limited for someone signed in too, session by session', async () => {
    const { app } = build();
    await addUser('alice');
    const a = await signedIn(app, 'alice');
    const b = await signedIn(app, 'alice');
    const change = (c: Client, currentPassword: string) =>
      c.post('/api/auth/password', { currentPassword, newPassword: 'new-password-1' });
    for (let i = 0; i < 10; i++) expect((await change(a, 'wrong')).status).toBe(403);
    expect((await change(a, PASSWORD)).status).toBe(429);
    expect((await change(b, PASSWORD)).status).toBe(200);
  });
});

describe('mailed links and codes', () => {
  const ask = (app: App, ip: string) =>
    new Client(app, ip).post('/api/auth/forgot-password', { email: 'alice@example.com' });

  it('sends three reset links an hour to one account, silently, and the last one stays good', async () => {
    const { app, deps } = build();
    await addUser('alice', { recovery_email: 'alice@example.com' });
    for (let i = 0; i < 6; i++) {
      expect(await ask(app, `203.0.113.${i + 1}`)).toMatchObject({ status: 200, body: { ok: true } });
      await backgroundIdle();
    }
    expect(deps.auth.mailer.sent).toHaveLength(3);
    const token = /reset_token=([0-9a-f]+)/.exec(deps.auth.mailer.sent.at(-1)?.text ?? '')?.[1];
    const r = await new Client(app).post('/api/auth/reset-password', { token, password: 'new-password-1' });
    expect(r.status).toBe(200);
    now += 61 * MINUTE;
    await ask(app, HOME);
    await backgroundIdle();
    expect(deps.auth.mailer.sent.filter((m) => m.subject === 'Reset your Plimail password')).toHaveLength(4);
  });

  it('are deleted a day after their end, used or not, and not before', async () => {
    const ids = { old: await addUser('old'), recent: await addUser('recent') };
    for (const [name, id] of Object.entries(ids)) {
      const end = new Date(now - (name === 'old' ? 25 : 23) * 60 * MINUTE).toISOString();
      await sql`INSERT INTO email_otp_tokens (user_id, code_hash, expires_at, used_at) VALUES (${id}, ${name}, ${end}::timestamptz, now())`.execute(
        db,
      );
      await sql`INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES (${id}, ${name}, ${end}::timestamptz)`.execute(
        db,
      );
      await sql`INSERT INTO recovery_email_changes (user_id, email, token_hash, expires_at) VALUES (${id}, 'x@example.com', ${name}, ${end}::timestamptz)`.execute(
        db,
      );
    }
    await pruneExpiredCodes(db, now);
    for (const table of ['email_otp_tokens', 'password_reset_tokens', 'recovery_email_changes'])
      expect([await count(table, ids.old), await count(table, ids.recent)], table).toEqual([0, 1]);
  });

  it('deletes an invitation 30 days after it expired, used or not, and not before', async () => {
    const admin = await addUser('inviter');
    const invite = (email: string, days: number, used: boolean) =>
      sql`INSERT INTO invites (created_by, email, token, expires_at, used_at) VALUES (${admin}, ${email}, ${email},
        ${new Date(now - days * 24 * 60 * MINUTE).toISOString()}::timestamptz, ${used ? new Date(now) : null})`.execute(
        db,
      );
    await invite('old-used@x.test', 31, true);
    await invite('old@x.test', 31, false);
    await invite('recent@x.test', 29, true);
    await invite('pending@x.test', -5, false);
    await pruneExpiredCodes(db, now);
    const left = await db
      .selectFrom('invites')
      .select('email')
      .where('email', 'like', '%@x.test')
      .orderBy('email')
      .execute();
    expect(left.map((r) => r.email)).toEqual(['pending@x.test', 'recent@x.test']);
  });
});
