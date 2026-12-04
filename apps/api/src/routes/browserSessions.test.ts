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
  /** The user this "page" shows, sent as X-Plimail-User as the web app does. */
  user: string | null = null;
  constructor(ip = '198.51.100.1') {
    this.ip = ip;
  }
  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = {
      'X-Requested-With': 'Plimail',
      'Content-Type': 'application/json',
      'X-Forwarded-For': this.ip,
      ...(this.user ? { 'X-Plimail-User': this.user } : {}),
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
    if (res.status === 200 && typeof json?.user?.id === 'string' && method === 'POST')
      this.user = json.user.id;
    if (res.status === 200 && /\/(?:add|logout|logout-all)$/.test(path)) this.user = null;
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

  it('cannot sign out a session this browser does not hold, even with its handle', async () => {
    const { b, privateSid, publicSid } = await twoUsers();
    const other = new Browser('198.51.100.9');
    await user('mallory');
    await other.login('mallory');
    const theirsSid = other.activeId as string;
    expect((await b.post(`/api/auth/browser-sessions/${sessionHandle(theirsSid)}/logout`)).status).toBe(404);
    expect(await stored(theirsSid)).toBe(true);
    expect(await other.me()).toBe('mallory');
    // A handle of this browser is useless to another one.
    for (const s of await b.list()) {
      expect((await other.post(`/api/auth/browser-sessions/${s.id}/logout`)).status).toBe(404);
    }
    expect(await stored(privateSid)).toBe(true);
    expect(await stored(publicSid)).toBe(true);
    expect(await other.me()).toBe('mallory');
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

describe('security review fixes', () => {
  it('B1: locking locks every user of the browser; a sign-out on the lock screen does not open the others', async () => {
    const { b } = await twoUsers();
    expect((await b.post('/api/auth/lock')).status).toBe(200);
    expect((await b.get('/api/accounts')).status).toBe(423);
    expect((await b.post('/api/auth/logout')).status).toBe(200);
    const list = await b.list();
    expect(list.map((s) => [s.user.username, s.locked])).toEqual([['private', true]]);
    const sw = await b.post(`/api/auth/browser-sessions/${list[0]?.id}/switch`);
    expect(sw.body).toMatchObject({ locked: true });
    // Landed on private's own lock screen: nothing but the lock routes.
    expect((await b.get('/api/accounts')).status).toBe(423);
    expect((await b.get('/api/auth/me')).body.user).toMatchObject({ username: 'private', locked: true });
    expect((await b.req('PATCH', '/api/auth/profile/recovery-email', { email: null })).status).toBe(423);
  });

  it('B2: five wrong PINs end every session of the browser', async () => {
    const { b, privateSid, publicSid } = await twoUsers();
    await t.pool.query("UPDATE users SET lock_pin_hash = $1 WHERE username = 'public'", [
      await hashPassword('1234', 4),
    ]);
    await b.post('/api/auth/lock');
    let last: { status: number; body: { signedOut?: boolean; attemptsLeft?: number } } = {
      status: 0,
      body: {},
    };
    const left: (number | undefined)[] = [];
    for (let i = 0; i < 5; i++) {
      last = await b.post('/api/auth/unlock', { pin: '0000' });
      left.push(last.body.attemptsLeft);
    }
    // Each wrong PIN says how many tries remain; the fifth closes the sessions instead.
    expect(left).toEqual([4, 3, 2, 1, undefined]);
    expect(last.body.signedOut).toBe(true);
    expect(await stored(publicSid)).toBe(false);
    expect(await stored(privateSid)).toBe(false);
    expect(b.cookies.has(BUNDLE_COOKIE)).toBe(false);
    expect(await b.list()).toEqual([]);
  });

  it('B3: no re-authentication grace survives a switch (recovery email needs the password)', async () => {
    const { b } = await twoUsers();
    await t.pool.query("UPDATE users SET recovery_email = 'private@example.com' WHERE username = 'private'");
    const target = (await b.list()).find((s) => !s.active);
    await b.post(`/api/auth/browser-sessions/${target?.id}/switch`);
    const r = await b.req('PATCH', '/api/auth/profile/recovery-email', { email: null });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('reauth_required');
    // The user switched away from (signed in moments ago) lost it too, should a stale cookie bring it back.
    const rows = await t.pool.query("SELECT data FROM sessions WHERE data->>'username' = 'public'");
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0].data.reauthAt).toBeUndefined();
  });

  it('B3: parking a user (add) drops its grace, so a stale cookie putting it back asks for the password', async () => {
    await user('private');
    await t.pool.query("UPDATE users SET recovery_email = 'private@example.com' WHERE username = 'private'");
    const b = new Browser();
    await b.login('private');
    const sid = b.activeId as string;
    const cookie = b.cookies.get(SESSION_COOKIE) as string;
    const me = b.user;
    await b.post('/api/auth/browser-sessions/add');
    b.cookies.set(SESSION_COOKIE, cookie);
    b.user = me;
    expect(await stored(sid)).toBe(true);
    const r = await b.req('PATCH', '/api/auth/profile/recovery-email', { email: null });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('reauth_required');
  });

  it('5: logs the switch, the parking and the sign-out of another user in auth_events', async () => {
    const { b } = await twoUsers();
    const target = (await b.list()).find((s) => !s.active);
    await b.post(`/api/auth/browser-sessions/${target?.id}/switch`);
    const parked = (await b.list()).find((s) => !s.active);
    await b.post(`/api/auth/browser-sessions/${parked?.id}/logout`);
    await backgroundIdle();
    const rows = await t.pool.query(
      `SELECT event_type, username, actor_username FROM auth_events
       WHERE event_type LIKE 'session_%' ORDER BY id`,
    );
    expect(rows.rows).toEqual([
      { event_type: 'session_parked', username: 'private', actor_username: null },
      { event_type: 'session_switch', username: 'private', actor_username: 'public' },
      { event_type: 'session_logout_other', username: 'public', actor_username: 'private' },
    ]);
  });

  it('7: a sixth user signed in on /login over the others evicts (and ends) the oldest one', async () => {
    const b = new Browser();
    const sids: string[] = [];
    for (let i = 0; i < MAX_BROWSER_SESSIONS; i++) {
      await user(`u${i}`);
      await b.login(`u${i}`);
      sids.push(b.activeId as string);
      if (i < MAX_BROWSER_SESSIONS - 1) await b.post('/api/auth/browser-sessions/add');
    }
    await b.list();
    await user('extra');
    await b.login('extra');
    const list = await b.list();
    expect(list).toHaveLength(MAX_BROWSER_SESSIONS);
    expect(list[0]?.user.username).toBe('extra');
    const gone = sids.filter((_, i) => !list.some((s) => s.user.username === `u${i}`));
    expect(gone).toHaveLength(1);
    expect(await stored(gone[0] as string)).toBe(false);
    expect(closed).toContain(gone[0]);
  });

  it('4: on a browser with several users, a change without X-Plimail-User is refused', async () => {
    const { b } = await twoUsers();
    const r = await b.req('PATCH', '/api/auth/preferences', { theme: 'dark' }, { 'X-Plimail-User': '' });
    expect(r.status).toBe(428);
    expect(r.body.code).toBe('user_required');
    expect((await b.get('/api/auth/me', { 'X-Plimail-User': '' })).status).toBe(200);
    expect((await b.req('PATCH', '/api/auth/preferences', { theme: 'dark' })).status).toBe(200);
    // A single-user browser (no bundle cookie) is not asked.
    await user('solo');
    const one = new Browser('198.51.100.7');
    await one.login('solo');
    expect(
      (await one.req('PATCH', '/api/auth/preferences', { theme: 'dark' }, { 'X-Plimail-User': '' })).status,
    ).toBe(200);
  });
});
