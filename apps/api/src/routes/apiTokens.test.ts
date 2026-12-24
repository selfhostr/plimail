// Personal API tokens on the real schema (PGlite, or the lab Postgres with PLIMAIL_TEST_DATABASE_URL): the
// instance switch, creation behind a re-authentication, a hash only in the table, list and revoke with their
// ownership, and a token on the request chain (allowlist, scopes, CSRF, 401s, rate limit, use recorded, logs).
import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import { generate } from 'otplib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../auth/apiTokens.ts';
import { API_TOKEN_FAILURE_LIMIT } from '../auth/bearer.ts';
import { hashPassword } from '../auth/password.ts';
import { encryptTotpSecret, newTotpSecret } from '../auth/totp.ts';
import { backgroundIdle } from '../background.ts';
import { createApiLogger } from '../logging.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  createTestApp,
  createTestDeps,
  jsonOf,
  loginCookie,
  TEST_ENCRYPTION_KEY,
  type TestDeps,
} from '../testing.ts';
import { PgUserDirectory } from '../users.ts';

const PASSWORD = 'password-123';
const XRW = { 'X-Requested-With': 'Plimail' };
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let logLines: string[];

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
  await sql`TRUNCATE users, system_settings, auth_events, api_tokens, user_totp_steps CASCADE`.execute(t.db);
  deps = createTestDeps({}, t.db);
  logLines = [];
  (deps as { log: unknown }).log = createApiLogger(
    { logLevel: 'debug' },
    { write: (s) => void logLines.push(s) },
  );
  (deps as { users: unknown }).users = new PgUserDirectory(t.db, deps.log);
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

async function setting(key: string, value: string) {
  await t.pool.query(
    `INSERT INTO system_settings (key, value, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = $2`,
    [key, value],
  );
}
const tokensOn = () => setting('api_tokens_enabled', 'true');

// biome-ignore lint/suspicious/noExplicitAny: answers read loosely
type Answer = { status: number; body: any; res: Response };

async function call(
  method: string,
  path: string,
  opts: { body?: unknown; token?: string; cookie?: string; headers?: Record<string, string> } = {},
): Promise<Answer> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...opts.headers };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.cookie) headers.Cookie = opts.cookie;
  const res = await app.request(path, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const body = res.headers.get('content-type')?.includes('json') ? await jsonOf(res) : null;
  return { status: res.status, body, res };
}

const cookieOf = (userId: string) => loginCookie(deps, { userId, username: 'x', sessionEpoch: 0 });

const create = (cookie: string, body: Record<string, unknown>) =>
  call('POST', '/api/api-tokens', {
    cookie,
    headers: XRW,
    body: { name: 'script', scopes: ['mail:read'], expiresInDays: 30, ...body },
  });

/** A token of the user made through the route, with the given scopes. */
async function tokenOf(
  userId: string,
  scopes: string[] = ['mail:read'],
): Promise<{ token: string; id: string }> {
  const r = await create(await cookieOf(userId), { scopes, password: PASSWORD });
  expect(r.status).toBe(201);
  return { token: r.body.token, id: r.body.apiToken.id };
}

const events = async () =>
  (await t.pool.query('SELECT event_type, success FROM auth_events ORDER BY id')).rows.map(
    (r) => `${r.event_type}:${r.success}`,
  );

