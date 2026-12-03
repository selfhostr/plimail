// Several users signed in on one browser (specs/api/auth.md#browser-sessions), on the real schema (PGlite,
// or the lab Postgres with PLIMAIL_TEST_DATABASE_URL), the sessions in PgSessionStore.
import { createLogger } from '@plimail/core';
import { sql } from 'kysely';
import { generate } from 'otplib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashPassword } from '../auth/password.ts';
import { encryptTotpSecret, newTotpSecret } from '../auth/totp.ts';
import { backgroundIdle } from '../background.ts';
import { PgSessionStore } from '../pgSessionStore.ts';
import { BUNDLE_COOKIE, SESSION_COOKIE, unsignSessionId } from '../session.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, type TestDeps } from '../testing.ts';
import { PgUserDirectory } from '../users.ts';
import { sessionHandle } from './authSessions.ts';
import { MAX_BROWSER_SESSIONS } from './browserSessions.ts';

const PASSWORD = 'password-123';

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let closed: string[];

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});
afterEach(async () => {
  await backgroundIdle();
});
beforeEach(async () => {
  await sql`TRUNCATE users, system_settings, auth_events, sessions, push_subscriptions CASCADE`.execute(t.db);
  deps = createTestDeps({ appUrl: 'https://mail.example.com' }, t.db);
  const log = createLogger({ logLevel: 'silent' });
  (deps as { sessions: unknown }).sessions = new PgSessionStore(t.db);
  (deps as { users: unknown }).users = new PgUserDirectory(t.db, log);
  closed = [];
  deps.hub.closeSession = (id) => void closed.push(id);
  ({ app } = createTestApp(deps));
});

/** A browser: one cookie jar (paths ignored, every cookie of this API is `Path=/`). */
class Browser {
  readonly cookies = new Map<string, string>();
  readonly ip: string;
  constructor(ip = '198.51.100.1') {
    this.ip = ip;
  }
  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = {
      'X-Requested-With': 'Plimail',
      'Content-Type': 'application/json',
      'X-Forwarded-For': this.ip,
      ...headers,
    };
    if (this.cookies.size) h.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await app.request(path, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair = ''] = c.split(';');
      const eq = pair.indexOf('=');
      const [k, v] = [pair.slice(0, eq), pair.slice(eq + 1)];
      if (v === '' || /Expires=Thu, 01 Jan 1970/.test(c)) this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
    // biome-ignore lint/suspicious/noExplicitAny: read loosely
    const json: any = res.headers.get('content-type')?.includes('json') ? await jsonOf(res) : null;
    return { status: res.status, body: json, setCookies: res.headers.getSetCookie() };
  }
  get = (path: string, headers?: Record<string, string>) => this.req('GET', path, undefined, headers);
  post = (path: string, body: unknown = {}, headers?: Record<string, string>) =>
    this.req('POST', path, body, headers);
  /** The session id `connect.sid` carries now. */
  get activeId(): string | null {
    const v = this.cookies.get(SESSION_COOKIE);
    return v ? unsignSessionId(decodeURIComponent(v), deps.config.sessionSecret) : null;
  }
  async login(username: string) {
    const r = await this.post('/api/auth/login', { username, password: PASSWORD });
    expect(r.status).toBe(200);
    return r;
  }
  async list() {
    const r = await this.get('/api/auth/browser-sessions');
    expect(r.status).toBe(200);
    return r.body.sessions as Array<{
      id: string;
      active: boolean;
      locked: boolean;
      user: { username: string };
    }>;
  }
  async me(): Promise<string | null> {
    const r = await this.get('/api/auth/me');
    return r.status === 200 ? r.body.user.username : null;
  }
}

async function user(username: string): Promise<string> {
  const r = await t.pool.query('INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id', [
    username,
    await hashPassword(PASSWORD, 4),
  ]);
  return r.rows[0].id as string;
}

const stored = async (id: string | null) => (id ? !!(await deps.sessions.get(id)) : false);

/** `private` signed in, then `public` added: the browser holds both, `public` active. */
async function twoUsers() {
  await user('private');
  await user('public');
  const b = new Browser();
  await b.login('private');
  const privateSid = b.activeId;
  expect((await b.post('/api/auth/browser-sessions/add')).status).toBe(200);
  expect(b.activeId).toBeNull();
  expect(b.cookies.has(BUNDLE_COOKIE)).toBe(true);
  expect(await b.me()).toBeNull();
  await b.login('public');
  return { b, privateSid: privateSid as string, publicSid: b.activeId as string };
}

