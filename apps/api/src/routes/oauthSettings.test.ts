// The Google and Microsoft OAuth clients (integrations.*): the environment, or a row of `integration_config`, on a
// real schema (PGlite). An admin sets Microsoft's; Google's is only read.
import { decrypt, encrypt } from '@plimail/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createOAuthSignIn, PgOAuthLinkStore } from '../oauth/service.ts';
import { createOAuthSettings, type OAuthSettings } from '../oauth/settings.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, TEST_ENCRYPTION_KEY } from '../testing.ts';

const KEY = TEST_ENCRYPTION_KEY;
const APP = 'https://mail.example.test';
const XRW = { 'X-Requested-With': 'Plimail', 'content-type': 'application/json' };
const silent = { info() {}, warn() {}, error() {} };
const ENV = {
  GOOGLE_CLIENT_ID: 'env-google.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'env-google-secret',
  MS_CLIENT_ID: 'env-ms-id',
  MS_CLIENT_SECRET: 'env-ms-secret',
  MS_TENANT_ID: 'contoso.onmicrosoft.com',
};

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());
beforeEach(async () => {
  await t.pool.query('DELETE FROM integration_config');
});

async function build(env: Record<string, string> = {}) {
  const deps = createTestDeps({ appUrl: APP }, t.db);
  const settings: OAuthSettings = createOAuthSettings({
    db: t.db,
    env,
    encryptionKey: KEY,
    appUrl: APP,
    log: silent,
  });
  await settings.load();
  // As main.ts wires them: the sign-in reads the settings' offer at each request.
  deps.oauthSettings = settings;
  deps.oauth = createOAuthSignIn({
    config: () => settings.signIn(),
    store: new PgOAuthLinkStore(t.db, KEY),
    encryptionKey: KEY,
    log: silent,
    env: {},
  });
  deps.users.add('admin', true);
  deps.users.add('user', false);
  const { app } = createTestApp(deps);
  const admin = await loginCookie(deps, { userId: 'admin' });
  const user = await loginCookie(deps, { userId: 'user' });
  const call = (method: string, path: string, cookie: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { cookie, ...XRW },
      redirect: 'manual',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { deps, settings, app, admin, user, call };
}

const rows = async () =>
  (await t.pool.query('SELECT provider, config, user_id FROM integration_config')).rows;

describe('integrations: admin only', () => {
  it('answers 403 to a signed-in user who is not an admin, and 401 without a session', async () => {
    const { app, call, user } = await build();
    expect((await call('GET', '/api/integrations', user)).status).toBe(403);
    expect((await app.request('/api/integrations')).status).toBe(401);
  });
});

describe('integrations: the instance’s own Microsoft app', () => {
  const PATH = '/api/integrations/microsoft';

  it('is for administrators, and Google has no such route', async () => {
    const { call, user, admin } = await build();
    expect((await call('PUT', PATH, user, { clientId: 'x' })).status).toBe(403);
    expect((await call('DELETE', PATH, user)).status).toBe(403);
    expect((await call('PUT', '/api/integrations/google', admin, { clientId: 'x' })).status).toBe(404);
    expect(await rows()).toHaveLength(0);
  });

  it('is saved with its secret encrypted, never sent back, and used at once', async () => {
    const { call, admin, settings } = await build();
    expect((await call('GET', '/oauth/microsoft', admin)).headers.get('location')).toContain(
      'not_configured',
    );
    const res = await call('PUT', PATH, admin, {
      clientId: ' app-1 ',
      clientSecret: 'the-secret-value',
      tenantId: 'contoso.example',
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain('the-secret-value');
    expect(JSON.parse(text).microsoft).toMatchObject({
      clientId: 'app-1',
      secretSet: true,
      tenantId: 'contoso.example',
      source: 'settings',
      configured: true,
      redirectUri: `${APP}/oauth/microsoft/callback`,
    });
    const [row] = await rows();
    expect(row.config.clientSecret).toMatch(/^enc:/);
    expect(decrypt(row.config.clientSecret, KEY)).toBe('the-secret-value');
    expect(row.user_id).toBeNull();
    // The refresh of the tokens reads the same object.
    expect(settings.clients.microsoft).toMatchObject({ clientId: 'app-1', clientSecret: 'the-secret-value' });
    const start = await call('GET', '/oauth/microsoft', admin);
    expect(start.headers.get('location')).toContain(
      'https://login.microsoftonline.com/contoso.example/oauth2/v2.0/authorize?client_id=app-1',
    );
  });

  it('keeps what is not sent, and drops the secret and the tenant with the application', async () => {
    const { call, admin, settings } = await build();
    const put = (body: object) => call('PUT', PATH, admin, body);
    await put({ clientId: 'app-1', clientSecret: 's-1', tenantId: 'contoso.example' });
    await put({ clientId: 'app-1', tenantId: '' });
    expect(settings.clients.microsoft).toEqual({
      clientId: 'app-1',
      clientSecret: 's-1',
      tenantId: 'common',
    });
    await put({ clientId: 'app-1', clientSecret: null });
    expect(settings.clients.microsoft.clientSecret).toBeUndefined();
    await put({ clientId: 'app-1', clientSecret: 's-2', tenantId: 'contoso.example' });
    await put({ clientId: 'app-2' });
    expect(settings.clients.microsoft).toEqual({
      clientId: 'app-2',
      clientSecret: undefined,
      tenantId: 'common',
    });
  });

  it('takes over the environment’s app when it is the same one, and gives it back when removed', async () => {
    const { call, admin, settings } = await build(ENV);
    await call('PUT', PATH, admin, { clientId: 'env-ms-id', tenantId: 'other.example' });
    expect(settings.clients.microsoft).toEqual({
      clientId: 'env-ms-id',
      clientSecret: 'env-ms-secret',
      tenantId: 'other.example',
    });
    expect((await jsonOf(await call('DELETE', PATH, admin))).microsoft).toMatchObject({
      source: 'environment',
      tenantId: 'contoso.onmicrosoft.com',
    });
    expect(await rows()).toHaveLength(0);
  });

  it('refuses an ID or a directory that cannot be one', async () => {
    const { call, admin } = await build();
    for (const [body, code] of [
      [{ clientId: '  ' }, 'client_id'],
      [{ clientId: 'a b' }, 'client_id'],
      [{ clientId: 'app', tenantId: 'a/b' }, 'tenant'],
    ] as const) {
      const res = await call('PUT', PATH, admin, body);
      expect(res.status).toBe(400);
      expect((await jsonOf(res)).code).toBe(code);
    }
    expect(await rows()).toHaveLength(0);
  });
});

describe('integrations: what is read', () => {
  it('lists the environment when nothing is saved, without the secret', async () => {
    const { call, admin } = await build(ENV);
    const text = await (await call('GET', '/api/integrations', admin)).text();
    expect(text).not.toContain('env-google-secret');
    const list = JSON.parse(text);
    expect(list.google).toMatchObject({
      clientId: ENV.GOOGLE_CLIENT_ID,
      source: 'environment',
      secretSet: true,
      configured: true,
      redirectUri: `${APP}/oauth/google/callback`,
    });
    expect(list.microsoft).toMatchObject({ clientId: 'env-ms-id', tenantId: 'contoso.onmicrosoft.com' });
  });

  it('keeps using a client saved by an older version, over the environment, whole provider', async () => {
    const secret = 'GOCSPX-the-real-secret-value';
    await t.pool.query(`INSERT INTO integration_config (provider, config) VALUES ('google', $1)`, [
      JSON.stringify({ clientId: 'db-g-id', clientSecret: encrypt(secret, KEY) }),
    ]);
    await t.pool.query(`INSERT INTO integration_config (provider, config) VALUES ('microsoft', $1)`, [
      JSON.stringify({ clientId: 'db-ms-id' }),
    ]);
    const { call, admin, settings } = await build(ENV);
    expect(settings.clients.google).toEqual({ clientId: 'db-g-id', clientSecret: secret });
    // The environment's secret and tenant do not go with the saved client.
    expect(settings.clients.microsoft.clientSecret).toBeUndefined();
    expect(settings.clients.microsoft.tenantId).toBe('common');
    const text = await (await call('GET', '/api/integrations', admin)).text();
    expect(text).not.toContain(secret);
    expect(text).not.toContain('enc:v1');
    expect(JSON.parse(text).google).toMatchObject({
      clientId: 'db-g-id',
      source: 'settings',
      secretSet: true,
    });
    const start = await call('GET', '/oauth/google', admin);
    expect(start.status).toBe(302);
    expect(new URL(start.headers.get('location') as string).searchParams.get('client_id')).toBe('db-g-id');
    const status = await jsonOf(await call('GET', '/api/integrations/status', admin));
    expect(status.google.configured).toBe(true);
    expect(await rows()).toHaveLength(2);
  });

  it('offers a provider only when it is configured, on integrations.status too', async () => {
    const { call, admin } = await build();
    const off = await jsonOf(await call('GET', '/api/integrations/status', admin));
    expect(off.google.configured).toBe(false);
    expect(off.microsoft.configured).toBe(false);
  });

  it('reads a stored secret that no longer decrypts as missing', async () => {
    await t.pool.query(`INSERT INTO integration_config (provider, config) VALUES ('google', $1)`, [
      JSON.stringify({ clientId: 'g', clientSecret: encrypt('s', 'ab'.repeat(32)) }),
    ]);
    const { call, admin } = await build(ENV);
    const list = await jsonOf(await call('GET', '/api/integrations', admin));
    expect(list.google).toMatchObject({
      clientId: 'g',
      source: 'settings',
      secretSet: false,
      configured: false,
    });
  });
});