describe('apiTokens.list', () => {
  it('shows the switch, what confirms a token and the choices, and lists only the own tokens', async () => {
    const ann = await user('ann');
    const bob = await user('bob');
    const cookie = await cookieOf(ann);
    const off = await call('GET', '/api/api-tokens', { cookie });
    expect(off).toMatchObject({
      status: 200,
      body: {
        enabled: false,
        reauth: 'password',
        expiryChoices: [7, 30, 90, 365],
        maxTokens: 20,
        tokens: [],
      },
    });
    await tokensOn();
    const mine = await tokenOf(ann);
    await tokenOf(bob);
    const list = await call('GET', '/api/api-tokens', { cookie });
    expect(list.body.enabled).toBe(true);
    expect(list.body.tokens).toEqual([
      {
        id: mine.id,
        name: 'script',
        scopes: ['mail:read'],
        createdAt: expect.any(String),
        expiresAt: expect.any(String),
        lastUsedAt: null,
        lastUsedIp: null,
        expired: false,
      },
    ]);
    expect(JSON.stringify(list.body)).not.toContain(mine.token);
    expect(JSON.stringify(list.body)).not.toContain(sha256(mine.token));
  });

  it('says what confirms a token: totp, totpSetup, oidc', async () => {
    const totp = await user('ann', {
      totp_enabled: true,
      totp_secret: encryptTotpSecret(newTotpSecret(), TEST_ENCRYPTION_KEY),
    });
    expect((await call('GET', '/api/api-tokens', { cookie: await cookieOf(totp) })).body.reauth).toBe('totp');
    const sso = await user('bob', { password_hash: null });
    expect((await call('GET', '/api/api-tokens', { cookie: await cookieOf(sso) })).body.reauth).toBe('oidc');
    await setting('mfa_enforcement', 'required');
    const plain = await user('cid');
    expect((await call('GET', '/api/api-tokens', { cookie: await cookieOf(plain) })).body.reauth).toBe(
      'totpSetup',
    );
    // An account being prepared: the password is enough, for the token too, until their two-factor is on.
    await tokensOn();
    await t.pool.query('INSERT INTO user_mfa_exemptions (user_id) VALUES ($1)', [plain]);
    const { token } = await tokenOf(plain);
    expect((await call('GET', '/api/accounts', { token })).status).toBe(200);
    await t.pool.query('UPDATE users SET totp_enabled = true WHERE id = $1', [plain]);
    expect((await call('GET', '/api/accounts', { token })).status).toBe(401);
  });
});