describe('adding a user and switching', () => {
  it('keeps both users signed in and binds every request to the active one only', async () => {
    const { b, privateSid, publicSid } = await twoUsers();
    expect(privateSid).not.toBe(publicSid);
    expect(await stored(privateSid)).toBe(true);
    expect(await b.me()).toBe('public');

    const list = await b.list();
    expect(list.map((s) => [s.user.username, s.active])).toEqual([
      ['public', true],
      ['private', false],
    ]);
    // Handles, never session ids.
    expect(list[1]?.id).toBe(sessionHandle(privateSid));
    expect(JSON.stringify(list)).not.toContain(privateSid);

    const sw = await b.post(`/api/auth/browser-sessions/${list[1]?.id}/switch`);
    expect(sw.status).toBe(200);
    expect(sw.body).toMatchObject({ user: { username: 'private' }, locked: false });
    expect(b.activeId).toBe(privateSid);
    expect(await b.me()).toBe('private');
    // The user switched away from stays signed in, and back again.
    expect(await stored(publicSid)).toBe(true);
    const back = (await b.list()).find((s) => s.user.username === 'public');
    expect((await b.post(`/api/auth/browser-sessions/${back?.id}/switch`)).status).toBe(200);
    expect(await b.me()).toBe('public');
  });

  it('needs X-Requested-With to switch (CSRF)', async () => {
    const { b } = await twoUsers();
    const target = (await b.list()).find((s) => !s.active);
    const r = await b.req('POST', `/api/auth/browser-sessions/${target?.id}/switch`, undefined, {
      'X-Requested-With': '',
    });
    expect(r.status).toBe(403);
    expect(await b.me()).toBe('public');
  });

  it('cannot switch to a session this browser does not hold, even with its handle', async () => {
    const { b } = await twoUsers();
    const other = new Browser('198.51.100.9');
    await user('mallory');
    await other.login('mallory');
    const theirs = sessionHandle(other.activeId as string);
    expect((await b.post(`/api/auth/browser-sessions/${theirs}/switch`)).status).toBe(404);
    // A handle of this browser is useless to another one.
    const mine = (await b.list()).find((s) => !s.active)?.id;
    expect((await other.post(`/api/auth/browser-sessions/${mine}/switch`)).status).toBe(404);
    expect(await other.me()).toBe('mallory');
    expect((await b.post('/api/auth/browser-sessions/not-a-handle/switch')).status).toBe(404);
  });

  it('refuses a forged bundle entry', async () => {
    const { b, privateSid } = await twoUsers();
    b.cookies.set(BUNDLE_COOKIE, encodeURIComponent(`s:${privateSid}.forged`));
    expect((await b.list()).map((s) => s.user.username)).toEqual(['public']);
  });

  it('drops a parked session revoked meanwhile (password change elsewhere)', async () => {
    const { b } = await twoUsers();
    const privateId = (await t.pool.query("SELECT id FROM users WHERE username = 'private'")).rows[0].id;
    await t.pool.query('INSERT INTO user_session_epochs (user_id, epoch) VALUES ($1, 1)', [privateId]);
    expect((await b.list()).map((s) => s.user.username)).toEqual(['public']);
    // Only the active one left: the bundle cookie goes, the browser is back to one session.
    expect(b.cookies.has(BUNDLE_COOKIE)).toBe(false);
  });

  it('refuses a switch while the active session is locked', async () => {
    const { b } = await twoUsers();
    const target = (await b.list()).find((s) => !s.active);
    expect((await b.post('/api/auth/lock')).status).toBe(200);
    expect((await b.post(`/api/auth/browser-sessions/${target?.id}/switch`)).status).toBe(423);
  });

  it(`allows at most ${MAX_BROWSER_SESSIONS} users`, async () => {
    const b = new Browser();
    for (let i = 0; i < MAX_BROWSER_SESSIONS; i++) {
      await user(`u${i}`);
      await b.login(`u${i}`);
      if (i < MAX_BROWSER_SESSIONS - 1)
        expect((await b.post('/api/auth/browser-sessions/add')).status).toBe(200);
    }
    expect(await b.list()).toHaveLength(MAX_BROWSER_SESSIONS);
    const full = await b.post('/api/auth/browser-sessions/add');
    expect(full.status).toBe(409);
    expect(await b.me()).toBe(`u${MAX_BROWSER_SESSIONS - 1}`);
  });

  it('keeps one session per user: signing in again as a parked user ends the older one', async () => {
    const { b, privateSid } = await twoUsers();
    expect((await b.post('/api/auth/browser-sessions/add')).status).toBe(200);
    await b.login('private');
    const list = await b.list();
    expect(list.map((s) => s.user.username).sort()).toEqual(['private', 'public']);
    expect(await stored(privateSid)).toBe(false);
  });

  it('runs the second factor of the added user, and cancelling it returns to the first user', async () => {
    await user('private');
    const pubId = await user('public');
    const secret = newTotpSecret();
    await t.pool.query('UPDATE users SET totp_enabled = true, totp_secret = $2 WHERE id = $1', [
      pubId,
      encryptTotpSecret(secret, deps.config.encryptionKey),
    ]);
    const b = new Browser();
    await b.login('private');
    const privateSid = b.activeId;
    await b.post('/api/auth/browser-sessions/add');

    const step = await b.login('public');
    expect(step.body).toMatchObject({ requiresTOTP: true });
    const pendingSid = b.activeId;
    // Half signed in: not a user of the browser, and no access.
    expect((await b.list()).map((s) => [s.user.username, s.active])).toEqual([['private', false]]);
    expect(await b.me()).toBeNull();

    // Cancel: back to `private`; the pending sign-in is ended.
    const target = (await b.list())[0]?.id;
    expect((await b.post(`/api/auth/browser-sessions/${target}/switch`)).status).toBe(200);
    expect(b.activeId).toBe(privateSid);
    expect(await stored(pendingSid)).toBe(false);

    // Again, to the end this time.
    await b.post('/api/auth/browser-sessions/add');
    await b.login('public');
    const code = await generate({ secret });
    const done = await b.post('/api/auth/2fa/challenge', { code });
    expect(done.status).toBe(200);
    expect((await b.list()).map((s) => [s.user.username, s.active])).toEqual([
      ['public', true],
      ['private', false],
    ]);
  });
});

