// The OAuth sign-in end to end on a real schema (PGlite): start, the provider (a fake token endpoint, never
// the network), callback, the linked account, then the token refresh on the same row.
import { decrypt, encrypt } from '@plimail/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fakeIdp, googleClaims, idToken, microsoftClaims, TEST_MS_TENANT } from '../oauth/idp.testkit.ts';
import { createOAuthSignIn, PgOAuthLinkStore } from '../oauth/service.ts';
import { signInConfig } from '../oauth/signin.ts';
import { createTokenProvider, type OAuthClients, PgOAuthTokenStore } from '../oauth/tokens.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  createTestApp,
  createTestDeps,
  jsonOf,
  loginCookie,
  TEST_ENCRYPTION_KEY,
  type TestDeps,
} from '../testing.ts';
import { FLOW_TTL_MS, MAX_FLOWS } from './oauth.ts';

const KEY = TEST_ENCRYPTION_KEY;
const APP = 'https://mail.example.test';
const silent = { info() {}, warn() {}, error() {} };
const clients: OAuthClients = {
  google: { clientId: 'g-id', clientSecret: 'g-secret' },
  microsoft: { clientId: 'ms-id', tenantId: TEST_MS_TENANT },
};

let t: TestDb;
let ann: string;
let bob: string;
beforeAll(async () => {
  t = await createTestDb();
  ann = (await t.pool.query(`INSERT INTO users (username, password_hash) VALUES ('ann', 'x') RETURNING id`))
    .rows[0].id;
  bob = (await t.pool.query(`INSERT INTO users (username, password_hash) VALUES ('bob', 'x') RETURNING id`))
    .rows[0].id;
});
afterAll(() => t.close());
beforeEach(async () => {
  await t.pool.query('DELETE FROM email_accounts');
});

type Ctx = { deps: TestDeps; app: ReturnType<typeof createTestApp>['app']; idp: ReturnType<typeof fakeIdp> };

function build(opts: { appUrl?: string; oauth?: boolean } = {}): Ctx {
  const deps = createTestDeps({ appUrl: opts.appUrl ?? APP }, t.db);
  deps.users.add(ann);
  deps.users.add(bob);
  const idp = fakeIdp();
  if (opts.oauth !== false) {
    deps.oauth = createOAuthSignIn({
      config: signInConfig(clients, deps.config.appUrl),
      store: new PgOAuthLinkStore(t.db, KEY),
      encryptionKey: KEY,
      log: silent,
      fetch: idp.fetch,
      env: {},
    });
  }
  return { deps, app: createTestApp(deps).app, idp };
}

async function session(ctx: Ctx, userId: string, id = `s-${Math.random()}`) {
  return { id, cookie: await loginCookie(ctx.deps, { userId }, id) };
}

const get = (ctx: Ctx, path: string, cookie?: string) =>
  ctx.app.request(path, { headers: cookie ? { cookie } : {}, redirect: 'manual' });

/** Starts a flow and returns the provider URL's query. */
async function start(ctx: Ctx, cookie: string, provider: 'google' | 'microsoft', query = '') {
  const res = await get(ctx, `/oauth/${provider}${query}`, cookie);
  expect(res.status).toBe(302);
  return new URL(res.headers.get('location') as string);
}

function grant(
  ctx: Ctx,
  provider: 'google' | 'microsoft',
  nonce: string,
  over: Record<string, unknown> = {},
) {
  const claims =
    provider === 'google' ? googleClaims({ nonce, ...over }) : microsoftClaims({ nonce, ...over });
  ctx.idp.answers.push({
    body: {
      access_token: `${provider}-access`,
      refresh_token: `${provider}-refresh`,
      expires_in: 3600,
      id_token: idToken(claims),
      ...(provider === 'google' ? { scope: 'openid email https://mail.google.com/' } : {}),
    },
  });
}

async function callback(
  ctx: Ctx,
  cookie: string | undefined,
  provider: 'google' | 'microsoft',
  q: Record<string, string>,
) {
  const res = await get(ctx, `/oauth/${provider}/callback?${new URLSearchParams(q)}`, cookie);
  expect(res.status).toBe(302);
  return res.headers.get('location') as string;
}

/** A complete sign-in; returns the redirect and the outcome. */
async function signIn(
  ctx: Ctx,
  cookie: string,
  provider: 'google' | 'microsoft',
  startQuery = '',
  claims = {},
) {
  const auth = await start(ctx, cookie, provider, startQuery);
  grant(ctx, provider, auth.searchParams.get('nonce') as string, claims);
  const location = await callback(ctx, cookie, provider, {
    code: 'the-code',
    state: auth.searchParams.get('state') as string,
  });
  const result = (await jsonOf(await get(ctx, '/oauth/result', cookie))).result;
  return { auth, location, result };
}

