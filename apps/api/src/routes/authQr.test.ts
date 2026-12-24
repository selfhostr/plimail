// QR sign-in on the real schema (PGlite, or the lab Postgres with PLIMAIL_TEST_DATABASE_URL), both flows:
// A pairs a phone from a signed-in browser, B signs a browser in from a signed-in device. Replay, expiry, a
// request decided by another user or session, a wrong verifier (a captured QR is useless without it), attempt
// limits, the lock, the lock PIN, the policy, epoch revocation and the long-poll / WebSocket delivery.
import { createHash, randomBytes } from 'node:crypto';
import { createLogger } from '@plimail/core';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashPassword, PIN_COST } from '../auth/password.ts';
import { bumpSessionEpoch } from '../auth/sessionEpoch.ts';
import { backgroundIdle } from '../background.ts';
import { PgSessionStore } from '../pgSessionStore.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';
import { PgUserDirectory } from '../users.ts';

const JSON_TYPE = { 'Content-Type': 'application/json' };
const XRW = { 'X-Requested-With': 'Plimail' };
const PASSWORD = 'password-123';
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let clock: number;
let sent: Array<{ userId: string; event: Record<string, unknown> }>;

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
  await sql`TRUNCATE users, system_settings, auth_events, sessions, device_tokens, user_notifications CASCADE`.execute(
    t.db,
  );
  deps = createTestDeps({}, t.db);
  (deps as { sessions: unknown }).sessions = new PgSessionStore(t.db);
  (deps as { users: unknown }).users = new PgUserDirectory(t.db, createLogger({ logLevel: 'silent' }));
  clock = Date.now();
  (deps.auth as { now: () => number }).now = () => clock;
  sent = [];
  deps.hub.send = (userId, event) => {
    sent.push({ userId, event: event as Record<string, unknown> });
  };
  ({ app } = createTestApp(deps));
});

