import { defineRoutes, ErrorBody } from '@plimail/contract';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { RouteModule } from './route.ts';
import { SESSION_IDLE_MS, serializeBundleCookie } from './session.ts';
import { createTestApp, createTestDeps, loginCookie } from './testing.ts';

const XRW = { 'X-Requested-With': 'Plimail' };

const demoRoutes = defineRoutes([
  {
    id: 'demo.get',
    method: 'GET',
    path: '/api/demo/items/:id',
    auth: 'session',
    params: z.object({ id: z.uuid() }),
    query: z.object({ tag: z.union([z.string(), z.array(z.string())]).optional() }),
    responses: {
      200: z.object({ id: z.string(), tag: z.unknown().optional() }),
      400: ErrorBody,
      401: ErrorBody,
    },
    spec: 'specs/api/demo.md#demoget',
  },
  {
    id: 'demo.create',
    method: 'POST',
    path: '/api/demo/items',
    auth: 'session',
    body: z.object({ name: z.string().min(1) }),
    responses: { 200: z.object({ name: z.string() }), 400: ErrorBody },
    spec: 'specs/api/demo.md#democreate',
  },
  {
    id: 'demo.public',
    method: 'GET',
    path: '/api/demo/public',
    auth: 'none',
    responses: { 200: z.object({ ok: z.literal(true) }) },
    spec: 'specs/api/demo.md#demopublic',
  },
  {
    id: 'demo.admin',
    method: 'GET',
    path: '/api/demo/admin',
    auth: 'session',
    responses: { 200: z.object({ ok: z.literal(true) }) },
    spec: 'specs/api/demo.md#demoadmin',
  },
  {
    id: 'demo.wrong',
    method: 'GET',
    path: '/api/demo/wrong',
    auth: 'none',
    responses: { 200: z.object({ ok: z.literal(true) }) },
    spec: 'specs/api/demo.md#demowrong',
  },
] as const);

const [get, create, pub, admin, wrong] = demoRoutes;

const demo: RouteModule = (api) => {
  api.route(get, (c, { params, query }) => c.json({ id: params.id, tag: query.tag }));
  api.route(create, (c, { body }) => c.json({ name: body.name }), {
    onInvalid: (cc, part) => cc.json({ error: part === 'body' ? 'Name required' : 'Bad' }, 400),
  });
  api.route(pub, (c) => c.json({ ok: true as const }));
  api.route(admin, (c) => c.json({ ok: true as const }), { guard: 'admin' });
  api.route(wrong, (c) => c.json({ ok: 'nope' }));
};

const ID = '6f1c1a54-8c7e-4c55-9d43-1b1f0b6a7f10';

async function setup() {
  const deps = createTestDeps();
  const { app } = createTestApp(deps, { routes: [demo] });
  deps.users.add('u1');
  deps.users.add('boss', true);
  return { app, deps, cookie: await loginCookie(deps, { userId: 'u1' }) };
}

