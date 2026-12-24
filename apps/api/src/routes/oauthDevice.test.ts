// The sign-in with a code of personal Microsoft accounts (specs/api/oauth.md, "Sign-in with a code"), end to end on a
// real schema (PGlite) with a fake Microsoft (never the network) and a clock the tests move.
import { decrypt, encrypt } from '@plimail/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PgAccountStore } from '../accounts/pgStore.ts';
import { BUILTIN_APPS, type BuiltinApps, isShipped } from '../oauth/builtin.ts';
import {
  fakeIdp,
  type IdpAnswer,
  idToken,
  MS_CONSUMERS_TENANT,
  microsoftClaims,
} from '../oauth/idp.testkit.ts';
import { createOAuthSignIn, PgOAuthLinkStore } from '../oauth/service.ts';
import { type SignInConfig, signInConfig } from '../oauth/signin.ts';
import { createTokenProvider, PgOAuthTokenStore } from '../oauth/tokens.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, TEST_ENCRYPTION_KEY } from '../testing.ts';
import { STARTS_PER_MINUTE } from './oauth.ts';

const KEY = TEST_ENCRYPTION_KEY;
const APP_ID = 'dummy-builtin-ms-id';
const APPS: BuiltinApps = { google: BUILTIN_APPS.google, microsoft: { clientId: APP_ID } };
/** A build without its Microsoft app. */
const NO_APP: BuiltinApps = { google: BUILTIN_APPS.google, microsoft: { clientId: 'REPLACE_WITH_ID' } };
const TOKEN_URL = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token';
const PATH = '/api/oauth/microsoft/device';
const ownApp = (tenantId: string) =>
  signInConfig({ google: {}, microsoft: { clientId: 'own-ms-id', tenantId } }, 'https://mail.example.test');

let t: TestDb;
let ann: string;
let bob: string;
beforeAll(async () => {
  t = await createTestDb();
  const add = async (name: string) =>
    (await t.pool.query(`INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`, [name]))
      .rows[0].id as string;
  ann = await add('ann');
  bob = await add('bob');
});
afterAll(() => t.close());
beforeEach(async () => {
  await t.pool.query('DELETE FROM email_accounts');
});

type Logged = { level: string; line: string };

