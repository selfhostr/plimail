import { decrypt, encrypt } from '@plimail/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  classifyRefreshAnswer,
  createTokenProvider,
  GOOGLE_TOKEN_URL,
  loadOAuthClients,
  microsoftTokenUrl,
  type OAuthClients,
  oauthClientsFromEnv,
  PgOAuthTokenStore,
  TokenRefreshError,
} from './tokens.ts';

const KEY = 'a'.repeat(64);
const enc = (v: string) => encrypt(v, KEY) as string;
const silent = { info() {}, warn() {}, error() {} };
const clients: OAuthClients = {
  google: { clientId: 'g-id', clientSecret: 'g-secret' },
  microsoft: { clientId: 'ms-id', clientSecret: 'ms-secret', tenantId: 'common' },
};

/** A fake token endpoint: answers in order, records each request (URL and form). */
function endpoint(answers: Array<{ status?: number; body: unknown } | (() => Promise<never>)>) {
  const calls: Array<{ url: string; form: Record<string, string> }> = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), form: Object.fromEntries(new URLSearchParams(String(init?.body))) });
    const next = answers.shift();
    if (!next) throw new Error('unexpected token request');
    if (typeof next === 'function') return next();
    return new Response(JSON.stringify(next.body), { status: next.status ?? 200 });
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

let t: TestDb;
let userId: string;
let clock: number;
const now = () => clock;

beforeAll(async () => {
  t = await createTestDb();
  const u = await t.pool.query(`INSERT INTO users (username, password_hash) VALUES ('o', 'x') RETURNING id`);
  userId = u.rows[0].id;
});
afterAll(() => t.close());
beforeEach(() => {
  clock = Date.parse('2026-12-01T10:00:00Z');
});

