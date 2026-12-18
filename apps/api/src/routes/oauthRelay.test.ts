// The built-in selfhostr apps, signed in through the relay (specs/api/oauth.md, "The selfhostr relay"), on a real
// schema (PGlite): the relay and the providers are fakes, never the network. The relay's own behaviour is tested
// in apps/oauth-relay.
import { createHash } from 'node:crypto';
import { encrypt } from '@plimail/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BUILTIN_APPS, type BuiltinApps, relayUrlFromEnv } from '../oauth/builtin.ts';
import { fakeIdp, googleClaims, idToken, microsoftClaims } from '../oauth/idp.testkit.ts';
import { createOAuthSignIn, PgOAuthLinkStore } from '../oauth/service.ts';
import { createOAuthSettings } from '../oauth/settings.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, TEST_ENCRYPTION_KEY } from '../testing.ts';

const KEY = TEST_ENCRYPTION_KEY;
const APP = 'https://mail.example.test';
const RELAY = 'https://relay.example.test';
const silent = { info() {}, warn() {}, error() {} };
// Dummy values only.
const APPS: BuiltinApps = {
  google: { clientId: 'dummy-builtin-google-id', clientSecret: 'dummy-builtin-google-secret' },
  microsoft: { clientId: 'dummy-builtin-ms-id' },
};

let t: TestDb;
let ann: string;
beforeAll(async () => {
  t = await createTestDb();
  ann = (await t.pool.query(`INSERT INTO users (username, password_hash) VALUES ('ann', 'x') RETURNING id`))
    .rows[0].id;
});
afterAll(() => t.close());
beforeEach(async () => {
  await t.pool.query('DELETE FROM email_accounts');
  await t.pool.query('DELETE FROM integration_config');
});

type Registered = { state: string; provider: string; origin: string };

async function build(
  opts: { env?: Record<string, string>; builtin?: BuiltinApps; relayStatus?: number } = {},
) {
  const deps = createTestDeps({ appUrl: APP }, t.db);
  deps.users.add(ann);
  const registered: Registered[] = [];
  const idp = fakeIdp();
  // One fetch for both: the relay's registration endpoint, else the (fake) token endpoint.
  const doFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url) === `${RELAY}/v1/states`) {
      if (opts.relayStatus === undefined || opts.relayStatus === 201)
        registered.push(JSON.parse(String(init?.body)) as Registered);
      if (opts.relayStatus === -1) throw new Error('connect ECONNREFUSED');
      return new Response('{}', { status: opts.relayStatus === -1 ? 500 : (opts.relayStatus ?? 201) });
    }
    return idp.fetch(url, init);
  }) as typeof fetch;
  const settings = createOAuthSettings({
    db: t.db,
    env: { OAUTH_RELAY_URL: RELAY, ...(opts.env ?? {}) },
    encryptionKey: KEY,
    appUrl: APP,
    log: silent,
    builtin: opts.builtin ?? APPS,
  });
  await settings.load();
  deps.oauthSettings = settings;
  deps.oauth = createOAuthSignIn({
    config: () => settings.signIn(),
    store: new PgOAuthLinkStore(t.db, KEY),
    encryptionKey: KEY,
    log: silent,
    fetch: doFetch,
    env: {},
  });
  const { app } = createTestApp(deps);
  const cookie = await loginCookie(deps, { userId: ann }, 's1');
  const get = (path: string) => app.request(path, { headers: { cookie }, redirect: 'manual' });
  return { deps, settings, idp, registered, get };
}

const claimsOf = (provider: 'google' | 'microsoft', nonce: string) =>
  provider === 'google'
    ? googleClaims({ nonce, aud: 'dummy-builtin-google-id' })
    : microsoftClaims({ nonce, aud: 'dummy-builtin-ms-id' });