const accounts = async () => (await t.pool.query('SELECT * FROM email_accounts ORDER BY created_at')).rows;

describe('integrations.status', () => {
  it('says which providers are configured', async () => {
    const ctx = build();
    const { cookie } = await session(ctx, ann);
    const body = await jsonOf(await get(ctx, '/api/integrations/status', cookie));
    expect(body.google).toMatchObject({ configured: true, signIn: true });
    expect(body.microsoft).toMatchObject({ configured: true });
  });

  it('hides both without the service, and without an https APP_URL', async () => {
    for (const ctx of [build({ oauth: false }), build({ appUrl: 'http://mail.example.test' })]) {
      const { cookie } = await session(ctx, ann);
      const body = await jsonOf(await get(ctx, '/api/integrations/status', cookie));
      expect(body.google.configured).toBe(false);
      expect(body.microsoft.configured).toBe(false);
      const res = await get(ctx, '/oauth/google', cookie);
      expect(res.headers.get('location')).toBe('/?oauth_error=not_configured&oauth_result=1');
    }
  });

  it('needs a session', async () => {
    const ctx = build();
    expect((await get(ctx, '/api/integrations/status')).status).toBe(401);
    expect((await get(ctx, '/oauth/google')).status).toBe(401);
  });
});

describe('start', () => {
  it('keeps the flow in the session, with a PKCE challenge of its verifier', async () => {
    const ctx = build();
    const { id, cookie } = await session(ctx, ann);
    const auth = await start(ctx, cookie, 'google');
    expect(auth.searchParams.get('redirect_uri')).toBe(`${APP}/oauth/google/callback`);
    const flows = ctx.deps.sessions.sessions.get(id)?.data.oauthFlows as Record<string, { userId: string }>;
    const state = auth.searchParams.get('state') as string;
    expect(flows[state]?.userId).toBe(ann);
    expect(auth.toString()).not.toContain((flows[state] as unknown as { verifier: string }).verifier);
  });

  it('keeps at most a few pending flows', async () => {
    const ctx = build();
    const { id, cookie } = await session(ctx, ann);
    for (let i = 0; i < MAX_FLOWS + 3; i++) await start(ctx, cookie, 'microsoft');
    expect(Object.keys(ctx.deps.sessions.sessions.get(id)?.data.oauthFlows as object)).toHaveLength(
      MAX_FLOWS,
    );
  });

  it('refuses when the page shows another user than the session (multi-session)', async () => {
    const ctx = build();
    const { cookie } = await session(ctx, ann);
    const res = await get(ctx, `/oauth/google?user=${bob}&from=settings`, cookie);
    expect(res.headers.get('location')).toBe('/settings/accounts?oauth_error=user_switched&oauth_result=1');
  });

  it('refuses a locked session', async () => {
    const ctx = build();
    const cookie = await loginCookie(ctx.deps, { userId: ann, locked: true });
    const res = await get(ctx, '/oauth/google', cookie);
    expect(res.headers.get('location')).toContain('oauth_error=locked');
  });

  it('refuses to repair an account that is not the user’s, or not of this provider', async () => {
    const ctx = build();
    const { cookie: bobCookie } = await session(ctx, bob);
    await signIn(ctx, bobCookie, 'google');
    const bobsAccount = (await accounts())[0].id;
    const { id, cookie } = await session(ctx, ann);
    for (const q of [`?accountId=${bobsAccount}`, '?accountId=not-a-uuid']) {
      const res = await get(ctx, `/oauth/google${q}`, cookie);
      expect(res.headers.get('location')).toContain('oauth_error=account_not_found');
    }
    expect(ctx.deps.sessions.sessions.get(id)?.data.oauthFlows).toBeUndefined();
    const res = await get(ctx, `/oauth/microsoft?accountId=${bobsAccount}`, bobCookie);
    expect(res.headers.get('location')).toContain('oauth_error=account_not_found');
  });
});