async function account(fields: Record<string, unknown>): Promise<string> {
  const base = {
    user_id: userId,
    name: 'A',
    email_address: 'ann@example.test',
    oauth_provider: 'google',
    oauth_access_token: enc('stored-token'),
    oauth_refresh_token: enc('refresh-1'),
    oauth_token_expiry: new Date(clock + 3_600_000),
    ...fields,
  };
  const cols = Object.keys(base);
  const r = await t.pool.query(
    `INSERT INTO email_accounts (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
    Object.values(base),
  );
  return r.rows[0].id;
}

const row = async (id: string) =>
  (await t.pool.query('SELECT * FROM email_accounts WHERE id = $1', [id])).rows[0];

const provider = (
  fetch: typeof globalThis.fetch,
  extra: Partial<Parameters<typeof createTokenProvider>[0]> = {},
) =>
  createTokenProvider({
    store: new PgOAuthTokenStore(t.db),
    clients,
    encryptionKey: KEY,
    log: silent,
    fetch,
    now,
    ...extra,
  });

describe('oauth clients', () => {
  it('reads the old variable names; blank and the old placeholder count as unset', () => {
    expect(
      oauthClientsFromEnv({
        GOOGLE_CLIENT_ID: 'g',
        GOOGLE_CLIENT_SECRET: '  ',
        MS_CLIENT_ID: 'm',
        MS_TENANT_ID: '',
        GOOGLE_REDIRECT_URI: 'https://your-domain/oauth/google/callback',
      }),
    ).toEqual({
      google: { clientId: 'g', clientSecret: undefined },
      microsoft: { clientId: 'm', clientSecret: undefined, tenantId: 'common' },
    });
  });
  it('a provider saved on the Settings page replaces the environment whole, never mixed with it', async () => {
    await t.pool.query(
      `INSERT INTO integration_config (provider, config) VALUES ('microsoft', $1), ('google', $2)`,
      [
        JSON.stringify({ clientId: 'saved-ms', clientSecret: enc('saved-secret'), tenantId: '' }),
        JSON.stringify({ clientId: 'saved-g' }),
      ],
    );
    const c = await loadOAuthClients(
      t.db,
      {
        MS_CLIENT_ID: 'env-ms',
        MS_TENANT_ID: 'contoso.onmicrosoft.com',
        GOOGLE_CLIENT_ID: 'env-g',
        GOOGLE_CLIENT_SECRET: 'env-g-secret',
      },
      KEY,
    );
    // The environment's tenant and Google secret belong to its own clients: not carried over.
    expect(c).toEqual({
      microsoft: { clientId: 'saved-ms', clientSecret: 'saved-secret', tenantId: 'common' },
      google: { clientId: 'saved-g', clientSecret: undefined },
    });
    await t.pool.query('DELETE FROM integration_config');
  });
  it('a row without a client id leaves the environment', async () => {
    await t.pool.query(`INSERT INTO integration_config (provider, config) VALUES ('microsoft', $1)`, [
      JSON.stringify({ clientId: '  ', tenantId: 'contoso.onmicrosoft.com' }),
    ]);
    const c = await loadOAuthClients(t.db, { MS_CLIENT_ID: 'env-ms' }, KEY);
    expect(c.microsoft).toEqual({ clientId: 'env-ms', clientSecret: undefined, tenantId: 'common' });
    await t.pool.query('DELETE FROM integration_config');
  });
});

describe('classifyRefreshAnswer', () => {
  it.each([
    [{ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 'oauth_reauth'],
    [
      { error: 'invalid_grant', error_description: 'AADSTS70008: The refresh token has expired' },
      'oauth_reauth',
    ],
    [{ error: 'invalid_client', error_description: 'AADSTS7000222: secret expired' }, 'oauth_app_config'],
    [{ error: 'unauthorized_client' }, 'oauth_app_config'],
    [{ error: 'temporarily_unavailable' }, null],
    [{}, null],
  ])('%j -> %s', (answer, code) => {
    expect(classifyRefreshAnswer(answer)).toBe(code);
  });
});

describe('TokenProvider', () => {
  it('returns the stored token while it has more than 5 minutes left, without any request', async () => {
    const id = await account({});
    const e = endpoint([]);
    expect(await provider(e.fetch).getAccessToken(id, { forceRefresh: false })).toBe('stored-token');
    expect(e.calls).toHaveLength(0);
  });

  it('refreshes a Google token close to expiry and stores it encrypted', async () => {
    const id = await account({ oauth_token_expiry: new Date(clock + 60_000) });
    const e = endpoint([{ body: { access_token: 'new-token', expires_in: 3599, token_type: 'Bearer' } }]);
    expect(await provider(e.fetch).getAccessToken(id, { forceRefresh: false })).toBe('new-token');
    expect(e.calls).toEqual([
      {
        url: GOOGLE_TOKEN_URL,
        form: {
          client_id: 'g-id',
          client_secret: 'g-secret',
          refresh_token: 'refresh-1',
          grant_type: 'refresh_token',
        },
      },
    ]);
    const r = await row(id);
    expect(r.oauth_access_token).toMatch(/^enc:v1:/);
    expect(decrypt(r.oauth_access_token, KEY)).toBe('new-token');
    // Google sent no refresh token: the stored one stays
    expect(decrypt(r.oauth_refresh_token, KEY)).toBe('refresh-1');
    expect(new Date(r.oauth_token_expiry).getTime()).toBe(clock + 3_599_000);
  });

  it('refuses a token answer over 64 KB, declared or streamed', async () => {
    const id = await account({ oauth_token_expiry: new Date(clock + 60_000) });
    const big = { access_token: 'new-token', expires_in: 3600, pad: 'x'.repeat(70 * 1024) };
    const e = endpoint([{ body: big }]);
    const err = await provider(e.fetch)
      .getAccessToken(id, { forceRefresh: true })
      .catch((x: unknown) => x);
    expect(err).toBeInstanceOf(TokenRefreshError);
    expect(decrypt((await row(id)).oauth_access_token, KEY)).toBe('stored-token');
  });

  it('refreshes when forced even if the token looks valid', async () => {
    const id = await account({});
    const e = endpoint([{ body: { access_token: 'forced', expires_in: 3600 } }]);
    expect(await provider(e.fetch).getAccessToken(id, { forceRefresh: true })).toBe('forced');
    expect(e.calls).toHaveLength(1);
  });

  it('Microsoft: the account own client and tenant, the rotated refresh token is kept', async () => {
    const id = await account({
      oauth_provider: 'microsoft',
      oauth_token_expiry: new Date(clock - 1000),
      oauth_client_id: 'ms-id',
      oauth_tenant_id: 'contoso.onmicrosoft.com',
    });
    const e = endpoint([{ body: { access_token: 'ms-new', refresh_token: 'refresh-2', expires_in: 4000 } }]);
    expect(await provider(e.fetch).getAccessToken(id, { forceRefresh: false })).toBe('ms-new');
    expect(e.calls[0]?.url).toBe(microsoftTokenUrl('contoso.onmicrosoft.com'));
    expect(e.calls[0]?.form).toMatchObject({
      client_id: 'ms-id',
      client_secret: 'ms-secret',
      refresh_token: 'refresh-1',
    });
    expect(e.calls[0]?.form.scope).toContain('SMTP.Send');
    expect(decrypt((await row(id)).oauth_refresh_token, KEY)).toBe('refresh-2');
  });

  it('Microsoft: no secret for a public client or another app; records the client of an old account', async () => {
    const builtin = await account({
      oauth_provider: 'microsoft',
      oauth_token_expiry: new Date(clock - 1000),
      oauth_client_id: 'builtin-public-app',
      oauth_tenant_id: 'consumers',
    });
    const legacy = await account({
      oauth_provider: 'microsoft',
      oauth_token_expiry: null,
      oauth_public_client: true,
    });
    const e = endpoint([
      { body: { access_token: 'a', expires_in: 3600 } },
      { body: { access_token: 'b', expires_in: 3600 } },
    ]);
    const p = provider(e.fetch);
    await p.getAccessToken(builtin, { forceRefresh: false });
    await p.getAccessToken(legacy, { forceRefresh: true });
    expect(e.calls[0]?.url).toBe(microsoftTokenUrl('consumers'));
    expect(e.calls[0]?.form.client_secret).toBeUndefined();
    expect(e.calls[1]?.url).toBe(microsoftTokenUrl('common'));
    expect(e.calls[1]?.form).toMatchObject({ client_id: 'ms-id' });
    expect(e.calls[1]?.form.client_secret).toBeUndefined();
    expect(await row(legacy)).toMatchObject({ oauth_client_id: 'ms-id', oauth_tenant_id: 'common' });
  });

  it('Microsoft: AADSTS90023 is retried once without the secret and the account becomes public', async () => {
    const id = await account({ oauth_provider: 'microsoft', oauth_token_expiry: new Date(clock - 1000) });
    const e = endpoint([
      {
        status: 400,
        body: {
          error: 'invalid_request',
          error_description: "AADSTS90023: Public clients can't send a client secret.",
        },
      },
      { body: { access_token: 'pub', expires_in: 3600 } },
    ]);
    expect(await provider(e.fetch).getAccessToken(id, { forceRefresh: false })).toBe('pub');
    expect(e.calls[0]?.form.client_secret).toBe('ms-secret');
    expect(e.calls[1]?.form.client_secret).toBeUndefined();
    expect((await row(id)).oauth_public_client).toBe(true);
  });

  it('concurrent callers share one refresh', async () => {
    const id = await account({ oauth_provider: 'microsoft', oauth_token_expiry: new Date(clock - 1000) });
    let release: (r: Response) => void = () => {};
    const calls: string[] = [];
    const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      calls.push(String(init?.body));
      return new Promise<Response>((r) => {
        release = r;
      });
    }) as unknown as typeof globalThis.fetch;
    const p = provider(fetch);
    const all = Promise.all([
      p.getAccessToken(id, { forceRefresh: false }),
      p.getAccessToken(id, { forceRefresh: false }),
      p.getAccessToken(id, { forceRefresh: true }),
    ]);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    clock += 5;
    release(
      new Response(JSON.stringify({ access_token: 'once', refresh_token: 'refresh-2', expires_in: 3600 })),
    );
    expect(await all).toEqual(['once', 'once', 'once']);
    expect(calls).toHaveLength(1);
  });

  it('revoked: marks the account oauth_reauth once and never calls the endpoint again for that refresh token', async () => {
    const id = await account({ oauth_token_expiry: new Date(clock - 1000) });
    const onTerminal = vi.fn();
    const e = endpoint([
      {
        status: 400,
        body: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' },
      },
    ]);
    const p = provider(e.fetch, { onTerminal });
    const err = await p.getAccessToken(id, { forceRefresh: false }).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(TokenRefreshError);
    expect(err).toMatchObject({ accountErrorCode: 'oauth_reauth' });
    expect((err as Error).message).toMatch(/^invalid_grant: /);
    expect(await row(id)).toMatchObject({
      sync_error_code: 'oauth_reauth',
      sync_error: (err as Error).message,
    });
    clock += 6 * 3_600_000;
    await expect(p.getAccessToken(id, { forceRefresh: true })).rejects.toBe(err);
    expect(e.calls).toHaveLength(1);
    expect(onTerminal).toHaveBeenCalledTimes(1);
  });

  it('asks again once the administrator repaired the Microsoft app, here or at Microsoft', async () => {
    const id = await account({ oauth_provider: 'microsoft', oauth_token_expiry: new Date(clock - 1) });
    const expired = {
      status: 401,
      body: { error: 'invalid_client', error_description: 'AADSTS7000222: The client secret has expired' },
    };
    const e = endpoint([expired, expired, { body: { access_token: 'repaired', expires_in: 3600 } }]);
    const own: OAuthClients = { ...clients, microsoft: { ...clients.microsoft } };
    const p = provider(e.fetch, { clients: own });
    const ask = () => p.getAccessToken(id, { forceRefresh: true });
    for (let i = 0; i < 3; i++)
      await expect(ask()).rejects.toMatchObject({ accountErrorCode: 'oauth_app_config' });
    expect(e.calls).toHaveLength(1);
    clock += 15 * 60_000;
    for (let i = 0; i < 3; i++)
      await expect(ask()).rejects.toMatchObject({ accountErrorCode: 'oauth_app_config' });
    expect(e.calls).toHaveLength(2);
    own.microsoft = { ...own.microsoft, clientSecret: 'new-secret' };
    expect(await ask()).toBe('repaired');
    expect(e.calls[2]?.form.client_secret).toBe('new-secret');
  });

  it('a new refresh token (signed in again elsewhere) lifts the remembered failure', async () => {
    const id = await account({ oauth_token_expiry: new Date(clock - 1000) });
    const e = endpoint([
      { status: 400, body: { error: 'invalid_grant' } },
      { body: { access_token: 'back', expires_in: 3600 } },
    ]);
    const p = provider(e.fetch);
    await expect(p.getAccessToken(id, { forceRefresh: false })).rejects.toThrow('invalid_grant');
    await t.pool.query('UPDATE email_accounts SET oauth_refresh_token = $1 WHERE id = $2', [
      enc('refresh-new'),
      id,
    ]);
    expect(await p.getAccessToken(id, { forceRefresh: false })).toBe('back');
    expect(e.calls[1]?.form.refresh_token).toBe('refresh-new');
  });

  it('a rejected app is oauth_app_config; an unconfigured server never calls the endpoint', async () => {
    const id = await account({ oauth_token_expiry: new Date(clock - 1000) });
    const e = endpoint([]);
    const p = provider(e.fetch, { clients: { ...clients, google: {} } });
    await expect(p.getAccessToken(id, { forceRefresh: false })).rejects.toMatchObject({
      accountErrorCode: 'oauth_app_config',
      message: expect.stringMatching(/^invalid_client: /),
    });
    expect(e.calls).toHaveLength(0);
    expect((await row(id)).sync_error_code).toBe('oauth_app_config');
  });

  it('an unreadable refresh token is oauth_reauth, without any request', async () => {
    const id = await account({
      oauth_token_expiry: new Date(clock - 1000),
      oauth_refresh_token: 'enc:v1:00:00:00',
    });
    const e = endpoint([]);
    await expect(provider(e.fetch).getAccessToken(id, { forceRefresh: false })).rejects.toMatchObject({
      accountErrorCode: 'oauth_reauth',
    });
    expect(e.calls).toHaveLength(0);
  });

  it('transient: the stored token while valid, a 30 s pause, then an error once expired', async () => {
    const id = await account({ oauth_token_expiry: new Date(clock + 60_000) });
    const e = endpoint([
      { status: 503, body: { error: 'temporarily_unavailable' } },
      () => Promise.reject(new TypeError('fetch failed')),
    ]);
    const p = provider(e.fetch);
    expect(await p.getAccessToken(id, { forceRefresh: false })).toBe('stored-token');
    clock += 10_000;
    expect(await p.getAccessToken(id, { forceRefresh: false })).toBe('stored-token');
    expect(e.calls).toHaveLength(1);
    clock += 120_000; // past the cooldown and the expiry
    const err = await p.getAccessToken(id, { forceRefresh: false }).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(TokenRefreshError);
    expect(err).toMatchObject({ accountErrorCode: undefined });
    expect(e.calls).toHaveLength(2);
    expect((await row(id)).sync_error_code).toBeNull();
  });

  it('does not overwrite tokens of a sign-in that happened during the refresh', async () => {
    const id = await account({ oauth_provider: 'microsoft', oauth_token_expiry: new Date(clock - 1000) });
    const fetch = vi.fn(async () => {
      await t.pool.query('UPDATE email_accounts SET oauth_refresh_token = $1 WHERE id = $2', [
        enc('other'),
        id,
      ]);
      return new Response(
        JSON.stringify({ access_token: 'late', refresh_token: 'late-r', expires_in: 3600 }),
      );
    }) as unknown as typeof globalThis.fetch;
    expect(await provider(fetch).getAccessToken(id, { forceRefresh: false })).toBe('late');
    expect(decrypt((await row(id)).oauth_refresh_token, KEY)).toBe('other');
  });

  it('refuses a tenant that is not a plain name', async () => {
    const id = await account({
      oauth_provider: 'microsoft',
      oauth_token_expiry: new Date(clock - 1000),
      oauth_tenant_id: '../evil?x=',
    });
    const e = endpoint([]);
    await expect(provider(e.fetch).getAccessToken(id, { forceRefresh: false })).rejects.toMatchObject({
      accountErrorCode: 'oauth_app_config',
    });
    expect(e.calls).toHaveLength(0);
  });

  it('OAUTH_REFRESH_DISABLED: no request, the stored token while valid, then a transient error, no sync_error', async () => {
    const env: NodeJS.ProcessEnv = { OAUTH_REFRESH_DISABLED: '1' };
    const id = await account({ oauth_token_expiry: new Date(clock + 60_000) });
    const e = endpoint([{ body: { access_token: 'after', expires_in: 3600 } }]);
    const p = provider(e.fetch, { env });
    expect(await p.getAccessToken(id, { forceRefresh: false })).toBe('stored-token');
    await expect(p.getAccessToken(id, { forceRefresh: true })).rejects.toMatchObject({
      accountErrorCode: undefined,
    });
    clock += 120_000;
    const err = await p.getAccessToken(id, { forceRefresh: false }).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(TokenRefreshError);
    expect(err).toMatchObject({
      accountErrorCode: undefined,
      message: expect.stringContaining('OAUTH_REFRESH_DISABLED'),
    });
    expect(e.calls).toHaveLength(0);
    expect(await row(id)).toMatchObject({ sync_error: null, sync_error_code: null });
    // read at every call: switched off again, the next call refreshes
    env.OAUTH_REFRESH_DISABLED = 'false';
    expect(await p.getAccessToken(id, { forceRefresh: false })).toBe('after');
    expect(e.calls).toHaveLength(1);
  });
});