describe('built-in app through the relay', () => {
  it.each(['google', 'microsoft'] as const)(
    '%s: registers the flow, redirects to the relay',
    async (provider) => {
      const { get, registered } = await build();
      const res = await get(`/oauth/${provider}`);
      expect(res.status).toBe(302);
      const auth = new URL(res.headers.get('location') as string);
      expect(auth.searchParams.get('client_id')).toBe(APPS[provider].clientId);
      expect(auth.searchParams.get('redirect_uri')).toBe(`${RELAY}/oauth/${provider}/callback`);
      expect(registered).toEqual([{ state: auth.searchParams.get('state'), provider, origin: APP }]);
    },
  );

  it.each([
    ['google', true],
    ['microsoft', false],
  ] as const)(
    '%s: the exchange is on the instance, with the verifier and the relay redirect_uri',
    async (provider, secret) => {
      const { get, idp } = await build();
      const auth = new URL((await get(`/oauth/${provider}`)).headers.get('location') as string);
      const nonce = auth.searchParams.get('nonce') as string;
      idp.answers.push({
        body: {
          access_token: 'a',
          refresh_token: 'r',
          expires_in: 3600,
          id_token: idToken(claimsOf(provider, nonce)),
          ...(provider === 'google' ? { scope: 'openid email https://mail.google.com/' } : {}),
        },
      });
      // What the relay does: the browser comes back to the instance's own callback with code and state.
      const back = await get(
        `/oauth/${provider}/callback?code=the-code&state=${auth.searchParams.get('state')}`,
      );
      expect(back.headers.get('location')).toContain('oauth_success');
      expect(idp.calls).toHaveLength(1);
      const form = idp.calls[0]?.form ?? {};
      expect(form.redirect_uri).toBe(`${RELAY}/oauth/${provider}/callback`);
      expect(form.code).toBe('the-code');
      expect(
        createHash('sha256')
          .update(form.code_verifier ?? '')
          .digest('base64url'),
      ).toBe(auth.searchParams.get('code_challenge'));
      expect(form.client_id).toBe(APPS[provider].clientId);
      expect('client_secret' in form).toBe(secret);
      const rows = (await t.pool.query('SELECT oauth_client_id, oauth_public_client FROM email_accounts'))
        .rows;
      expect(rows).toHaveLength(1);
      if (provider === 'microsoft')
        expect(rows[0]).toMatchObject({ oauth_client_id: 'dummy-builtin-ms-id', oauth_public_client: true });
    },
  );

  it('does not send the browser away when the relay refuses or is unreachable, and keeps no flow', async () => {
    for (const relayStatus of [503, -1]) {
      const { get } = await build({ relayStatus });
      const res = await get('/oauth/google');
      expect(res.status).toBe(302);
      const loc = new URL(res.headers.get('location') as string, APP);
      expect(loc.origin).toBe(APP);
      expect(loc.searchParams.get('oauth_error')).toBe('provider');
      // nothing was stored: a callback with any state finds no flow
      const back = await get('/oauth/google/callback?code=c&state=whatever');
      expect(new URL(back.headers.get('location') as string, APP).searchParams.get('oauth_error')).toBe(
        'state',
      );
    }
  });

  it('reports the built-in app on the admin page, with the relay redirect URI and no secret', async () => {
    const { settings } = await build();
    const view = settings.view();
    expect(view.google).toMatchObject({
      source: 'builtin',
      clientId: 'dummy-builtin-google-id',
      secretSet: false,
      configured: true,
      redirectUri: `${RELAY}/oauth/google/callback`,
    });
    expect(view.microsoft).toMatchObject({ source: 'builtin', tenantId: 'common' });
    expect(JSON.stringify(view)).not.toContain('dummy-builtin-google-secret');
  });
});