describe('signing out', () => {
  it('auth.logout ends the active user only; the other stays and can be switched to', async () => {
    const { b, privateSid, publicSid } = await twoUsers();
    expect((await b.post('/api/auth/logout')).status).toBe(200);
    expect(await stored(publicSid)).toBe(false);
    expect(closed).toContain(publicSid);
    expect(await stored(privateSid)).toBe(true);
    const list = await b.list();
    expect(list.map((s) => [s.user.username, s.active])).toEqual([['private', false]]);
    expect((await b.post(`/api/auth/browser-sessions/${list[0]?.id}/switch`)).status).toBe(200);
    expect(await b.me()).toBe('private');
  });

  it('signs one parked user out, the active one untouched', async () => {
    const { b, privateSid, publicSid } = await twoUsers();
    const parked = (await b.list()).find((s) => !s.active);
    const r = await b.post(`/api/auth/browser-sessions/${parked?.id}/logout`);
    expect(r.body).toEqual({ ok: true, wasActive: false });
    expect(await stored(privateSid)).toBe(false);
    expect(closed).toEqual([privateSid]);
    expect(await b.me()).toBe('public');
    expect(await stored(publicSid)).toBe(true);
    expect((await b.list()).map((s) => s.user.username)).toEqual(['public']);
  });

  it('signs the active user out by handle, the parked one stays', async () => {
    const { b, privateSid, publicSid } = await twoUsers();
    const r = await b.post(`/api/auth/browser-sessions/${sessionHandle(publicSid)}/logout`);
    expect(r.body).toEqual({ ok: true, wasActive: true });
    expect(await stored(publicSid)).toBe(false);
    expect(b.activeId).toBeNull();
    expect(await stored(privateSid)).toBe(true);
  });

  it('logout-all ends every session of the browser and clears both cookies', async () => {
    const { b, privateSid, publicSid } = await twoUsers();
    const r = await b.post('/api/auth/browser-sessions/logout-all');
    expect(r.body).toEqual({ ok: true, count: 2 });
    expect(await stored(privateSid)).toBe(false);
    expect(await stored(publicSid)).toBe(false);
    expect(b.cookies.has(SESSION_COOKIE)).toBe(false);
    expect(b.cookies.has(BUNDLE_COOKIE)).toBe(false);
    expect(closed.sort()).toEqual([privateSid, publicSid].sort());
    expect(await b.list()).toEqual([]);
  });
});

describe('binding to one user', () => {
  it('refuses a request made for another user than the active one (switched in another tab)', async () => {
    const { b } = await twoUsers();
    const ids = Object.fromEntries((await b.list()).map((s) => [s.user.username, s]));
    const privateUser = (await t.pool.query("SELECT id FROM users WHERE username = 'private'")).rows[0].id;
    const publicUser = (await t.pool.query("SELECT id FROM users WHERE username = 'public'")).rows[0].id;
    const stale = await b.get('/api/auth/me', { 'X-Plimail-User': privateUser });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'user_switched' });
    // A stale tab cannot sign out the user it does not show either.
    expect((await b.post('/api/auth/logout', {}, { 'X-Plimail-User': privateUser })).status).toBe(409);
    expect(await b.me()).toBe('public');
    expect((await b.get('/api/auth/me', { 'X-Plimail-User': publicUser })).status).toBe(200);
    expect(ids.private).toBeDefined();
  });
});

describe('legacy single session', () => {
  it('sets no bundle cookie for one user and a sign-in as someone else still ends the old session', async () => {
    await user('ann');
    await user('bob');
    const b = new Browser();
    const login = await b.login('ann');
    expect(login.setCookies.some((c) => c.startsWith(`${BUNDLE_COOKIE}=`))).toBe(false);
    const annSid = b.activeId;
    expect((await b.list()).map((s) => s.user.username)).toEqual(['ann']);
    expect(b.cookies.has(BUNDLE_COOKIE)).toBe(false);
    await b.login('bob');
    expect(await stored(annSid)).toBe(false);
  });

  it('a sign-in over a bundled session keeps it signed in (another user added on the login page)', async () => {
    const { b, privateSid, publicSid } = await twoUsers();
    await user('third');
    // The login page reached without `add` (a stale cookie put `public` back): `public` is in the bundle once
    // listed, so a sign-in over it does not end it.
    await b.list();
    await b.login('third');
    expect(await stored(publicSid)).toBe(true);
    expect(await stored(privateSid)).toBe(true);
    expect((await b.list()).map((s) => s.user.username)).toEqual(['third', 'public', 'private']);
  });
});
