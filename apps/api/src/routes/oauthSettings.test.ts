// The Google and Microsoft OAuth clients an admin sets in Réglages (integrations.list, .save, .delete) on a real
// schema (PGlite): admin only, the secret encrypted at rest and never answered, the database over the
// environment, and the sign-in and the token refresh on the new client without a restart.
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
  it('answers 403 to a signed-in user who is not an admin, and stores nothing', async () => {
    const { call, user } = await build();
    expect((await call('GET', '/api/integrations', user)).status).toBe(403);
    const save = await call('POST', '/api/integrations/google', user, { clientId: 'x', clientSecret: 'y' });
    expect(save.status).toBe(403);
    expect(await jsonOf(save)).toEqual({ error: 'Admin access required' });
    await t.pool.query(`INSERT INTO integration_config (provider, config) VALUES ('microsoft', $1)`, [
      JSON.stringify({ clientId: 'kept' }),
    ]);
    expect((await call('DELETE', '/api/integrations/microsoft', user)).status).toBe(403);
    expect((await rows()).map((r) => r.config.clientId)).toEqual(['kept']);
  });

  it('answers 401 without a session', async () => {
    const { app } = await build();
    expect((await app.request('/api/integrations')).status).toBe(401);
  });
});

describe('integrations: the secret', () => {
  it('is stored encrypted and never answered, by the save, the list or a removal', async () => {
    const { call, admin } = await build();
    const secret = 'GOCSPX-the-real-secret-value';
    const saved = await call('POST', '/api/integrations/google', admin, {
      clientId: 'mine.apps.googleusercontent.com',
      clientSecret: secret,
    });
    expect(saved.status).toBe(200);
    const [row] = await rows();
    expect(row.config.clientSecret).toMatch(/^enc:v1:/);
    expect(decrypt(row.config.clientSecret, KEY)).toBe(secret);
    expect(row.user_id).toBeNull();
    const answers = [
      await saved.text(),
      await (await call('GET', '/api/integrations', admin)).text(),
      await (await call('POST', '/api/integrations/microsoft', admin, { clientId: 'ms' })).text(),
    ];
    for (const text of answers) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain(row.config.clientSecret);
      expect(text).not.toContain('enc:v1');
    }
    expect(JSON.parse(answers[1] as string).google).toMatchObject({
      clientId: 'mine.apps.googleusercontent.com',
      secretSet: true,
      source: 'settings',
      configured: true,
      redirectUri: `${APP}/oauth/google/callback`,
    });
  });

  it('is kept when the save leaves it out, replaced when typed, removed with null (Microsoft)', async () => {
    const { call, admin, settings } = await build();
    await call('POST', '/api/integrations/microsoft', admin, { clientId: 'ms', clientSecret: 'one' });
    await call('POST', '/api/integrations/microsoft', admin, { clientId: 'ms', tenantId: 'common' });
    expect(settings.clients.microsoft.clientSecret).toBe('one');
    await call('POST', '/api/integrations/microsoft', admin, { clientId: 'ms', clientSecret: 'two' });
    expect(settings.clients.microsoft.clientSecret).toBe('two');
    const res = await call('POST', '/api/integrations/microsoft', admin, {
      clientId: 'ms',
      clientSecret: null,
    });
    expect((await jsonOf(res)).microsoft).toMatchObject({ secretSet: false, configured: true });
    expect(settings.clients.microsoft.clientSecret).toBeUndefined();
  });

  it('encrypts a secret the old backend stored in clear when the row is saved again', async () => {
    await t.pool.query(`INSERT INTO integration_config (provider, config) VALUES ('google', $1)`, [
      JSON.stringify({ clientId: 'old', clientSecret: 'plain-old-secret' }),
    ]);
    const { call, admin, settings } = await build();
    await call('POST', '/api/integrations/google', admin, { clientId: 'old' });
    const [row] = await rows();
    expect(row.config.clientSecret).toMatch(/^enc:v1:/);
    expect(settings.clients.google.clientSecret).toBe('plain-old-secret');
  });
});

describe('integrations: the database over the environment', () => {
  it('lists the environment, then the saved client in its place, then the environment again once removed', async () => {
    const { call, admin } = await build(ENV);
    const before = await jsonOf(await call('GET', '/api/integrations', admin));
    expect(before.google).toMatchObject({
      clientId: ENV.GOOGLE_CLIENT_ID,
      source: 'environment',
      secretSet: true,
    });
    expect(before.microsoft).toMatchObject({ clientId: 'env-ms-id', tenantId: 'contoso.onmicrosoft.com' });

    const saved = await jsonOf(
      await call('POST', '/api/integrations/microsoft', admin, { clientId: 'db-ms-id', tenantId: '' }),
    );
    // Whole provider: neither the environment's secret nor its tenant goes with the saved client.
    expect(saved.microsoft).toMatchObject({
      clientId: 'db-ms-id',
      source: 'settings',
      secretSet: false,
      tenantId: 'common',
    });
    expect(saved.google.source).toBe('environment');

    const removed = await jsonOf(await call('DELETE', '/api/integrations/microsoft', admin));
    expect(removed.microsoft).toMatchObject({
      clientId: 'env-ms-id',
      source: 'environment',
      secretSet: true,
    });
  });

  it('signs in and refreshes with the saved client at once, without a restart', async () => {
    const { call, admin, settings } = await build(ENV);
    const clients = settings.clients;
    await call('POST', '/api/integrations/google', admin, {
      clientId: 'db-g-id',
      clientSecret: 'db-g-secret',
    });
    // The token provider holds this same object and reads it at each refresh.
    expect(clients.google).toEqual({ clientId: 'db-g-id', clientSecret: 'db-g-secret' });
    const start = await call('GET', '/oauth/google', admin);
    expect(start.status).toBe(302);
    expect(new URL(start.headers.get('location') as string).searchParams.get('client_id')).toBe('db-g-id');
  });

  it('offers a provider only once it is configured, on integrations.status too', async () => {
    const { call, admin } = await build();
    const off = await jsonOf(await call('GET', '/api/integrations/status', admin));
    expect(off.google.configured).toBe(false);
    await call('POST', '/api/integrations/google', admin, { clientId: 'g', clientSecret: 's' });
    const on = await jsonOf(await call('GET', '/api/integrations/status', admin));
    expect(on.google.configured).toBe(true);
    expect(on.microsoft.configured).toBe(false);
  });
});

describe('integrations: refused saves', () => {
  it.each([
    ['google', { clientId: '  ', clientSecret: 's' }, 'client_id'],
    ['google', { clientId: 'has space', clientSecret: 's' }, 'client_id'],
    ['google', { clientId: 'g' }, 'secret_required'],
    ['google', { clientId: 'g', clientSecret: null }, 'secret_required'],
    ['microsoft', { clientId: 'ms', tenantId: 'not/a tenant' }, 'tenant'],
  ])('%s %j: 400 %s, nothing stored', async (provider, body, code) => {
    const { call, admin } = await build();
    const res = await call('POST', `/api/integrations/${provider}`, admin, body);
    expect(res.status).toBe(400);
    expect((await jsonOf(res)).code).toBe(code);
    expect(await rows()).toEqual([]);
  });

  it('refuses a provider it does not know', async () => {
    const { call, admin } = await build();
    expect((await call('POST', '/api/integrations/yahoo', admin, { clientId: 'y' })).status).toBe(400);
    expect((await call('DELETE', '/api/integrations/yahoo', admin)).status).toBe(400);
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