describe('callback', () => {
  it('links a new Google account with its tokens encrypted, then starts it', async () => {
    const ctx = build();
    const { cookie } = await session(ctx, ann);
    const { location, result } = await signIn(ctx, cookie, 'google', '?from=settings');
    expect(location).toBe('/settings/accounts?oauth_success=google&oauth_result=1');
    const [row] = await accounts();
    expect(result).toEqual({
      ok: true,
      provider: 'google',
      accountId: row.id,
      email: 'ann@gmail.com',
      created: true,
    });
    expect(row).toMatchObject({
      user_id: ann,
      email_address: 'ann@gmail.com',
      name: 'Ann',
      oauth_provider: 'google',
      imap_host: 'imap.gmail.com',
      smtp_host: 'smtp.gmail.com',
      auth_user: 'ann@gmail.com',
      auth_pass: null,
    });
    expect(row.oauth_access_token).not.toContain('google-access');
    expect(decrypt(row.oauth_access_token, KEY)).toBe('google-access');
    expect(decrypt(row.oauth_refresh_token, KEY)).toBe('google-refresh');
    expect(ctx.idp.calls[0]?.form).toMatchObject({ code: 'the-code', client_secret: 'g-secret' });
    expect(ctx.idp.calls[0]?.form.code_verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(ctx.deps.engine.calls).toContainEqual({ method: 'start', args: [row.id] });
    // read once
    expect((await jsonOf(await get(ctx, '/oauth/result', cookie))).result).toBeNull();
  });

  it('links a Microsoft account as a public client (no secret configured)', async () => {
    const ctx = build();
    const { cookie } = await session(ctx, ann);
    await signIn(ctx, cookie, 'microsoft');
    const [row] = await accounts();
    expect(row).toMatchObject({
      oauth_provider: 'microsoft',
      email_address: 'bob@contoso.example',
      imap_host: 'outlook.office365.com',
      oauth_public_client: true,
      oauth_client_id: 'ms-id',
      oauth_tenant_id: TEST_MS_TENANT,
    });
    expect(ctx.idp.calls[0]?.form.client_secret).toBeUndefined();
  });

  it('refuses a state that is not in this session (CSRF), and calls no provider', async () => {
    const ctx = build();
    const { cookie } = await session(ctx, ann);
    await start(ctx, cookie, 'google');
    const location = await callback(ctx, cookie, 'google', { code: 'x', state: 'forged' });
    expect(location).toBe('/?oauth_error=state&oauth_result=1');
    expect(ctx.idp.calls).toHaveLength(0);
    expect(await accounts()).toHaveLength(0);
  });

  it('refuses a replayed callback: the state is used once', async () => {
    const ctx = build();
    const { cookie } = await session(ctx, ann);
    const auth = await start(ctx, cookie, 'google');
    const state = auth.searchParams.get('state') as string;
    grant(ctx, 'google', auth.searchParams.get('nonce') as string);
    expect(await callback(ctx, cookie, 'google', { code: 'c', state })).toContain('oauth_success=google');
    expect(await callback(ctx, cookie, 'google', { code: 'c', state })).toContain('oauth_error=state');
    expect(ctx.idp.calls).toHaveLength(1);
  });

  it('refuses a callback in another user’s session (the code of one user pasted into another’s browser)', async () => {
    const ctx = build();
    const a = await session(ctx, ann);
    const b = await session(ctx, bob);
    const auth = await start(ctx, a.cookie, 'google');
    const location = await callback(ctx, b.cookie, 'google', {
      code: 'c',
      state: auth.searchParams.get('state') as string,
    });
    expect(location).toContain('oauth_error=state');
    expect(ctx.idp.calls).toHaveLength(0);
  });

  it('refuses a flow whose session switched to another user, and a flow of the other provider', async () => {
    const ctx = build();
    const { id, cookie } = await session(ctx, ann);
    const auth = await start(ctx, cookie, 'google');
    const state = auth.searchParams.get('state') as string;
    expect(await callback(ctx, cookie, 'microsoft', { code: 'c', state })).toContain('oauth_error=state');
    const again = await start(ctx, cookie, 'google');
    const stored = ctx.deps.sessions.sessions.get(id);
    if (stored) stored.data.userId = bob;
    const location = await callback(ctx, cookie, 'google', {
      code: 'c',
      state: again.searchParams.get('state') as string,
    });
    expect(location).toContain('oauth_error=state');
    expect(ctx.idp.calls).toHaveLength(0);
  });

  it('refuses an expired flow', async () => {
    const ctx = build();
    const { id, cookie } = await session(ctx, ann);
    const auth = await start(ctx, cookie, 'google');
    const flows = ctx.deps.sessions.sessions.get(id)?.data.oauthFlows as Record<string, { at: number }>;
    for (const f of Object.values(flows)) f.at -= FLOW_TTL_MS + 1;
    const location = await callback(ctx, cookie, 'google', {
      code: 'c',
      state: auth.searchParams.get('state') as string,
    });
    expect(location).toContain('oauth_error=state');
  });

  it('without a session: back to the app with only a code, nothing stored', async () => {
    const ctx = build();
    const location = await callback(ctx, undefined, 'google', { code: 'c', state: 's' });
    expect(location).toBe('/?oauth_error=session');
  });

  it('says denied when the user cancels at the provider', async () => {
    const ctx = build();
    const { cookie } = await session(ctx, ann);
    const auth = await start(ctx, cookie, 'google');
    const location = await callback(ctx, cookie, 'google', {
      error: 'access_denied',
      state: auth.searchParams.get('state') as string,
    });
    expect(location).toBe('/?oauth_error=denied&oauth_result=1');
    const r = await jsonOf(await get(ctx, '/oauth/result', cookie));
    expect(r.result).toEqual({ ok: false, provider: 'google', error: 'denied' });
  });

  it('refuses an id_token issued for another nonce', async () => {
    const ctx = build();
    const { cookie } = await session(ctx, ann);
    const auth = await start(ctx, cookie, 'google');
    grant(ctx, 'google', 'another-nonce');
    const location = await callback(ctx, cookie, 'google', {
      code: 'c',
      state: auth.searchParams.get('state') as string,
    });
    expect(location).toContain('oauth_error=identity');
    expect(await accounts()).toHaveLength(0);
  });

  it('signs an account in again (reauth): same row, new tokens, error cleared, reconnected', async () => {
    const ctx = build();
    const { cookie } = await session(ctx, ann);
    await signIn(ctx, cookie, 'google');
    const [first] = await accounts();
    await t.pool.query(
      `UPDATE email_accounts SET sync_error = 'invalid_grant', sync_error_code = 'oauth_reauth', oauth_refresh_token = $2 WHERE id = $1`,
      [first.id, encrypt('dead', KEY)],
    );
    const { auth, result } = await signIn(ctx, cookie, 'google', `?accountId=${first.id}`);
    expect(auth.searchParams.get('login_hint')).toBe('ann@gmail.com');
    expect(result).toMatchObject({ ok: true, accountId: first.id, created: false });
    const rows = await accounts();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ sync_error: null, sync_error_code: null });
    expect(decrypt(rows[0].oauth_refresh_token, KEY)).toBe('google-refresh');
    expect(ctx.deps.engine.calls).toContainEqual({ method: 'reconnect', args: [first.id] });
  });

  it('refuses a reauth signed in as another address', async () => {
    const ctx = build();
    const { cookie } = await session(ctx, ann);
    await signIn(ctx, cookie, 'google');
    const [first] = await accounts();
    const { location, result } = await signIn(ctx, cookie, 'google', `?accountId=${first.id}`, {
      email: 'other@gmail.com',
    });
    expect(location).toContain('oauth_error=wrong_account');
    expect(result).toEqual({
      ok: false,
      provider: 'google',
      error: 'wrong_account',
      signedInAs: 'other@gmail.com',
      expected: 'ann@gmail.com',
    });
    expect(await accounts()).toHaveLength(1);
  });

  it('refuses an address this user already has with a password', async () => {
    const ctx = build();
    const { cookie } = await session(ctx, ann);
    await t.pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, auth_pass) VALUES ($1, 'A', 'Ann@Gmail.com', 'imap.gmail.com', 'enc')`,
      [ann],
    );
    const { location } = await signIn(ctx, cookie, 'google');
    expect(location).toContain('oauth_error=exists');
    const rows = await accounts();
    expect(rows).toHaveLength(1);
    expect(rows[0].oauth_provider).toBeNull();
  });

  it('keeps each user’s account apart when two users link the same mailbox', async () => {
    const ctx = build();
    const a = await session(ctx, ann);
    const b = await session(ctx, bob);
    await signIn(ctx, a.cookie, 'google');
    await signIn(ctx, b.cookie, 'google');
    const rows = await accounts();
    expect(rows.map((r) => r.user_id).sort()).toEqual([ann, bob].sort());
  });
});

describe('tokens of a linked account', () => {
  it('are refreshed with the linked refresh token; invalid_grant marks the account to sign in again', async () => {
    const ctx = build();
    const { cookie } = await session(ctx, ann);
    await signIn(ctx, cookie, 'microsoft');
    const [row] = await accounts();
    const idp = fakeIdp([
      { body: { access_token: 'ms-access-2', refresh_token: 'ms-refresh-2', expires_in: 3600 } },
      { status: 400, body: { error: 'invalid_grant', error_description: 'AADSTS70008: expired' } },
    ]);
    let clock = Date.now();
    const provider = createTokenProvider({
      store: new PgOAuthTokenStore(t.db),
      clients,
      encryptionKey: KEY,
      log: silent,
      fetch: idp.fetch,
      env: {},
      // a forced refresh asked after the previous one ended refreshes again: the clock moves between calls
      now: () => (clock += 1000),
    });
    // the linked token is used while valid
    expect(await provider.getAccessToken(row.id, { forceRefresh: false })).toBe('microsoft-access');
    // AUTHENTICATE failed: forced refresh, public client (no secret), the linked refresh token
    expect(await provider.getAccessToken(row.id, { forceRefresh: true })).toBe('ms-access-2');
    expect(idp.calls[0]?.form).toMatchObject({ client_id: 'ms-id', refresh_token: 'microsoft-refresh' });
    expect(idp.calls[0]?.form.client_secret).toBeUndefined();
    await expect(provider.getAccessToken(row.id, { forceRefresh: true })).rejects.toThrow(/invalid_grant/);
    const [after] = await accounts();
    expect(after.sync_error_code).toBe('oauth_reauth');
  });
});

describe('revocation on delete', () => {
  it('revokes the Google grant when no other account uses it', async () => {
    const ctx = build();
    const { cookie } = await session(ctx, ann);
    await signIn(ctx, cookie, 'google');
    const [row] = await accounts();
    const run = await ctx.deps.oauth?.prepareRevoke(row.id);
    expect(run).toBeTypeOf('function');
    await t.pool.query('DELETE FROM email_accounts WHERE id = $1', [row.id]);
    ctx.idp.answers.push({ body: {} });
    await run?.();
    expect(ctx.idp.calls.at(-1)).toEqual({
      url: 'https://oauth2.googleapis.com/revoke',
      form: { token: 'google-refresh' },
    });
  });

  it('keeps a grant another user’s account still uses, and never revokes in the shadow run', async () => {
    const ctx = build();
    const a = await session(ctx, ann);
    const b = await session(ctx, bob);
    await signIn(ctx, a.cookie, 'google');
    await signIn(ctx, b.cookie, 'google');
    const [first] = await accounts();
    const run = await ctx.deps.oauth?.prepareRevoke(first.id);
    await t.pool.query('DELETE FROM email_accounts WHERE id = $1', [first.id]);
    const calls = ctx.idp.calls.length;
    await run?.();
    expect(ctx.idp.calls.length).toBe(calls);

    const shadow = createOAuthSignIn({
      config: {},
      store: new PgOAuthLinkStore(t.db, KEY),
      encryptionKey: KEY,
      log: silent,
      fetch: ctx.idp.fetch,
      env: { OAUTH_REFRESH_DISABLED: '1' },
    });
    const [second] = await accounts();
    const run2 = await shadow.prepareRevoke(second.id);
    await t.pool.query('DELETE FROM email_accounts WHERE id = $1', [second.id]);
    await run2?.();
    expect(ctx.idp.calls.length).toBe(calls);
  });

  it('has nothing to revoke for Microsoft', async () => {
    const ctx = build();
    const { cookie } = await session(ctx, ann);
    await signIn(ctx, cookie, 'microsoft');
    const [row] = await accounts();
    expect(await ctx.deps.oauth?.prepareRevoke(row.id)).toBeNull();
  });

  it('accounts.delete runs the revocation after the row is gone', async () => {
    const ctx = build();
    const order: string[] = [];
    const { cookie } = await session(ctx, ann);
    const acc = await ctx.deps.mailAccounts.store.insert(ann, {
      name: 'G',
      sender_name: null,
      email_address: 'ann@gmail.com',
      color: '#000',
      icon: null,
      protocol: 'imap',
      imap_host: 'imap.gmail.com',
      imap_port: 993,
      imap_tls: true,
      imap_skip_tls_verify: false,
      smtp_host: null,
      smtp_port: null,
      smtp_tls: null,
      auth_user: null,
      auth_pass: null,
      smtp_auth_user: null,
      smtp_auth_pass: null,
      signature: null,
      signature_enabled: false,
    });
    ctx.deps.mailAccounts.store.accounts.set(acc.id, { ...acc, oauth_provider: 'google' });
    if (ctx.deps.oauth) {
      ctx.deps.oauth.prepareRevoke = async (id) => {
        order.push(`prepare:${id}`);
        return async () => {
          order.push(`run:${ctx.deps.mailAccounts.store.accounts.has(id) ? 'present' : 'gone'}`);
        };
      };
    }
    const res = await ctx.app.request(`/api/accounts/${acc.id}`, {
      method: 'DELETE',
      headers: { cookie, 'X-Requested-With': 'Plimail' },
    });
    expect(res.status).toBe(200);
    expect(order).toEqual([`prepare:${acc.id}`, 'run:gone']);
  });
});