describe('priority', () => {
  const ENV = {
    GOOGLE_CLIENT_ID: 'env-g-id',
    GOOGLE_CLIENT_SECRET: 'env-g-secret',
    MS_CLIENT_ID: 'env-ms-id',
  };

  it('the environment wins: its client, the instance redirect URI, the relay never called', async () => {
    const { get, registered, settings } = await build({ env: ENV });
    for (const provider of ['google', 'microsoft'] as const) {
      const auth = new URL((await get(`/oauth/${provider}`)).headers.get('location') as string);
      expect(auth.searchParams.get('client_id')).toBe(provider === 'google' ? 'env-g-id' : 'env-ms-id');
      expect(auth.searchParams.get('redirect_uri')).toBe(`${APP}/oauth/${provider}/callback`);
    }
    expect(registered).toEqual([]);
    expect(settings.view().google.source).toBe('environment');
  });

  it('a half-set client of the environment is never completed with the built-in one', async () => {
    const { settings } = await build({ env: { GOOGLE_CLIENT_ID: 'env-g-id' } });
    expect(settings.signIn().google).toBeUndefined();
    expect(settings.clients.google).toEqual({ clientId: 'env-g-id', clientSecret: undefined });
  });

  it('a client saved by an older version wins over the built-in one, and without the row the built-in one is back', async () => {
    const { settings } = await build();
    await t.pool.query(`INSERT INTO integration_config (provider, config) VALUES ('google', $1)`, [
      JSON.stringify({ clientId: 'saved-g-id', clientSecret: encrypt('saved-g-secret', KEY) }),
    ]);
    await settings.load();
    expect(settings.signIn().google).toMatchObject({
      clientId: 'saved-g-id',
      redirectUri: `${APP}/oauth/google/callback`,
    });
    expect(settings.signIn().google?.relay).toBeUndefined();
    await t.pool.query(`DELETE FROM integration_config`);
    await settings.load();
    expect(settings.signIn().google).toMatchObject({
      clientId: 'dummy-builtin-google-id',
      redirectUri: `${RELAY}/oauth/google/callback`,
      relay: { url: RELAY, origin: APP },
    });
  });

  it('the token refresh uses the same built-in client', async () => {
    const { settings } = await build();
    expect(settings.clients.google).toMatchObject({
      clientId: 'dummy-builtin-google-id',
      clientSecret: 'dummy-builtin-google-secret',
      builtin: true,
    });
  });
});

describe('when the built-in apps are not offered', () => {
  it.each([
    'off',
    '',
    'false',
    'ftp://x.example',
    'http://relay.example.test',
    'https://relay.example.test/path',
  ])('OAUTH_RELAY_URL=%j', async (value) => {
    const { settings } = await build({ env: { OAUTH_RELAY_URL: value } });
    expect(settings.signIn()).toEqual({});
  });

  it('the placeholders of the source tree are never offered', async () => {
    const { settings } = await build({ builtin: BUILTIN_APPS });
    expect(settings.signIn()).toEqual({});
    expect(settings.view().google.source).toBe('none');
  });

  it('needs a usable APP_URL as before', async () => {
    const settings = createOAuthSettings({
      db: t.db,
      env: { OAUTH_RELAY_URL: RELAY },
      encryptionKey: KEY,
      appUrl: 'http://mail.example.test',
      log: silent,
      builtin: APPS,
    });
    expect(settings.signIn()).toEqual({});
  });
});

describe('relayUrlFromEnv', () => {
  it('defaults to the selfhostr relay and parses an origin', () => {
    expect(relayUrlFromEnv(undefined)).toBe('https://auth.selfhostr.io');
    expect(relayUrlFromEnv(' https://relay.example.test/ ')).toBe('https://relay.example.test');
    expect(relayUrlFromEnv('http://localhost:3002')).toBe('http://localhost:3002');
    expect(relayUrlFromEnv('https://u:p@relay.example.test')).toBeNull();
  });
});

describe('admin page', () => {
  it('lists the built-in source through the route', async () => {
    const { deps, settings } = await build();
    deps.users.add('admin', true);
    const { app } = createTestApp(deps);
    const cookie = await loginCookie(deps, { userId: 'admin' });
    const body = await jsonOf(await app.request('/api/integrations', { headers: { cookie } }));
    expect(body.google.source).toBe('builtin');
    expect(settings.view().google.redirectUri).toBe(body.google.redirectUri);
  });
});