describe('apiTokens.create', () => {
  it('is refused while the instance switch is off', async () => {
    const ann = await user('ann');
    const r = await create(await cookieOf(ann), { password: PASSWORD });
    expect(r).toMatchObject({ status: 403, body: { code: 'tokens_off' } });
    expect((await t.pool.query('SELECT count(*)::int AS n FROM api_tokens')).rows[0].n).toBe(0);
  });

  it('answers the token once and stores only its SHA-256', async () => {
    await tokensOn();
    const ann = await user('ann');
    const r = await create(await cookieOf(ann), {
      name: '  backup script ',
      scopes: ['mail:send', 'mail:read', 'mail:read'],
      expiresInDays: 7,
      password: PASSWORD,
    });
    expect(r.status).toBe(201);
    expect(r.body.token).toMatch(/^plm_[A-Za-z0-9_-]{43}$/);
    expect(r.body.apiToken).toMatchObject({
      name: 'backup script',
      scopes: ['mail:read', 'mail:send'],
      expired: false,
    });
    const days = (Date.parse(r.body.apiToken.expiresAt) - Date.parse(r.body.apiToken.createdAt)) / 86_400_000;
    expect(days).toBe(7);
    const rows = (await t.pool.query('SELECT * FROM api_tokens')).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      user_id: ann,
      token_hash: sha256(r.body.token),
      confirmed_with: 'password',
    });
    expect(JSON.stringify(rows[0])).not.toContain(r.body.token);
    await backgroundIdle();
    expect(await events()).toEqual(['api_token_created:true']);
  });

  it('needs the password, and refuses a wrong one, an unknown expiry and a bad body', async () => {
    await tokensOn();
    const cookie = await cookieOf(await user('ann'));
    expect(await create(cookie, {})).toMatchObject({
      status: 400,
      body: { code: 'wrong_password', reauth: 'password' },
    });
    expect(await create(cookie, { password: 'nope' })).toMatchObject({
      status: 400,
      body: { code: 'wrong_password' },
    });
    expect(await create(cookie, { password: PASSWORD, expiresInDays: 3650 })).toMatchObject({
      status: 400,
      body: { code: 'bad_expiry' },
    });
    expect((await create(cookie, { password: PASSWORD, scopes: [] })).status).toBe(400);
    expect((await create(cookie, { password: PASSWORD, scopes: ['admin'] })).status).toBe(400);
    expect((await create(cookie, { password: PASSWORD, name: ' ' })).status).toBe(400);
    expect((await create(cookie, { password: PASSWORD, name: 'a\u0007b' })).status).toBe(400);
    expect((await t.pool.query('SELECT count(*)::int AS n FROM api_tokens')).rows[0].n).toBe(0);
    await backgroundIdle();
    expect(await events()).toEqual(['login_fail:false']);
  });

  it('with two-factor on, needs the current code, once', async () => {
    await tokensOn();
    const secret = newTotpSecret();
    const ann = await user('ann', {
      totp_enabled: true,
      totp_secret: encryptTotpSecret(secret, TEST_ENCRYPTION_KEY),
    });
    const cookie = await cookieOf(ann);
    // The password is not what confirms it any more.
    expect(await create(cookie, { password: PASSWORD })).toMatchObject({
      status: 400,
      body: { code: 'wrong_code', reauth: 'totp' },
    });
    expect((await create(cookie, { totpCode: '000000' })).status).toBe(400);
    const code = await generate({ secret, epoch: Math.floor(Date.now() / 1000) });
    const ok = await create(cookie, { totpCode: code });
    expect(ok.status).toBe(201);
    expect((await t.pool.query('SELECT confirmed_with FROM api_tokens')).rows[0].confirmed_with).toBe('totp');
    expect((await create(cookie, { totpCode: code })).status).toBe(400);
  });

  it('refuses when two-factor is required but not set up, and for an account without a password', async () => {
    await tokensOn();
    const sso = await user('bob', { password_hash: null });
    expect(await create(await cookieOf(sso), { password: PASSWORD })).toMatchObject({
      status: 403,
      body: { code: 'sso_only', reauth: 'oidc' },
    });
    await setting('mfa_enforcement', 'required');
    const ann = await user('ann');
    expect(await create(await cookieOf(ann), { password: PASSWORD })).toMatchObject({
      status: 403,
      body: { code: 'totp_setup_required', reauth: 'totpSetup' },
    });
  });

  it('stops at 20 tokens, expired ones included', async () => {
    await tokensOn();
    const ann = await user('ann');
    for (let i = 0; i < 20; i++) {
      await t.pool.query(
        `INSERT INTO api_tokens (user_id, name, token_hash, expires_at, confirmed_with)
         VALUES ($1, 't', $2, NOW() - interval '1 day', 'password')`,
        [ann, sha256(`t${i}`)],
      );
    }
    expect(await create(await cookieOf(ann), { password: PASSWORD })).toMatchObject({
      status: 409,
      body: { code: 'limit' },
    });
  });

  it('refuses to store a token when the sign-in it was confirmed against changed meanwhile', async () => {
    await tokensOn();
    const ann = await user('ann');
    const result = await createApiToken(t.db, {
      userId: ann,
      confirmed: { password_hash: 'an older hash', totp_enabled: false, totp_secret: null },
      epoch: 0,
      confirmedWith: 'password',
      name: 'x',
      scopes: ['mail:read'],
      expiresAt: new Date(Date.now() + 86_400_000),
      now: Date.now(),
    });
    expect(result).toEqual({ refused: 'sign_in_changed' });
    expect((await t.pool.query('SELECT count(*)::int AS n FROM api_tokens')).rows[0].n).toBe(0);
  });

  it('refuses to store a token once the sessions of the user were ended meanwhile', async () => {
    await tokensOn();
    const ann = await user('ann');
    const { password_hash } = (await t.pool.query('SELECT password_hash FROM users WHERE id = $1', [ann]))
      .rows[0];
    const store = (epoch: number) =>
      createApiToken(t.db, {
        userId: ann,
        confirmed: { password_hash, totp_enabled: false, totp_secret: null },
        epoch,
        confirmedWith: 'password',
        name: 'x',
        scopes: ['mail:read'],
        expiresAt: new Date(Date.now() + 86_400_000),
        now: Date.now(),
      });
    await t.pool.query('INSERT INTO user_session_epochs (user_id, epoch) VALUES ($1, 1)', [ann]);
    expect(await store(0)).toEqual({ refused: 'sign_in_changed' });
    expect(await store(1)).toHaveProperty('created');
  });
});

describe('apiTokens.revoke', () => {
  it("deletes the own token only: another user's, an unknown id and a non-UUID are 404", async () => {
    await tokensOn();
    const ann = await user('ann');
    const bob = await user('bob');
    const annToken = await tokenOf(ann);
    const bobToken = await tokenOf(bob);
    const cookie = await cookieOf(ann);
    expect((await call('DELETE', `/api/api-tokens/${bobToken.id}`, { cookie, headers: XRW })).status).toBe(
      404,
    );
    expect((await call('DELETE', '/api/api-tokens/not-a-uuid', { cookie, headers: XRW })).status).toBe(404);
    expect((await call('GET', '/api/api-tokens/self', { token: bobToken.token })).status).toBe(200);

    const r = await call('DELETE', `/api/api-tokens/${annToken.id}`, { cookie, headers: XRW });
    expect(r).toMatchObject({ status: 200, body: { ok: true } });
    expect((await call('DELETE', `/api/api-tokens/${annToken.id}`, { cookie, headers: XRW })).status).toBe(
      404,
    );
    // The next request with it is refused.
    expect((await call('GET', '/api/api-tokens/self', { token: annToken.token })).status).toBe(401);
    await backgroundIdle();
    expect(await events()).toContain('api_token_revoked:true');
  });
});

