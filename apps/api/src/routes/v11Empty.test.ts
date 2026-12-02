import { type RouteContract, v11EmptyRoutes } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { createTestApp, createTestDeps, loginCookie } from '../testing.ts';
import { PGP_IMPLEMENTED_IDS, registerPgpRoutes } from './pgp.ts';
import { NOT_AVAILABLE, registerV11EmptyRoutes } from './v11Empty.ts';

const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'Plimail' };

/** The documented 404 and 409 answers are `not_available`; the exceptions are named here. */
const EXPECTED_STATUS: Record<string, number> = {
  'ai.status': 200,
  'apiTokens.self': 401,
  'apiTokens.create': 403,
  'pgp.addKey': 409,
  'oauth.microsoftStart': 302,
  'oauth.googleStart': 302,
  'oauth.microsoftCallback': 302,
  'oauth.googleCallback': 302,
  'oidc.start': 302,
  'oidc.callback': 302,
};

function expectedStatus(r: RouteContract): number {
  const fixed = EXPECTED_STATUS[r.id];
  if (fixed) return fixed;
  return r.responses[200] ? 200 : 404;
}

/** Fills `:param` with a value; the empty routes check nothing. */
const concrete = (path: string) => path.replace(/:\w+/g, 'x');

async function build() {
  const deps = createTestDeps();
  deps.users.add('u1', true);
  const { app } = createTestApp(deps, { routes: [registerV11EmptyRoutes, registerPgpRoutes] });
  return { app, cookie: await loginCookie(deps, { userId: 'u1' }) };
}

describe('every route of v11EmptyRoutes', () => {
  it('is registered, answers the documented empty answer and validates against its contract', async () => {
    const { app, cookie } = await build();
    for (const route of v11EmptyRoutes as readonly RouteContract[]) {
      if (PGP_IMPLEMENTED_IDS.has(route.id)) continue;
      const headers: Record<string, string> = { ...H };
      if (route.auth === 'session') headers.cookie = cookie;
      const withBody = route.method !== 'GET';
      const body = route.id === 'pgp.lookup' ? { emails: ['A@b.c'] } : {};
      const res = await app.request(concrete(route.path), {
        method: route.method,
        headers,
        body: withBody ? JSON.stringify(body) : undefined,
        redirect: 'manual',
      });
      const status = expectedStatus(route);
      expect(res.status, `${route.id} status`).toBe(status);
      // validateResponses is on: a body that does not match the contract would have thrown above.
      if (status === 404) expect(await res.json(), route.id).toEqual(NOT_AVAILABLE);
    }
  });

  it('refuses every session route without a session', async () => {
    const { app } = await build();
    for (const route of v11EmptyRoutes as readonly RouteContract[]) {
      if (route.auth !== 'session') continue;
      const res = await app.request(concrete(route.path), {
        method: route.method,
        headers: H,
        body: route.method === 'GET' ? undefined : '{}',
      });
      expect(res.status, route.id).toBe(401);
    }
  });

  it('serves the unauthenticated routes without a session', async () => {
    const { app } = await build();
    for (const route of v11EmptyRoutes as readonly RouteContract[]) {
      if (route.auth !== 'none') continue;
      const res = await app.request(concrete(route.path), {
        method: route.method,
        headers: H,
        body: route.method === 'GET' ? undefined : '{}',
        redirect: 'manual',
      });
      expect(res.status, route.id).toBe(route.id === 'apiTokens.self' ? 401 : expectedStatus(route));
    }
  });

  it('points the browser navigations at the pages that read the error', async () => {
    const { app, cookie } = await build();
    const oauth = await app.request('/oauth/google', { headers: { cookie }, redirect: 'manual' });
    expect(oauth.headers.get('location')).toBe('/?oauth_error=not_available');
    // The front's raw fetch of the device flow sends no X-Requested-With: /oauth is not behind the CSRF guard.
    const device = await app.request('/oauth/microsoft/device', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(device.status).toBe(404);
    expect(await device.json()).toMatchObject({ code: 'not_available' });
  });

  it('answers the removed upload routes without a body limit', async () => {
    const { app, cookie } = await build();
    const big = new Uint8Array(2 * 1024 * 1024);
    for (const path of ['/api/mail-transfer/import', '/api/secure-messages', '/api/s/tok/reply']) {
      const res = await app.request(path, {
        method: 'POST',
        headers: {
          cookie,
          'X-Requested-With': 'Plimail',
          'content-type': 'application/octet-stream',
          'content-length': String(big.length),
        },
        body: big,
      });
      expect(res.status, path).toBe(404);
      expect(await res.json()).toMatchObject({ code: 'not_available' });
    }
    const oidc = await app.request('/auth/oidc/acme/start', { redirect: 'manual' });
    expect(oidc.headers.get('location')).toBe('/login?oidc_error=Single%20sign-on%20is%20not%20available');
  });

  it('answers one lookup entry per address as sent and lowercased, never an error', async () => {
    const { app, cookie } = await build();
    const res = await app.request('/api/pgp/lookup', {
      method: 'POST',
      headers: { ...H, cookie },
      body: JSON.stringify({ emails: ['Ann@Example.org'] }),
    });
    expect(await res.json()).toEqual({
      results: {
        'Ann@Example.org': { source: null, keys: [] },
        'ann@example.org': { source: null, keys: [] },
      },
    });
  });

  it('answers a bad lookup body with the old 400 text and ignores `local` unless it is true', async () => {
    const { app, cookie } = await build();
    const post = (body: unknown) =>
      app.request('/api/pgp/lookup', {
        method: 'POST',
        headers: { ...H, cookie },
        body: JSON.stringify(body),
      });
    const bad: unknown[] = [
      {},
      { emails: 'a@b.c' },
      { emails: [5] },
      { emails: ['a'.repeat(321)] },
      { emails: Array.from({ length: 51 }, (_, i) => `u${i}@b.c`) },
    ];
    for (const body of bad) {
      const res = await post(body);
      expect(res.status, JSON.stringify(body).slice(0, 40)).toBe(400);
      expect(await res.json()).toEqual({ error: 'emails must be an array of at most 50 addresses' });
    }
    for (const local of [false, 'yes', 1, null]) {
      expect((await post({ emails: ['a@b.c'], local })).status, String(local)).toBe(200);
    }
  });

  it('keeps integrations.list for admins', async () => {
    const deps = createTestDeps();
    deps.users.add('u2');
    const { app } = createTestApp(deps, { routes: [registerV11EmptyRoutes] });
    const cookie = await loginCookie(deps, { userId: 'u2' });
    const res = await app.request('/api/integrations', { headers: { cookie } });
    expect(res.status).toBe(403);
    // The other routes that were admin only.
    for (const [method, path] of [
      ['POST', '/api/integrations/google'],
      ['PUT', '/api/integrations/microsoft/builtin-app'],
      ['GET', '/api/admin/ai'],
      ['POST', '/api/admin/ai/codex/device'],
      ['GET', '/api/admin/backup'],
    ] as const) {
      const r = await app.request(path, { method, headers: { ...H, cookie } });
      expect(r.status, path).toBe(403);
      expect(await r.json()).toEqual({ error: 'Admin access required' });
    }
  });

  it('does not register a skipped route twice', async () => {
    const deps = createTestDeps();
    const skip = new Set(v11EmptyRoutes.map((r) => r.id));
    expect(() => createTestApp(deps, { routes: [(api) => registerV11EmptyRoutes(api, skip)] })).not.toThrow();
  });
});