function build(opts: { builtin?: BuiltinApps; config?: SignInConfig; env?: NodeJS.ProcessEnv } = {}) {
  // Plain HTTP on the local network: a sign-in with a code needs no public address.
  const deps = createTestDeps({ appUrl: 'http://192.168.1.20' }, t.db);
  deps.users.add(ann);
  deps.users.add(bob);
  deps.mailAccounts.store = new PgAccountStore(t.db) as never;
  const idp = fakeIdp();
  const clock = { now: Date.now() };
  const logged: Logged[] = [];
  const to = (level: string) => (o: unknown, msg?: string) =>
    void logged.push({ level, line: `${JSON.stringify(o)} ${msg}` });
  const log = { info: to('info'), warn: to('warn'), error: to('error') };
  Object.assign(deps.log, log);
  deps.oauth = createOAuthSignIn({
    config: opts.config ?? {},
    store: new PgOAuthLinkStore(t.db, KEY),
    encryptionKey: KEY,
    log,
    fetch: idp.fetch,
    now: () => clock.now,
    env: opts.env ?? {},
    builtin: opts.builtin ?? APPS,
  });
  const { app } = createTestApp(deps);
  const as = async (userId: string, id = `s-${Math.random()}`) => {
    const cookie = await loginCookie(deps, { userId }, id);
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await app.request(path, {
        method,
        redirect: 'manual',
        headers: { cookie, 'X-Requested-With': 'Plimail', 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await res.text();
      return { status: res.status, text, json: text ? JSON.parse(text) : null, headers: res.headers };
    };
    return {
      id,
      call,
      start: (body: unknown = {}) => {
        idp.answers.push(CODE);
        return call('POST', PATH, body);
      },
      check: (flow: string) => call('POST', `${PATH}/${flow}/check`),
    };
  };
  const tick = (seconds: number) => {
    clock.now += seconds * 1000;
  };
  return { deps, idp, logged, app, as, tick };
}

const CODE: IdpAnswer = {
  body: {
    device_code: 'DEVICE-CODE-SECRET',
    user_code: 'ABCD1234',
    verification_uri: 'https://www.microsoft.com/link',
    expires_in: 900,
    interval: 5,
    message: 'To sign in, use a web browser',
  },
};
const refusal = (error: string, status = 400): IdpAnswer => ({
  status,
  body: { error, error_description: 'AADSTS70016: DEVICE-CODE-SECRET is pending' },
});
const PENDING = refusal('authorization_pending');
const granted = (claims: Record<string, unknown> = {}, nowMs = Date.now()): IdpAnswer => ({
  body: {
    token_type: 'Bearer',
    access_token: 'ACCESS-SECRET',
    refresh_token: 'REFRESH-SECRET',
    expires_in: 3600,
    id_token: idToken(
      microsoftClaims(
        {
          aud: APP_ID,
          xms_edov: undefined,
          name: 'Marie',
          preferred_username: 'marie@outlook.com',
          email: 'marie@outlook.com',
          ...claims,
        },
        nowMs,
        MS_CONSUMERS_TENANT,
      ),
    ),
  },
});

const accounts = async () => (await t.pool.query('SELECT * FROM email_accounts ORDER BY created_at')).rows;

describe('a new account', () => {
  it('shows the code and Microsoft’s page, waits, then links the account that signed in', async () => {
    const ctx = build();
    const s = await ctx.as(ann);
    const started = await s.start();
    expect(started.status).toBe(200);
    expect(started.json).toEqual({
      id: expect.any(String),
      userCode: 'ABCD1234',
      verificationUri: 'https://www.microsoft.com/link',
      expiresIn: 900,
      interval: 5,
    });
    expect(started.headers.get('cache-control')).toBe('no-store');
    const { id } = started.json;
    ctx.tick(5);
    ctx.idp.answers.push(PENDING);
    expect((await s.check(id)).json).toEqual({ status: 'pending', retryAfter: 5 });
    ctx.tick(5);
    ctx.idp.answers.push(granted());
    const done = await s.check(id);
    const [row] = await accounts();
    expect(done.json).toEqual({
      status: 'done',
      accountId: row.id,
      email: 'marie@outlook.com',
      created: true,
    });
    expect(row).toMatchObject({
      user_id: ann,
      name: 'Marie',
      email_address: 'marie@outlook.com',
      oauth_provider: 'microsoft',
      oauth_client_id: APP_ID,
      oauth_tenant_id: 'consumers',
      oauth_public_client: true,
      imap_host: 'outlook.office365.com',
      smtp_host: 'smtp-mail.outlook.com',
      auth_pass: null,
    });
    expect(decrypt(row.oauth_refresh_token, KEY)).toBe('REFRESH-SECRET');
    expect(ctx.deps.engine.calls).toContainEqual({ method: 'start', args: [row.id] });

    const [device, , token] = ctx.idp.calls;
    expect(device?.url).toBe('https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode');
    expect(device?.form.client_id).toBe(APP_ID);
    expect(device?.form.scope?.split(' ').sort()).toEqual([
      'email',
      'https://outlook.office.com/IMAP.AccessAsUser.All',
      'https://outlook.office.com/SMTP.Send',
      'offline_access',
      'openid',
      'profile',
    ]);
    expect(token).toEqual({
      url: TOKEN_URL,
      form: {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        client_id: APP_ID,
        device_code: 'DEVICE-CODE-SECRET',
      },
    });
    // An answer lost on the way is asked for again: the same one, Microsoft is not.
    expect((await s.check(id)).json).toEqual(done.json);
    expect(ctx.idp.calls).toHaveLength(3);
    expect(await accounts()).toHaveLength(1);
  });

  it('never tells the browser or the log the device code or a token', async () => {
    const ctx = build();
    const s = await ctx.as(ann);
    const started = await s.start();
    let seen = started.text;
    for (const answer of [PENDING, refusal('slow_down'), granted()]) {
      ctx.tick(30);
      ctx.idp.answers.push(answer);
      seen += (await s.check(started.json.id)).text;
    }
    const again = await s.start();
    ctx.tick(5);
    ctx.idp.answers.push(refusal('something_new'));
    seen += again.text + (await s.check(again.json.id)).text;
    const lines = ctx.logged.map((l) => l.line).join('\n');
    expect(lines).toContain('OAuth account linked');
    for (const secret of ['DEVICE-CODE-SECRET', 'ACCESS-SECRET', 'REFRESH-SECRET']) {
      expect(seen).not.toContain(secret);
      expect(lines).not.toContain(secret);
    }
    expect(lines).not.toContain('ABCD1234');
    const session = ctx.deps.sessions.sessions.get(s.id);
    expect(JSON.stringify(session)).not.toContain('SECRET');
  });

  it('links the address that signed in, not one that was typed, and not a work account', async () => {
    const ctx = build();
    const s = await ctx.as(ann);
    const { id } = (await s.start({ email: 'someone@else.example' })).json;
    ctx.tick(5);
    ctx.idp.answers.push(
      granted({ iss: 'https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/v2.0' }),
    );
    expect((await s.check(id)).json).toEqual({ status: 'failed', error: 'identity' });
    expect(await accounts()).toHaveLength(0);
    for (const claims of [{ aud: 'another-app' }, { exp: 1 }]) {
      const next = (await s.start()).json.id;
      ctx.tick(5);
      ctx.idp.answers.push(granted(claims));
      expect((await s.check(next)).json).toEqual({ status: 'failed', error: 'identity' });
    }
    expect(await accounts()).toHaveLength(0);
  });

  it('leaves an account of that address with a password alone', async () => {
    const ctx = build();
    await t.pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, auth_pass) VALUES ($1, 'M', 'Marie@outlook.com', 'p')`,
      [ann],
    );
    const s = await ctx.as(ann);
    const { id } = (await s.start()).json;
    ctx.tick(5);
    ctx.idp.answers.push(granted());
    expect((await s.check(id)).json).toEqual({ status: 'failed', error: 'exists' });
    expect((await accounts())[0].auth_pass).toBe('p');
  });
});

describe('the pace Microsoft asks for', () => {
  it('does not ask before the interval, however often the client checks', async () => {
    const ctx = build();
    const s = await ctx.as(ann);
    const { id } = (await s.start()).json;
    ctx.tick(4);
    expect((await s.check(id)).json).toEqual({ status: 'pending', retryAfter: 1 });
    expect(ctx.idp.calls).toHaveLength(1);
    ctx.tick(1);
    ctx.idp.answers.push(PENDING);
    await Promise.all([s.check(id), s.check(id), s.check(id)]);
    await s.check(id);
    expect(ctx.idp.calls).toHaveLength(2);
  });

  it('slow_down adds five seconds for good', async () => {
    const ctx = build();
    const s = await ctx.as(ann);
    const { id } = (await s.start()).json;
    ctx.tick(5);
    ctx.idp.answers.push(refusal('slow_down'));
    expect((await s.check(id)).json).toEqual({ status: 'pending', retryAfter: 10 });
    ctx.tick(9);
    await s.check(id);
    expect(ctx.idp.calls).toHaveLength(2);
    ctx.tick(1);
    ctx.idp.answers.push(PENDING);
    expect((await s.check(id)).json).toEqual({ status: 'pending', retryAfter: 10 });
  });

  it('asks less often while Microsoft does not answer, then as before', async () => {
    const ctx = build();
    const s = await ctx.as(ann);
    const { id } = (await s.start()).json;
    const down = async (): Promise<never> => {
      throw new Error('ETIMEDOUT');
    };
    ctx.tick(5);
    ctx.idp.answers.push(down);
    expect((await s.check(id)).json.retryAfter).toBe(10);
    ctx.tick(10);
    ctx.idp.answers.push({ status: 503, body: {} });
    expect((await s.check(id)).json.retryAfter).toBe(20);
    ctx.tick(20);
    ctx.idp.answers.push(PENDING);
    expect((await s.check(id)).json.retryAfter).toBe(5);
  });
});

describe('a sign-in that ends otherwise', () => {
  it.each([
    ['authorization_declined', 'denied'],
    ['access_denied', 'denied'],
    ['expired_token', 'expired'],
    ['bad_verification_code', 'expired'],
    ['invalid_grant', 'expired'],
    ['invalid_client', 'exchange'],
  ])('%s: %s, and Microsoft is not asked again', async (error, code) => {
    const ctx = build();
    const s = await ctx.as(ann);
    const { id } = (await s.start()).json;
    ctx.tick(5);
    ctx.idp.answers.push(refusal(error));
    expect((await s.check(id)).json).toEqual({ status: 'failed', error: code });
    ctx.tick(60);
    expect((await s.check(id)).json).toEqual({ status: 'failed', error: code });
    expect(ctx.idp.calls).toHaveLength(2);
  });

  it('expires by itself, without asking', async () => {
    const ctx = build();
    const s = await ctx.as(ann);
    const { id } = (await s.start()).json;
    ctx.tick(900);
    expect((await s.check(id)).json).toEqual({ status: 'failed', error: 'expired' });
    expect(ctx.idp.calls).toHaveLength(1);
  });

  it('cancelled: nothing is linked, even when Microsoft was answering at that moment', async () => {
    const ctx = build();
    const s = await ctx.as(ann);
    const { id } = (await s.start()).json;
    ctx.tick(5);
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const real = ctx.idp.fetch;
    ctx.idp.answers.push(granted());
    const slow = (async (...args: Parameters<typeof fetch>) => {
      const res = await real(...args);
      await held;
      return res;
    }) as typeof fetch;
    (ctx.deps.oauth?.device as unknown as { doFetch: typeof fetch }).doFetch = slow;
    const checking = s.check(id);
    await new Promise((r) => setTimeout(r, 20));
    expect((await s.call('DELETE', `${PATH}/${id}`)).status).toBe(200);
    answer();
    expect((await checking).status).toBe(404);
    expect((await s.check(id)).status).toBe(404);
    expect((await s.call('DELETE', `${PATH}/${id}`)).status).toBe(404);
    expect(await accounts()).toHaveLength(0);
  });

  it('says so when Microsoft gives no code, or sends the person elsewhere than to Microsoft', async () => {
    const ctx = build();
    const s = await ctx.as(ann);
    for (const over of [
      { verification_uri: 'https://microsoft.com.evil.example/link' },
      { verification_uri: 'http://www.microsoft.com/link' },
      { verification_uri: 'javascript:alert(1)' },
      { user_code: '<b>' },
      { device_code: undefined },
    ]) {
      ctx.idp.answers.push({ body: { ...(CODE as { body: object }).body, ...over } });
      const r = await s.call('POST', PATH, {});
      expect(r.status).toBe(502);
      expect(r.json.code).toBe('provider');
    }
    ctx.idp.answers.push(refusal('unauthorized_client'));
    expect((await s.call('POST', PATH, {})).status).toBe(502);
  });
});

describe('who may use it', () => {
  it('answers only the session that started it', async () => {
    const ctx = build();
    const s = await ctx.as(ann);
    const { id } = (await s.start()).json;
    ctx.tick(5);
    for (const other of [await ctx.as(bob), await ctx.as(ann)]) {
      expect((await other.check(id)).status).toBe(404);
      expect((await other.call('DELETE', `${PATH}/${id}`)).status).toBe(404);
    }
    expect(ctx.idp.calls).toHaveLength(1);
    ctx.idp.answers.push(granted());
    expect((await s.check(id)).json.status).toBe('done');
  });

  it('keeps one sign-in per user: starting again ends the one before', async () => {
    const ctx = build();
    const s = await ctx.as(ann);
    const first = (await s.start()).json.id;
    const second = (await s.start()).json.id;
    ctx.tick(5);
    expect((await s.check(first)).status).toBe(404);
    ctx.idp.answers.push(PENDING);
    expect((await s.check(second)).json.status).toBe('pending');
  });

  it('refuses a locked screen, and links nothing when it was locked during the wait', async () => {
    const ctx = build();
    const s = await ctx.as(ann);
    const { id } = (await s.start()).json;
    ctx.tick(5);
    ctx.idp.answers.push(granted());
    const stored = ctx.deps.sessions.sessions.get(s.id);
    if (!stored) throw new Error('no session');
    const real = ctx.idp.fetch;
    // The screen locks while Microsoft answers.
    (ctx.deps.oauth?.device as unknown as { doFetch: typeof fetch }).doFetch = (async (
      ...args: Parameters<typeof fetch>
    ) => {
      stored.data.locked = true;
      return real(...args);
    }) as typeof fetch;
    expect((await s.check(id)).json).toEqual({ status: 'failed', error: 'locked' });
    expect(await accounts()).toHaveLength(0);
    expect((await s.call('POST', PATH, {})).status).toBe(423);
    expect((await s.check(id)).status).toBe(423);
  });

  it('needs a session and the CSRF header', async () => {
    const ctx = build();
    const s = await ctx.as(ann);
    const cookie = await loginCookie(ctx.deps, { userId: ann }, s.id);
    const bare = (headers: Record<string, string>) =>
      ctx.app.request(PATH, { method: 'POST', headers, body: '{}' });
    expect((await bare({ 'X-Requested-With': 'Plimail', 'content-type': 'application/json' })).status).toBe(
      401,
    );
    expect((await bare({ cookie, 'content-type': 'application/json' })).status).toBe(403);
    expect(ctx.idp.calls).toHaveLength(0);
  });

  it('limits the starts per user and minute', async () => {
    const ctx = build();
    const s = await ctx.as(ann);
    for (let i = 0; i < STARTS_PER_MINUTE; i++) expect((await s.start()).status).toBe(200);
    const r = await s.call('POST', PATH, {});
    expect(r.status).toBe(429);
    expect(r.json.code).toBe('limit');
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await (await ctx.as(bob)).start()).status).toBe(200);
  });

  it('the release ships its Microsoft app, with no secret', () => {
    expect(isShipped(BUILTIN_APPS.microsoft, 'microsoft')).toBe(true);
    expect(BUILTIN_APPS.microsoft).toEqual({
      clientId: expect.stringMatching(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/),
    });
  });

  it('is not offered in a build with a placeholder, nor in a shadow run', async () => {
    for (const ctx of [build({ builtin: NO_APP }), build({ env: { OAUTH_REFRESH_DISABLED: '1' } })]) {
      const r = await (await ctx.as(ann)).call('POST', PATH, {});
      expect(r.status).toBe(409);
      expect(r.json.code).toBe('not_configured');
      expect(ctx.idp.calls).toHaveLength(0);
    }
  });
});

describe('signing in again', () => {
  async function linked(ctx: ReturnType<typeof build>, user = ann, claims = {}) {
    const s = await ctx.as(user);
    const { id } = (await s.start()).json;
    ctx.tick(5);
    ctx.idp.answers.push(granted(claims));
    return { s, accountId: (await s.check(id)).json.accountId as string };
  }

  it('renews the account, and refuses another one', async () => {
    const ctx = build();
    const { s, accountId } = await linked(ctx);
    await t.pool.query(
      `UPDATE email_accounts SET sync_error = 'x', sync_error_code = 'oauth_reauth', oauth_refresh_token = 'old'`,
    );
    const wrong = (await s.start({ accountId })).json.id;
    ctx.tick(5);
    ctx.idp.answers.push(
      granted({
        preferred_username: 'paul@hotmail.com',
        email: 'paul@hotmail.com',
        oid: 'bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee',
      }),
    );
    expect((await s.check(wrong)).json).toEqual({
      status: 'failed',
      error: 'wrong_account',
      signedInAs: 'paul@hotmail.com',
      expected: 'marie@outlook.com',
    });
    // The same address, but another person at Microsoft.
    const other = (await s.start({ accountId })).json.id;
    ctx.tick(5);
    ctx.idp.answers.push(granted({ oid: 'cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee' }));
    expect((await s.check(other)).json.error).toBe('wrong_account');
    expect((await accounts())[0].oauth_refresh_token).toBe('old');

    const right = (await s.start({ accountId })).json.id;
    ctx.tick(5);
    ctx.idp.answers.push(granted());
    expect((await s.check(right)).json).toMatchObject({ status: 'done', accountId, created: false });
    const [row] = await accounts();
    expect(row.sync_error_code).toBeNull();
    expect(decrypt(row.oauth_refresh_token, KEY)).toBe('REFRESH-SECRET');
    expect(ctx.deps.engine.calls).toContainEqual({ method: 'reconnect', args: [accountId] });
  });

  it('refuses the account of someone else, or not of Microsoft', async () => {
    const ctx = build();
    const { accountId } = await linked(ctx, bob);
    const google = (
      await t.pool.query(
        `INSERT INTO email_accounts (user_id, name, email_address, oauth_provider) VALUES ($1, 'g', 'a@gmail.com', 'google') RETURNING id`,
        [ann],
      )
    ).rows[0].id;
    const s = await ctx.as(ann);
    const before = ctx.idp.calls.length;
    for (const id of [accountId, google, 'not-a-uuid']) {
      const r = await s.call('POST', PATH, { accountId: id });
      expect(r.status).toBe(404);
      expect(r.json.code).toBe('account_not_found');
    }
    expect(ctx.idp.calls).toHaveLength(before);
  });

  it('the reconnect link of a personal account opens the page with a code, that of a work account Microsoft', async () => {
    const ctx = build({ config: ownApp('common') });
    // A personal account whose address is not one of Microsoft's: known by the tenant it signed in with.
    const { s, accountId } = await linked(ctx, ann, {
      preferred_username: 'marie@gmail.com',
      email: 'marie@gmail.com',
    });
    const open = (id: string) => s.call('GET', `/oauth/microsoft?accountId=${id}`);
    expect((await open(accountId)).headers.get('location')).toBe(`/settings/accounts?signin=${accountId}`);
    const add = async (email: string) =>
      (
        await t.pool.query(
          `INSERT INTO email_accounts (user_id, name, email_address, oauth_provider, oauth_client_id, oauth_tenant_id)
           VALUES ($1, 'x', $2, 'microsoft', 'own-ms-id', 'common') RETURNING id`,
          [ann, email],
        )
      ).rows[0].id as string;
    const old = await add('old@hotmail.fr');
    expect((await open(old)).headers.get('location')).toBe(`/settings/accounts?signin=${old}`);
    const work = await add('ann@contoso.example');
    expect((await open(work)).headers.get('location')).toContain('https://login.microsoftonline.com/common/');
  });

  it('refreshes with the client the account recorded, without a secret, whatever app the instance has', async () => {
    const ctx = build();
    const { accountId } = await linked(ctx);
    const own = await t.pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, oauth_provider, oauth_client_id, oauth_tenant_id, oauth_refresh_token, oauth_token_expiry)
       VALUES ($1, 'w', 'ann@contoso.example', 'microsoft', 'own-ms-id', 'contoso.example', $2, NOW()) RETURNING id`,
      [ann, encrypt('own-refresh', KEY)],
    );
    const answer = { body: { access_token: 'new', refresh_token: 'rotated', expires_in: 3600 } };
    const idp = fakeIdp([answer, answer]);
    const tokens = createTokenProvider({
      store: new PgOAuthTokenStore(t.db),
      clients: {
        google: {},
        microsoft: { clientId: 'own-ms-id', clientSecret: 'own-secret', tenantId: 'contoso.example' },
      },
      encryptionKey: KEY,
      log: { info() {}, warn() {}, error() {} },
      fetch: idp.fetch,
      env: {},
    });
    expect(await tokens.getAccessToken(accountId, { forceRefresh: true })).toBe('new');
    expect(idp.calls[0]?.url).toBe(TOKEN_URL);
    expect(idp.calls[0]?.form).toMatchObject({ client_id: APP_ID, refresh_token: 'REFRESH-SECRET' });
    expect('client_secret' in (idp.calls[0]?.form ?? {})).toBe(false);
    // An account linked with the instance's own app keeps going too.
    await tokens.getAccessToken(own.rows[0].id, { forceRefresh: true });
    expect(idp.calls[1]?.form).toMatchObject({ client_id: 'own-ms-id', client_secret: 'own-secret' });
  });
});