describe('the tokens end with the sessions', () => {
  const NEW_PASSWORD = 'password-456789';
  const me = (cookie: string) => call('GET', '/api/auth/me', { cookie });
  const alive = async (token: string) => (await call('GET', '/api/api-tokens/self', { token })).status;
  const tokenRows = async (userId: string) =>
    (await t.pool.query('SELECT count(*)::int AS n FROM api_tokens WHERE user_id = $1', [userId])).rows[0].n;

  it("a password change by the user ends all their tokens and other sessions, keeps this one, and no one else's", async () => {
    await tokensOn();
    const ann = await user('ann');
    const bob = await user('bob');
    const a1 = await tokenOf(ann);
    const a2 = await tokenOf(ann, ['mail:organize']);
    const b1 = await tokenOf(bob);
    const current = await cookieOf(ann);
    const other = await cookieOf(ann);
    const bobCookie = await cookieOf(bob);
    expect(await alive(a1.token)).toBe(200);

    const r = await call('POST', '/api/auth/password', {
      cookie: current,
      headers: XRW,
      body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
    });
    expect(r).toMatchObject({ status: 200, body: { ok: true } });
    expect(await alive(a1.token)).toBe(401);
    expect(await alive(a2.token)).toBe(401);
    expect(await tokenRows(ann)).toBe(0);
    expect((await me(current)).status).toBe(200);
    expect((await me(other)).status).toBe(401);
    // Bob is untouched.
    expect(await alive(b1.token)).toBe(200);
    expect((await me(bobCookie)).status).toBe(200);
  });

  it('a wrong current password ends nothing', async () => {
    await tokensOn();
    const ann = await user('ann');
    const a1 = await tokenOf(ann);
    const r = await call('POST', '/api/auth/password', {
      cookie: await cookieOf(ann),
      headers: XRW,
      body: { currentPassword: 'not-the-password', newPassword: NEW_PASSWORD },
    });
    expect(r.status).toBe(403);
    expect(await alive(a1.token)).toBe(200);
  });

  it('an admin password set and an admin "revoke sessions" end every token of that user only', async () => {
    await tokensOn();
    const root = await user('root', { is_admin: true });
    const ann = await user('ann');
    const bob = await user('bob');
    const admin = await loginCookie(deps, {
      userId: root,
      username: 'root',
      isAdmin: true,
      sessionEpoch: 0,
      backupConfirmation: { userId: root, until: Date.now() + 60_000 },
    });
    const rootToken = await tokenOf(root);
    const a1 = await tokenOf(ann);
    const b1 = await tokenOf(bob);
    const annCookie = await cookieOf(ann);

    const set = await call('POST', `/api/admin/users/${ann}/password`, {
      cookie: admin,
      headers: XRW,
      body: { password: NEW_PASSWORD },
    });
    expect(set).toMatchObject({ status: 200, body: { ok: true } });
    expect(await alive(a1.token)).toBe(401);
    expect((await me(annCookie)).status).toBe(401);
    expect(await alive(b1.token)).toBe(200);

    const revoke = await call('POST', `/api/admin/users/${bob}/sessions/revoke`, {
      cookie: admin,
      headers: XRW,
    });
    expect(revoke.status).toBe(200);
    expect(await alive(b1.token)).toBe(401);
    expect(await tokenRows(bob)).toBe(0);
    // The admin keeps their own session and token.
    expect((await me(admin)).status).toBe(200);
    expect(await alive(rootToken.token)).toBe(200);
  });

  it('signing out the other sessions keeps the tokens (they are revoked one by one)', async () => {
    await tokensOn();
    const ann = await user('ann');
    const a1 = await tokenOf(ann);
    const current = await cookieOf(ann);
    const other = await cookieOf(ann);
    const r = await call('POST', '/api/auth/sessions/revoke-others', { cookie: current, headers: XRW });
    expect(r.status).toBe(200);
    expect((await me(other)).status).toBe(401);
    expect(await alive(a1.token)).toBe(200);
  });
});