async function user(name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const row = await t.db
    .insertInto('users')
    .values({ username: name, password_hash: await hashPassword(PASSWORD), ...extra })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/** A signed-in browser session of the user. */
const browser = (userId: string, username: string, reauthAt: number | null = clock) =>
  loginCookie(deps, {
    userId,
    username,
    isAdmin: false,
    sessionEpoch: 0,
    ...(reauthAt === null ? {} : { reauthAt }),
  });

// biome-ignore lint/suspicious/noExplicitAny: answers read loosely
type Answer = { status: number; body: any; res: Response };

async function call(
  method: string,
  path: string,
  opts: { body?: unknown; token?: string; cookie?: string; ip?: string; ua?: string } = {},
): Promise<Answer> {
  const headers: Record<string, string> = { ...JSON_TYPE, ...XRW };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.ip) headers['X-Forwarded-For'] = opts.ip;
  if (opts.ua) headers['User-Agent'] = opts.ua;
  const res = await app.request(path, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const body = res.headers.get('content-type')?.includes('json') ? await jsonOf(res) : null;
  return { status: res.status, body, res };
}

function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

const events = async () =>
  (await t.pool.query('SELECT event_type, success FROM auth_events ORDER BY id')).rows.map(
    (r) => `${r.event_type}:${r.success}`,
  );

const count = async (table: string) =>
  (await t.pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n as number;

const PHONE = { deviceName: 'Pixel 9', platform: 'android' };

// ── A ─────────────────────────────────────────────────────────────────────────

/** A pairing created by `cookie`, claimed by a phone: its id, code and the phone's verifier. */
async function claimed(cookie: string) {
  const created = await call('POST', '/api/auth/qr/pairings', { cookie });
  expect(created.status).toBe(200);
  const phone = pkce();
  const claim = await call('POST', '/api/auth/qr/pairings/claim', {
    body: { code: created.body.code, codeChallenge: phone.challenge, ...PHONE },
    ip: '198.51.100.20',
    ua: 'PlimailApp/1.0 (Android 15)',
  });
  expect(claim.status).toBe(200);
  return { id: created.body.id as string, code: created.body.code as string, verifier: phone.verifier };
}

const exchange = (id: string, codeVerifier: string, wait?: number) =>
  call('POST', '/api/auth/qr/pairings/exchange', { body: { id, codeVerifier, wait } });

describe('A: pairing a phone from a signed-in browser', () => {
  it('claims, confirms on the browser, then hands the phone one device token, once', async () => {
    const ann = await user('ann');
    const cookie = await browser(ann, 'ann');
    const created = await call('POST', '/api/auth/qr/pairings', { cookie });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ expiresIn: 60 });
    expect(created.body.qrPayload).toBe(`http://localhost:3000/qr#pair=${created.body.code}`);
    expect(created.body.id).not.toBe(created.body.code);

    const waiting = await call('GET', `/api/auth/qr/pairings/${created.body.id}`, { cookie });
    expect(waiting.body).toMatchObject({ status: 'waiting', device: null });

    const phone = pkce();
    const claim = await call('POST', '/api/auth/qr/pairings/claim', {
      body: { code: created.body.code, codeChallenge: phone.challenge, ...PHONE },
      ip: '198.51.100.20',
      ua: 'PlimailApp/1.0 (Linux; Android 15)',
    });
    expect(claim.body).toMatchObject({ id: created.body.id, status: 'claimed', expiresIn: 120 });
    // The holder of the code learns nothing about the account.
    expect(JSON.stringify(claim.body)).not.toContain('ann');
    expect(sent).toContainEqual({
      userId: ann,
      event: { type: 'qr_pairing', id: created.body.id, status: 'claimed' },
    });

    const status = await call('GET', `/api/auth/qr/pairings/${created.body.id}`, { cookie });
    expect(status.body).toMatchObject({
      status: 'claimed',
      device: {
        name: 'Pixel 9',
        platform: 'android',
        requester: { ip: '198.51.100.20', os: 'Android', location: null, sameNetwork: false },
      },
    });

    // Not confirmed yet: the phone keeps waiting.
    expect((await exchange(created.body.id, phone.verifier)).body).toMatchObject({ status: 'claimed' });
    expect(await count('device_tokens')).toBe(0);

    expect((await call('POST', `/api/auth/qr/pairings/${created.body.id}/approve`, { cookie })).status).toBe(
      200,
    );
    const done = await exchange(created.body.id, phone.verifier);
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ status: 'completed', device: { name: 'Pixel 9' }, user: { id: ann } });
    expect(done.body.token).toMatch(/^plmd_/);
    // The token's end, as auth.deviceLogin answers it: 90 days for a user under the default lifetimes.
    expect(done.body.expiresAt).toBe(new Date(clock + 90 * 24 * 3600 * 1000).toISOString());
    expect(done.res.headers.getSetCookie()).toEqual([]);

    const me = await call('GET', '/api/auth/me', { token: done.body.token });
    expect(me.body.user.id).toBe(ann);
    const devices = await call('GET', '/api/auth/devices', { cookie });
    expect(devices.body.devices).toHaveLength(1);

    // Replay: neither the exchange nor the code works again.
    expect((await exchange(created.body.id, phone.verifier)).status).toBe(404);
    const again = await call('POST', '/api/auth/qr/pairings/claim', {
      body: { code: created.body.code, codeChallenge: pkce().challenge, ...PHONE },
    });
    expect(again).toMatchObject({ status: 404, body: { code: 'expired' } });
    expect(await count('device_tokens')).toBe(1);

    await backgroundIdle();
    expect(await events()).toEqual(['qr_pair_claimed:true', 'qr_pair_approved:true', 'device_login:true']);
    const notes = (await t.pool.query('SELECT kind, title, detail FROM user_notifications')).rows;
    expect(notes).toEqual([
      {
        kind: 'new_sign_in',
        title: 'New sign-in from a QR code',
        detail: expect.stringContaining('Pixel 9'),
      },
    ]);
  });

  it('cancels a code scanned twice: a photographed QR gives neither phone a token', async () => {
    const ann = await user('ann');
    const cookie = await browser(ann, 'ann');
    const first = await claimed(cookie);
    const thief = await call('POST', '/api/auth/qr/pairings/claim', {
      body: { code: first.code, codeChallenge: pkce().challenge, ...PHONE },
    });
    expect(thief).toMatchObject({ status: 404, body: { code: 'expired' } });
    const status = await call('GET', `/api/auth/qr/pairings/${first.id}`, { cookie });
    expect(status.body).toMatchObject({ status: 'denied', reason: 'contested' });
    expect((await call('POST', `/api/auth/qr/pairings/${first.id}/approve`, { cookie })).status).toBe(409);
    expect((await exchange(first.id, first.verifier)).body).toMatchObject({ code: 'denied' });
    expect(await count('device_tokens')).toBe(0);
    await backgroundIdle();
    expect(await events()).toContain('qr_pair_contested:false');
  });

  it('refuses a wrong verifier, and the fifth cancels the pairing even after approval', async () => {
    const ann = await user('ann');
    const cookie = await browser(ann, 'ann');
    const p = await claimed(cookie);
    await call('POST', `/api/auth/qr/pairings/${p.id}/approve`, { cookie });
    for (let i = 0; i < 5; i++) {
      expect((await exchange(p.id, pkce().verifier)).body).toMatchObject({ code: 'wrong_verifier' });
    }
    expect((await exchange(p.id, p.verifier)).body).toMatchObject({ code: 'denied' });
    expect((await call('GET', `/api/auth/qr/pairings/${p.id}`, { cookie })).body).toMatchObject({
      status: 'denied',
      reason: 'too_many_attempts',
    });
    expect(await count('device_tokens')).toBe(0);
  });

  it('expires an unclaimed code after 60 s, and forgets it 30 s later', async () => {
    const ann = await user('ann');
    const cookie = await browser(ann, 'ann');
    const created = await call('POST', '/api/auth/qr/pairings', { cookie });
    clock += 60_000;
    const late = await call('POST', '/api/auth/qr/pairings/claim', {
      body: { code: created.body.code, codeChallenge: pkce().challenge, ...PHONE },
    });
    expect(late.status).toBe(404);
    expect((await call('GET', `/api/auth/qr/pairings/${created.body.id}`, { cookie })).body.status).toBe(
      'expired',
    );
    clock += 30_000;
    expect((await call('GET', `/api/auth/qr/pairings/${created.body.id}`, { cookie })).status).toBe(404);
  });

  it('is seen and decided only by the session that created it', async () => {
    const ann = await user('ann');
    const bob = await user('bob');
    const cookie = await browser(ann, 'ann');
    const p = await claimed(cookie);
    for (const other of [await browser(bob, 'bob'), await browser(ann, 'ann')]) {
      expect((await call('GET', `/api/auth/qr/pairings/${p.id}`, { cookie: other })).status).toBe(404);
      expect((await call('POST', `/api/auth/qr/pairings/${p.id}/approve`, { cookie: other })).status).toBe(
        404,
      );
      expect((await call('POST', `/api/auth/qr/pairings/${p.id}/deny`, { cookie: other })).status).toBe(404);
    }
    expect((await exchange(p.id, p.verifier)).body.status).toBe('claimed');
  });

  it('issues nothing when the password changed between the approval and the exchange', async () => {
    const ann = await user('ann');
    const cookie = await browser(ann, 'ann');
    const p = await claimed(cookie);
    await call('POST', `/api/auth/qr/pairings/${p.id}/approve`, { cookie });
    await bumpSessionEpoch(t.db, ann);
    expect((await exchange(p.id, p.verifier)).status).toBe(404);
    expect(await count('device_tokens')).toBe(0);
  });

  it('issues nothing once the browser that approved is signed out', async () => {
    const ann = await user('ann');
    const cookie = await browser(ann, 'ann');
    const p = await claimed(cookie);
    await call('POST', `/api/auth/qr/pairings/${p.id}/approve`, { cookie });
    expect((await call('POST', '/api/auth/logout', { cookie, body: {} })).status).toBe(200);
    expect((await exchange(p.id, p.verifier)).status).toBe(404);
    expect(await count('device_tokens')).toBe(0);
  });

  it('cannot be approved from a locked session', async () => {
    const ann = await user('ann');
    const cookie = await browser(ann, 'ann');
    const p = await claimed(cookie);
    expect((await call('POST', '/api/auth/lock', { cookie })).status).toBe(200);
    const r = await call('POST', `/api/auth/qr/pairings/${p.id}/approve`, { cookie });
    expect(r).toMatchObject({ status: 423, body: { locked: true } });
    expect((await call('POST', '/api/auth/qr/pairings', { cookie })).status).toBe(423);
  });

  it('wakes the waiting phone when the browser confirms (long-poll)', async () => {
    const ann = await user('ann');
    const cookie = await browser(ann, 'ann');
    const p = await claimed(cookie);
    const waiting = exchange(p.id, p.verifier, 10);
    await new Promise((r) => setTimeout(r, 20));
    await call('POST', `/api/auth/qr/pairings/${p.id}/approve`, { cookie });
    const done = await waiting;
    expect(done.body.status).toBe('completed');
  });

  it('wakes the waiting browser when the phone claims (long-poll after=waiting)', async () => {
    const ann = await user('ann');
    const cookie = await browser(ann, 'ann');
    const created = await call('POST', '/api/auth/qr/pairings', { cookie });
    const waiting = call('GET', `/api/auth/qr/pairings/${created.body.id}?wait=10&after=waiting`, { cookie });
    await new Promise((r) => setTimeout(r, 20));
    await call('POST', '/api/auth/qr/pairings/claim', {
      body: { code: created.body.code, codeChallenge: pkce().challenge, ...PHONE },
    });
    expect((await waiting).body.status).toBe('claimed');
    expect((await call('GET', `/api/auth/qr/pairings/${created.body.id}?wait=26`, { cookie })).status).toBe(
      400,
    );
  });

  it('needs the password, or a sign-in of the last 10 minutes, to create a pairing', async () => {
    const ann = await user('ann');
    const stale = await browser(ann, 'ann', null);
    const refused = await call('POST', '/api/auth/qr/pairings', { cookie: stale });
    expect(refused).toMatchObject({ status: 403, body: { code: 'reauth_required' } });
    const wrong = await call('POST', '/api/auth/qr/pairings', {
      cookie: stale,
      body: { currentPassword: 'nope' },
    });
    expect(wrong).toMatchObject({ status: 403, body: { code: 'wrong_password' } });
    const ok = await call('POST', '/api/auth/qr/pairings', {
      cookie: stale,
      body: { currentPassword: PASSWORD },
    });
    expect(ok.status).toBe(200);
    const recent = await browser(ann, 'ann');
    clock += 11 * 60_000;
    expect((await call('POST', '/api/auth/qr/pairings', { cookie: recent })).body.code).toBe(
      'reauth_required',
    );
  });

  it('checks the policy again at approval', async () => {
    const ann = await user('ann');
    const cookie = await browser(ann, 'ann');
    const p = await claimed(cookie);
    await t.pool.query(
      "INSERT INTO system_settings (key, value) VALUES ('mfa_enforcement', 'required') ON CONFLICT (key) DO UPDATE SET value = 'required'",
    );
    const r = await call('POST', `/api/auth/qr/pairings/${p.id}/approve`, { cookie });
    expect(r).toMatchObject({ status: 403, body: { code: 'mfa_required' } });
    expect((await exchange(p.id, p.verifier)).body.status).toBe('claimed');
  });

  it('strips format and control characters from the device name the phone chose', async () => {
    const ann = await user('ann');
    const cookie = await browser(ann, 'ann');
    const created = await call('POST', '/api/auth/qr/pairings', { cookie });
    const claim = await call('POST', '/api/auth/qr/pairings/claim', {
      body: {
        code: created.body.code,
        codeChallenge: pkce().challenge,
        deviceName: '\u202Eenohpi ruoY\u200B\u0085x\u2066',
        platform: 'ios',
      },
    });
    expect(claim.status).toBe(200);
    const status = await call('GET', `/api/auth/qr/pairings/${created.body.id}`, { cookie });
    expect(status.body.device.name).toBe('enohpi ruoY x');
    const only = await call('POST', '/api/auth/qr/pairings', { cookie });
    const empty = await call('POST', '/api/auth/qr/pairings/claim', {
      body: {
        code: only.body.code,
        codeChallenge: pkce().challenge,
        deviceName: '\u202E\u200B',
        platform: 'ios',
      },
    });
    expect(empty.status).toBe(400);
  });

  it('replaces the open pairing of the same session, and refuses without a second factor when required', async () => {
    const ann = await user('ann');
    const cookie = await browser(ann, 'ann');
    const first = await call('POST', '/api/auth/qr/pairings', { cookie });
    await call('POST', '/api/auth/qr/pairings', { cookie });
    expect((await call('GET', `/api/auth/qr/pairings/${first.body.id}`, { cookie })).body).toMatchObject({
      status: 'denied',
      reason: 'replaced',
    });
    await t.pool.query(
      "INSERT INTO system_settings (key, value) VALUES ('mfa_enforcement', 'required') ON CONFLICT (key) DO UPDATE SET value = 'required'",
    );
    expect((await call('POST', '/api/auth/qr/pairings', { cookie })).body).toMatchObject({
      code: 'mfa_required',
    });
    await t.pool.query('INSERT INTO user_mfa_exemptions (user_id) VALUES ($1)', [ann]);
    expect((await call('POST', '/api/auth/qr/pairings', { cookie })).body.code).not.toBe('mfa_required');
  });
});