describe('what the first screen is told to show (accounts.autodiscover)', () => {
  const ask = async (ctx: ReturnType<typeof build>, email: string, mx = '') => {
    ctx.deps.mailAccounts.fetchText = async () => null;
    ctx.deps.mailAccounts.discoveryDns = {
      resolveSrv: async () => [],
      resolveMx: async () => (mx ? [{ exchange: mx, priority: 1 }] : []),
      resolveTxt: async () => [],
      resolve4: async () => [],
      resolve6: async () => [],
    };
    const { signIn, oauthAvailable, microsoftAccount } = (
      await (await ctx.as(ann)).call('POST', '/api/accounts/autodiscover', { email })
    ).json;
    return [signIn, oauthAvailable, microsoftAccount];
  };
  const M365 = 'corp-example.mail.protection.outlook.com';

  it('a personal account: the code, whatever app the instance has', async () => {
    for (const config of [{}, ownApp('common'), ownApp('contoso.example')]) {
      const ctx = build({ config });
      for (const email of ['a@outlook.com', 'a@hotmail.fr', 'a@live.com', 'a@msn.com'])
        expect(await ask(ctx, email)).toEqual(['code', false, 'personal']);
      expect(await ask(ctx, 'a@hotmail.pt', 'hotmail-pt.olc.protection.outlook.com.')).toEqual([
        'code',
        false,
        'personal',
      ]);
    }
  });

  it('a work account: Microsoft’s page with the instance’s own app, else nothing', async () => {
    expect(await ask(build(), 'a@corp.example', M365)).toEqual(['unavailable', false, 'work']);
    expect(await ask(build({ config: ownApp('consumers') }), 'a@corp.example', M365)).toEqual([
      'unavailable',
      false,
      'work',
    ]);
    expect(await ask(build({ config: ownApp('common') }), 'a@corp.example', M365)).toEqual([
      'redirect',
      true,
      'work',
    ]);
  });

  it('in a build without its app, a personal account needs one of the instance that takes it', async () => {
    const builtin = NO_APP;
    expect(await ask(build({ builtin }), 'a@outlook.com')).toEqual(['unavailable', false, 'personal']);
    expect(await ask(build({ builtin, config: ownApp('common') }), 'a@outlook.com')).toEqual([
      'redirect',
      true,
      'personal',
    ]);
    expect(await ask(build({ builtin, config: ownApp('contoso.example') }), 'a@outlook.com')).toEqual([
      'unavailable',
      false,
      'personal',
    ]);
  });

  it('Google asks for a password until a Google client is set, and any other address always', async () => {
    expect(await ask(build(), 'a@gmail.com')).toEqual(['password', false, null]);
    const config = signInConfig(
      { google: { clientId: 'g', clientSecret: 's' }, microsoft: { tenantId: 'common' } },
      'https://mail.example.test',
    );
    expect(await ask(build({ config }), 'a@gmail.com')).toEqual(['redirect', true, null]);
    expect(await ask(build({ config }), 'a@plain.example')).toEqual(['password', false, null]);
  });
});