describe('a request with an API token', () => {
  it('apiTokens.self names the token; without one it is 401', async () => {
    await tokensOn();
    const ann = await user('ann');
    const { token, id } = await tokenOf(ann, ['mail:organize']);
    const r = await call('GET', '/api/api-tokens/self', { token });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      id,
      name: 'script',
      scopes: ['mail:organize'],
      createdAt: expect.any(String),
      expiresAt: expect.any(String),
      username: 'ann',
    });
    expect(r.res.headers.getSetCookie()).toEqual([]);
    expect((await call('GET', '/api/api-tokens/self')).status).toBe(401);
    expect((await call('GET', '/api/api-tokens/self', { cookie: await cookieOf(ann) })).status).toBe(401);
  });

  it('reaches the routes of its scopes only, and never the session, token or admin routes', async () => {
    await tokensOn();
    const ann = await user('ann', { is_admin: true });
    const { token } = await tokenOf(ann, ['mail:read']);
    const accounts = await call('GET', '/api/accounts', { token });
    expect(accounts.status).toBe(200);
    expect(accounts.res.headers.getSetCookie()).toEqual([]);
    const send = await call('POST', '/api/mail/send', {
      token,
      body: { accountId: 'x', to: ['a@example.org'] },
    });
    expect(send).toMatchObject({ status: 403, body: { code: 'scope_missing' } });
    for (const [method, path] of [
      ['GET', '/api/api-tokens'],
      ['POST', '/api/api-tokens'],
      ['DELETE', '/api/api-tokens/00000000-0000-4000-8000-000000000000'],
      ['GET', '/api/auth/me'],
      ['POST', '/api/auth/logout'],
      ['POST', '/api/auth/password'],
      ['GET', '/api/auth/devices'],
      ['GET', '/api/admin/users'],
      ['GET', '/api/admin/settings'],
      ['PATCH', '/api/admin/settings'],
      ['GET', '/api/health'],
    ] as const) {
      const r = await call(method, path, { token, body: method === 'GET' ? undefined : {} });
      expect(r, `${method} ${path}`).toMatchObject({ status: 403, body: { code: 'token_not_allowed' } });
    }
  });

  it('needs no X-Requested-With, and a token with the cookie too is refused', async () => {
    await tokensOn();
    const ann = await user('ann');
    const { token } = await tokenOf(ann, ['mail:organize']);
    // The bulk route checks its own body: a 400, not the CSRF 403.
    const bulk = await call('POST', '/api/mail/messages/bulk-read', { token, body: {} });
    expect(bulk.status).toBe(400);
    const both = await call('GET', '/api/api-tokens/self', { token, cookie: await cookieOf(ann) });
    expect(both).toMatchObject({ status: 400, body: { code: 'ambiguous_credentials' } });
  });

  it('sends nothing of the user but what the request holds', async () => {
    await tokensOn();
    const ann = await user('ann');
    const { token } = await tokenOf(ann, ['mail:send']);
    const r = await call('POST', '/api/mail/send', {
      token,
      body: {
        accountId: 'x',
        to: ['a@example.org'],
        forwardedMessages: ['00000000-0000-4000-8000-000000000000'],
      },
    });
    expect(r).toMatchObject({ status: 403, body: { code: 'token_field_refused' } });
    const draft = await call('POST', '/api/mail/send', {
      token,
      body: { accountId: 'x', to: ['a@example.org'], draft: { uid: 4, folder: 'Drafts', accountId: 'x' } },
    });
    expect(draft).toMatchObject({ status: 403, body: { code: 'token_field_refused' } });
    const handled = { messageId: '00000000-0000-4000-8000-000000000000', kind: 'reply' };
    expect(
      await call('POST', '/api/mail/send', {
        token,
        body: { accountId: 'x', to: ['a@example.org'], handled },
      }),
    ).toMatchObject({ status: 403, body: { code: 'token_field_refused' } });
    expect(deps.smtp.sent).toEqual([]);
  });

  it('answers 401 to an unknown, malformed, expired or revoked token, and while tokens are off', async () => {
    await tokensOn();
    const ann = await user('ann');
    const { token, id } = await tokenOf(ann);
    const refused = async (value: string) => {
      const r = await call('GET', '/api/api-tokens/self', { headers: { Authorization: `Bearer ${value}` } });
      expect(r, value).toMatchObject({ status: 401, body: { code: 'invalid_token' } });
      expect(r.res.headers.get('www-authenticate')).toContain('invalid_token');
    };
    await refused(`plm_${'A'.repeat(43)}`);
    await refused('plm_short');
    await refused(`${token}x`);
    await setting('api_tokens_enabled', 'false');
    await refused(token);
    await tokensOn();
    expect((await call('GET', '/api/api-tokens/self', { token })).status).toBe(200);
    await t.pool.query(`UPDATE api_tokens SET expires_at = NOW() - interval '1 second' WHERE id = $1`, [id]);
    await refused(token);
    expect(
      (await call('GET', '/api/api-tokens', { cookie: await cookieOf(ann) })).body.tokens[0].expired,
    ).toBe(true);
  });

  it('stops a token the sign-in policy no longer allows, for as long as it does not', async () => {
    await tokensOn();
    const ann = await user('ann');
    const { token } = await tokenOf(ann);
    await setting('mfa_enforcement', 'required');
    expect((await call('GET', '/api/api-tokens/self', { token })).status).toBe(401);
    await setting('mfa_enforcement', 'off');
    expect((await call('GET', '/api/api-tokens/self', { token })).status).toBe(200);
    await setting('internal_auth_disabled', 'true');
    expect((await call('GET', '/api/api-tokens/self', { token })).status).toBe(401);
  });

  it('counts bad tokens per address and answers 429 past the limit', async () => {
    await tokensOn();
    const bad = { Authorization: `Bearer plm_${'B'.repeat(43)}`, 'X-Forwarded-For': '203.0.113.7' };
    for (let i = 0; i < API_TOKEN_FAILURE_LIMIT.max; i++) {
      expect((await call('GET', '/api/api-tokens/self', { headers: bad })).status).toBe(401);
    }
    const r = await call('GET', '/api/api-tokens/self', { headers: bad });
    expect(r.status).toBe(429);
    expect(r.res.headers.get('retry-after')).toBeTruthy();
    // Another address is not held back.
    const other = { ...bad, 'X-Forwarded-For': '203.0.113.8' };
    expect((await call('GET', '/api/api-tokens/self', { headers: other })).status).toBe(401);
  });

  it('records the use at most once a minute, with the address', async () => {
    await tokensOn();
    const ann = await user('ann');
    const { token, id } = await tokenOf(ann);
    let clock = Date.now();
    (deps.auth as { now: () => number }).now = () => clock;
    const lastUsed = async () =>
      (await t.pool.query('SELECT last_used_at, last_used_ip FROM api_tokens WHERE id = $1', [id])).rows[0];
    const at = { 'X-Forwarded-For': '198.51.100.4' };
    await call('GET', '/api/api-tokens/self', { token, headers: at });
    await backgroundIdle();
    const first = await lastUsed();
    expect(first.last_used_ip).toBe('198.51.100.4');
    expect(new Date(first.last_used_at).getTime()).toBe(clock);
    clock += 30_000;
    await call('GET', '/api/api-tokens/self', { token, headers: at });
    await backgroundIdle();
    expect(new Date((await lastUsed()).last_used_at).getTime()).toBe(clock - 30_000);
    clock += 31_000;
    await call('GET', '/api/api-tokens/self', { token, headers: at });
    await backgroundIdle();
    expect(new Date((await lastUsed()).last_used_at).getTime()).toBe(clock);
  });

  it('never writes the token or its hash into the log', async () => {
    await tokensOn();
    const ann = await user('ann');
    const { token, id } = await tokenOf(ann, ['mail:read', 'mail:send']);
    await call('GET', '/api/api-tokens/self', { token });
    await call('GET', '/api/api-tokens', { token });
    await call('GET', '/api/api-tokens/self', { token: `${token.slice(0, -1)}A` });
    await call('POST', '/api/mail/send', { token, body: { accountId: 'x', to: ['a@example.org'] } });
    await call('DELETE', `/api/api-tokens/${id}`, { cookie: await cookieOf(ann), headers: XRW });
    await backgroundIdle();
    const text = logLines.join('\n');
    expect(text).toContain('api token created');
    expect(text).not.toContain(token);
    expect(text).not.toContain(token.slice(4));
    expect(text).not.toContain(sha256(token));
  });
});