// ── B ─────────────────────────────────────────────────────────────────────────

/** A sign-in request of a new browser: its id and verifier. */
async function request() {
  const b = pkce();
  const r = await call('POST', '/api/auth/qr/logins', {
    body: { codeChallenge: b.challenge },
    ip: '203.0.113.7',
    ua: FIREFOX,
  });
  expect(r.status).toBe(200);
  return { id: r.body.id as string, verifier: b.verifier, created: r.body };
}

const poll = (id: string, codeVerifier: string, wait?: number) =>
  call('POST', `/api/auth/qr/logins/${id}/poll`, {
    body: { codeVerifier, wait },
    ip: '203.0.113.7',
    ua: FIREFOX,
  });

/** A device token of the user, from auth.deviceLogin. */
async function phoneToken(username: string): Promise<string> {
  const r = await call('POST', '/api/auth/device-login', {
    body: { username, password: PASSWORD, ...PHONE },
  });
  expect(r.status).toBe(200);
  return r.body.token;
}

describe('B: signing a browser in from a signed-in device', () => {
  it('scans, shows who asks, approves, and signs in only the browser holding the verifier, once', async () => {
    const ann = await user('ann');
    const token = await phoneToken('ann');
    const req = await request();
    expect(req.created).toMatchObject({
      expiresIn: 120,
      qrPayload: `http://localhost:3000/qr#login=${req.id}`,
    });
    expect(JSON.stringify(req.created)).not.toContain(req.verifier);
    expect((await poll(req.id, req.verifier)).body).toMatchObject({ status: 'waiting' });

    const scan = await call('POST', `/api/auth/qr/logins/${req.id}/scan`, { token, ip: '203.0.113.7' });
    expect(scan.status).toBe(200);
    expect(scan.body).toMatchObject({
      status: 'scanned',
      pinRequired: false,
      requester: {
        ip: '203.0.113.7',
        browser: 'Firefox 140',
        os: 'Linux',
        location: null,
        sameNetwork: true,
      },
    });
    // The browser learns that a phone scanned, never which account.
    const scanned = await poll(req.id, req.verifier);
    expect(scanned.body).toEqual({ status: 'scanned', expiresAt: expect.any(String) });

    expect((await call('POST', `/api/auth/qr/logins/${req.id}/approve`, { token, body: {} })).status).toBe(
      200,
    );
    const done = await poll(req.id, req.verifier);
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ status: 'approved', user: { id: ann, username: 'ann' } });
    const cookie = done.res.headers
      .getSetCookie()
      .find((c) => c.startsWith('connect.sid='))
      ?.split(';')[0];
    expect(cookie).toBeTruthy();
    expect((await call('GET', '/api/auth/me', { cookie })).body.user.id).toBe(ann);
    const sessions = await call('GET', '/api/auth/sessions', { cookie });
    expect(sessions.body.sessions[0]).toMatchObject({ current: true, ip: '203.0.113.7', userAgent: FIREFOX });

    // Replay: the request is consumed.
    expect((await poll(req.id, req.verifier)).status).toBe(404);
    await backgroundIdle();
    expect(await events()).toEqual([
      'device_login:true',
      'qr_login_scanned:true',
      'qr_login_approved:true',
      'qr_login_success:true',
    ]);
    const notes = (await t.pool.query('SELECT kind, detail FROM user_notifications')).rows;
    expect(notes).toEqual([{ kind: 'new_sign_in', detail: 'Firefox 140 on Linux from 203.0.113.7' }]);
    expect(sent.some((s) => s.event.type === 'notification')).toBe(true);
  });

  it('makes a captured QR useless: the id without the verifier never gets the session', async () => {
    await user('ann');
    const token = await phoneToken('ann');
    const req = await request();
    const attacker = pkce();
    expect((await poll(req.id, attacker.verifier)).body).toMatchObject({ code: 'wrong_verifier' });
    await call('POST', `/api/auth/qr/logins/${req.id}/scan`, { token });
    await call('POST', `/api/auth/qr/logins/${req.id}/approve`, { token, body: {} });
    const stolen = await poll(req.id, attacker.verifier);
    expect(stolen).toMatchObject({ status: 403, body: { code: 'wrong_verifier' } });
    expect(stolen.res.headers.getSetCookie()).toEqual([]);
    expect((await poll(req.id, req.verifier)).body.status).toBe('approved');
  });

  it('cancels the request at the fifth wrong verifier', async () => {
    await user('ann');
    const req = await request();
    for (let i = 0; i < 5; i++) expect((await poll(req.id, pkce().verifier)).status).toBe(403);
    expect((await poll(req.id, req.verifier)).body).toMatchObject({ code: 'denied' });
    expect((await poll(req.id, req.verifier)).status).toBe(404);
  });

  it('belongs to the first session that scans it: another user, or another device, gets 404', async () => {
    await user('ann');
    const bob = await user('bob');
    const annPhone = await phoneToken('ann');
    const annOther = await phoneToken('ann');
    const req = await request();
    expect((await call('POST', `/api/auth/qr/logins/${req.id}/scan`, { token: annPhone })).status).toBe(200);
    const bobCookie = await browser(bob, 'bob');
    for (const who of [{ cookie: bobCookie }, { token: annOther }]) {
      expect((await call('POST', `/api/auth/qr/logins/${req.id}/scan`, who)).status).toBe(404);
      expect((await call('POST', `/api/auth/qr/logins/${req.id}/approve`, { ...who, body: {} })).status).toBe(
        404,
      );
      expect((await call('POST', `/api/auth/qr/logins/${req.id}/deny`, who)).status).toBe(404);
    }
    expect((await poll(req.id, req.verifier)).body.status).toBe('scanned');
  });

  it('signs nothing in once denied, and nothing after expiry', async () => {
    await user('ann');
    const token = await phoneToken('ann');
    const denied = await request();
    await call('POST', `/api/auth/qr/logins/${denied.id}/scan`, { token });
    expect((await call('POST', `/api/auth/qr/logins/${denied.id}/deny`, { token })).status).toBe(200);
    expect((await call('POST', `/api/auth/qr/logins/${denied.id}/approve`, { token, body: {} })).status).toBe(
      409,
    );
    expect((await poll(denied.id, denied.verifier)).body).toMatchObject({ code: 'denied' });
    expect((await poll(denied.id, denied.verifier)).status).toBe(404);

    const late = await request();
    clock += 120_000;
    expect((await call('POST', `/api/auth/qr/logins/${late.id}/scan`, { token })).status).toBe(404);
    expect((await poll(late.id, late.verifier)).body).toMatchObject({ code: 'expired' });

    const slow = await request();
    await call('POST', `/api/auth/qr/logins/${slow.id}/scan`, { token });
    await call('POST', `/api/auth/qr/logins/${slow.id}/approve`, { token, body: {} });
    clock += 30_000;
    const r = await poll(slow.id, slow.verifier);
    expect(r.status).toBe(404);
    expect(r.res.headers.getSetCookie()).toEqual([]);
  });

  it('asks for the lock PIN when the user has one; the fifth wrong PIN cancels the request', async () => {
    await user('ann', { lock_pin_hash: await hashPassword('4821', PIN_COST) });
    const token = await phoneToken('ann');
    const req = await request();
    const scan = await call('POST', `/api/auth/qr/logins/${req.id}/scan`, { token });
    expect(scan.body.pinRequired).toBe(true);
    const approve = (pin?: string) =>
      call('POST', `/api/auth/qr/logins/${req.id}/approve`, {
        token,
        body: pin === undefined ? {} : { pin },
      });
    expect((await approve()).body).toMatchObject({ code: 'pin_required' });
    for (let i = 0; i < 4; i++) expect((await approve('0000')).body).toMatchObject({ code: 'wrong_pin' });
    expect((await approve('0000')).status).toBe(429);
    expect((await approve('4821')).status).toBe(409);
    expect((await poll(req.id, req.verifier)).body).toMatchObject({ code: 'denied' });
  });

  it('approves with the right PIN', async () => {
    await user('ann', { lock_pin_hash: await hashPassword('4821', PIN_COST) });
    const token = await phoneToken('ann');
    const req = await request();
    await call('POST', `/api/auth/qr/logins/${req.id}/scan`, { token });
    expect(
      (await call('POST', `/api/auth/qr/logins/${req.id}/approve`, { token, body: { pin: '4821' } })).status,
    ).toBe(200);
    expect((await poll(req.id, req.verifier)).body.status).toBe('approved');
  });

  it('takes the password from a browser signed in long ago, and nothing more from an app', async () => {
    const ann = await user('ann');
    const cookie = await browser(ann, 'ann', null);
    const req = await request();
    await call('POST', `/api/auth/qr/logins/${req.id}/scan`, { cookie });
    const approve = (body: unknown) =>
      call('POST', `/api/auth/qr/logins/${req.id}/approve`, { cookie, body });
    expect(await approve({})).toMatchObject({ status: 403, body: { code: 'reauth_required' } });
    expect(await approve({ password: 'nope' })).toMatchObject({
      status: 403,
      body: { code: 'wrong_password' },
    });
    expect((await approve({ password: PASSWORD })).status).toBe(200);
  });

  it('cannot be approved from a locked browser session', async () => {
    const ann = await user('ann');
    const cookie = await browser(ann, 'ann');
    const req = await request();
    expect((await call('POST', `/api/auth/qr/logins/${req.id}/scan`, { cookie })).status).toBe(200);
    await call('POST', '/api/auth/lock', { cookie });
    const r = await call('POST', `/api/auth/qr/logins/${req.id}/approve`, { cookie, body: {} });
    expect(r).toMatchObject({ status: 423, body: { locked: true } });
    expect((await poll(req.id, req.verifier)).body.status).toBe('scanned');
  });

  it('refuses an approval without any second factor when the policy requires one', async () => {
    await user('ann');
    const token = await phoneToken('ann');
    const req = await request();
    await call('POST', `/api/auth/qr/logins/${req.id}/scan`, { token });
    await t.pool.query(
      "INSERT INTO system_settings (key, value) VALUES ('mfa_enforcement', 'required') ON CONFLICT (key) DO UPDATE SET value = 'required'",
    );
    const r = await call('POST', `/api/auth/qr/logins/${req.id}/approve`, { token, body: {} });
    expect(r).toMatchObject({ status: 403, body: { code: 'mfa_required' } });
  });

  it('signs nothing in when the password changed after the approval', async () => {
    const ann = await user('ann');
    const cookie = await browser(ann, 'ann');
    const req = await request();
    await call('POST', `/api/auth/qr/logins/${req.id}/scan`, { cookie });
    await call('POST', `/api/auth/qr/logins/${req.id}/approve`, { cookie, body: {} });
    await bumpSessionEpoch(t.db, ann);
    const r = await poll(req.id, req.verifier);
    expect(r.status).toBe(404);
    expect(r.res.headers.getSetCookie()).toEqual([]);
  });

  it.each(['browser', 'phone'])(
    'signs nothing in once the %s that approved was signed out with the others',
    async (from) => {
      const ann = await user('ann');
      const by =
        from === 'phone' ? { token: await phoneToken('ann') } : { cookie: await browser(ann, 'ann') };
      const own = await browser(ann, 'ann');
      const req = await request();
      await call('POST', `/api/auth/qr/logins/${req.id}/scan`, by);
      expect((await call('POST', `/api/auth/qr/logins/${req.id}/approve`, { ...by, body: {} })).status).toBe(
        200,
      );
      expect((await call('POST', '/api/auth/sessions/revoke-others', { cookie: own })).status).toBe(200);
      const r = await poll(req.id, req.verifier);
      expect(r.status).toBe(404);
      expect(r.res.headers.getSetCookie()).toEqual([]);
      expect(await count('sessions')).toBe(1);
    },
  );

  it('wakes the waiting browser at the scan and at the approval (long-poll)', async () => {
    await user('ann');
    const token = await phoneToken('ann');
    const req = await request();
    const first = poll(req.id, req.verifier, 10);
    await new Promise((r) => setTimeout(r, 20));
    await call('POST', `/api/auth/qr/logins/${req.id}/scan`, { token });
    expect((await first).body.status).toBe('scanned');
    const second = poll(req.id, req.verifier, 10);
    await new Promise((r) => setTimeout(r, 20));
    await call('POST', `/api/auth/qr/logins/${req.id}/approve`, { token, body: {} });
    expect((await second).body.status).toBe('approved');
  });

  it('does not count as a fresh re-authentication: sensitive changes still ask for the password', async () => {
    await user('ann');
    const token = await phoneToken('ann');
    const req = await request();
    await call('POST', `/api/auth/qr/logins/${req.id}/scan`, { token });
    await call('POST', `/api/auth/qr/logins/${req.id}/approve`, { token, body: {} });
    const done = await poll(req.id, req.verifier);
    const cookie = done.res.headers
      .getSetCookie()
      .find((c) => c.startsWith('connect.sid='))
      ?.split(';')[0];
    expect(cookie).toBeTruthy();
    const email = await call('PATCH', '/api/auth/profile/recovery-email', {
      cookie,
      body: { email: 'evil@example.org' },
    });
    expect(email).toMatchObject({ status: 403, body: { code: 'reauth_required' } });
    const codes = await call('POST', '/api/totp/recovery-codes', { cookie, body: {} });
    expect(codes).toMatchObject({ status: 403, body: { code: 'reauth_required' } });
    const pair = await call('POST', '/api/auth/qr/pairings', { cookie });
    expect(pair).toMatchObject({ status: 403, body: { code: 'reauth_required' } });
  });

  it('cleans the User-Agent it shows, and never claims the same network for private addresses', async () => {
    await user('ann');
    const token = await phoneToken('ann');
    const b = pkce();
    const created = await call('POST', '/api/auth/qr/logins', {
      body: { codeChallenge: b.challenge },
      ip: '10.0.0.5',
      ua: `${FIREFOX}\u00ad\u0085`,
    });
    const scan = await call('POST', `/api/auth/qr/logins/${created.body.id}/scan`, { token, ip: '10.0.0.5' });
    expect(scan.body.requester).toMatchObject({
      userAgent: FIREFOX,
      browser: 'Firefox 140',
      sameNetwork: false,
    });
  });

  it('is a cookie sign-in step: a device token cannot complete it', async () => {
    await user('ann');
    const token = await phoneToken('ann');
    const req = await request();
    const r = await call('POST', `/api/auth/qr/logins/${req.id}/poll`, {
      token,
      body: { codeVerifier: req.verifier },
    });
    expect(r).toMatchObject({ status: 400, body: { code: 'bearer_not_allowed' } });
  });

  it('checks the challenge and limits request creation per address', async () => {
    const plain = await call('POST', '/api/auth/qr/logins', {
      body: { codeChallenge: pkce().challenge, codeChallengeMethod: 'plain' },
    });
    expect(plain.status).toBe(400);
    expect((await call('POST', '/api/auth/qr/logins', { body: { codeChallenge: 'short' } })).status).toBe(
      400,
    );
    let last = 0;
    for (let i = 0; i < 31; i++) {
      last = (
        await call('POST', '/api/auth/qr/logins', {
          body: { codeChallenge: pkce().challenge },
          ip: '192.0.2.9',
        })
      ).status;
    }
    expect(last).toBe(429);
  });

  it('holds at most 10 open requests per address, so a few hundred addresses cannot fill the instance', async () => {
    const open = (ip: string) =>
      call('POST', '/api/auth/qr/logins', { body: { codeChallenge: pkce().challenge }, ip });
    for (let i = 0; i < 10; i++) expect((await open('192.0.2.30')).status).toBe(200);
    const over = await open('192.0.2.30');
    expect(over.status).toBe(429);
    expect(Number(over.res.headers.get('retry-after'))).toBeGreaterThan(0);
    // another address is not affected
    expect((await open('192.0.2.31')).status).toBe(200);
    // once the requests expired and were forgotten (120 s, then 30 s), the address has room again
    clock += 151_000;
    expect((await open('192.0.2.30')).status).toBe(200);
  });
});