describe('api.route', () => {
  it('validates params and query and hands the parsed values to the handler', async () => {
    const { app, cookie } = await setup();
    const res = await app.request(`/api/demo/items/${ID}?tag=a&tag=b`, { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: ID, tag: ['a', 'b'] });
    const bad = await app.request('/api/demo/items/not-a-uuid', { headers: { cookie } });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toMatch(/^Invalid params: id: /);
  });

  it('validates the JSON body, with the route message when it gives one', async () => {
    const { app, cookie } = await setup();
    const post = (body: string, type = 'application/json') =>
      app.request('/api/demo/items', {
        method: 'POST',
        headers: { ...XRW, cookie, 'content-type': type },
        body,
      });
    expect(await (await post('{"name":"x"}')).json()).toEqual({ name: 'x' });
    const missing = await post('{}');
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: 'Name required' });
    const notJson = await post('{oops');
    expect(notJson.status).toBe(400);
    expect(await notJson.json()).toEqual({ error: 'Invalid JSON body' });
    // Not JSON at all reads as {}, like express.json().
    expect(await (await post('name=x', 'text/plain')).json()).toEqual({ error: 'Name required' });
  });

  it('guards session routes with 401 and lets public ones through', async () => {
    const { app } = await setup();
    const res = await app.request(`/api/demo/items/${ID}`);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Not authenticated' });
    expect((await app.request('/api/demo/public')).status).toBe(200);
  });

  it('signs out a session whose user was deleted, and records activity otherwise', async () => {
    const { app, deps } = await setup();
    const cookie = await loginCookie(deps, { userId: 'ghost' }, 'ghost-session');
    const res = await app.request(`/api/demo/items/${ID}`, { headers: { cookie } });
    expect(res.status).toBe(401);
    expect(deps.sessions.sessions.has('ghost-session')).toBe(false);
    const ok = await app.request(`/api/demo/items/${ID}`, {
      headers: { cookie: await loginCookie(deps, { userId: 'u1' }) },
    });
    expect(ok.status).toBe(200);
    expect(deps.users.seen).toContain('u1');
  });

  it('a cookie that still lists other users acts for the current session, with no X-Plimail-User header', async () => {
    const { app, deps, cookie } = await setup();
    await deps.sessions.create('parked', { userId: 'boss' }, new Date(Date.now() + SESSION_IDLE_MS));
    const bundle = serializeBundleCookie(['parked'], deps.config.sessionSecret, false, Date.now()).split(
      ';',
    )[0];
    const res = await app.request('/api/demo/items', {
      method: 'POST',
      headers: { ...XRW, cookie: `${cookie}; ${bundle}`, 'content-type': 'application/json' },
      body: '{"name":"x"}',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name: 'x' });
  });

  it('re-reads admin rights for admin routes', async () => {
    const { app, deps, cookie } = await setup();
    const res = await app.request('/api/demo/admin', { headers: { cookie } });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Admin access required' });
    const boss = await loginCookie(deps, { userId: 'boss', isAdmin: false });
    expect((await app.request('/api/demo/admin', { headers: { cookie: boss } })).status).toBe(200);
  });

  it('signs out a session revoked by its epoch, on session and admin routes (audit finding 1)', async () => {
    const { app, deps } = await setup();
    const stale = await loginCookie(deps, { userId: 'u1' }, 'stale');
    const staleBoss = await loginCookie(deps, { userId: 'boss' }, 'stale-boss');
    deps.users.bumpEpoch('u1');
    deps.users.bumpEpoch('boss');
    const res = await app.request(`/api/demo/items/${ID}`, { headers: { cookie: stale } });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Not authenticated' });
    expect(deps.sessions.sessions.has('stale')).toBe(false);
    expect((await app.request('/api/demo/admin', { headers: { cookie: staleBoss } })).status).toBe(401);
    expect(deps.sessions.sessions.has('stale-boss')).toBe(false);
    const fresh = await loginCookie(deps, { userId: 'u1', sessionEpoch: 1 });
    expect((await app.request(`/api/demo/items/${ID}`, { headers: { cookie: fresh } })).status).toBe(200);
  });

  it('fails a response that does not match its contract when validation is on', async () => {
    const { app } = await setup();
    expect((await app.request('/api/demo/wrong')).status).toBe(500);
  });

  it('validates without Response.clone, so the answer stays readable after a GC on Node 22', async () => {
    // On Node 22 (undici 6) a clone cancels the original's stream when the original is collected, and Hono
    // keeps only that stream: a later GC left the body unreadable ("Body has already been read").
    const { app, cookie } = await setup();
    const clone = vi.spyOn(Response.prototype, 'clone');
    try {
      const res = await app.request(`/api/demo/items/${ID}`, { headers: { cookie } });
      expect(clone).not.toHaveBeenCalled();
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/json/);
      expect(res.headers.getSetCookie().length).toBe(1);
      expect(await res.json()).toEqual({ id: ID });
    } finally {
      clone.mockRestore();
    }
  });

  it('refuses to register the same route twice', () => {
    const twice: RouteModule = (api) => {
      api.route(pub, (c) => c.json({ ok: true as const }));
      api.route(pub, (c) => c.json({ ok: true as const }));
    };
    expect(() => createTestApp(createTestDeps(), { routes: [twice] })).toThrow(/registered twice/);
  });
});
