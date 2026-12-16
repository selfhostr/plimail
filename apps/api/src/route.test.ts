import { BinaryBody, defineRoutes, ErrorBody } from '@plimail/contract';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { nulPath, type RouteModule } from './route.ts';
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
  {
    id: 'demo.upload',
    method: 'POST',
    path: '/api/demo/upload',
    auth: 'session',
    body: BinaryBody,
    responses: { 200: z.object({ bytes: z.number() }), 400: ErrorBody },
    spec: 'specs/api/demo.md#demoupload',
  },
  {
    id: 'demo.raw',
    method: 'POST',
    path: '/api/demo/raw',
    auth: 'session',
    body: z.object({ name: z.string() }),
    responses: { 200: z.object({ name: z.unknown() }), 400: ErrorBody },
    spec: 'specs/api/demo.md#demoraw',
  },
] as const);

const [get, create, pub, admin, wrong, upload, rawJson] = demoRoutes;

const demo: RouteModule = (api) => {
  api.route(get, (c, { params, query }) => c.json({ id: params.id, tag: query.tag }));
  api.route(create, (c, { body }) => c.json({ name: body.name }), {
    onInvalid: (cc, part) => cc.json({ error: part === 'body' ? 'Name required' : 'Bad' }, 400),
  });
  api.route(pub, (c) => c.json({ ok: true as const }));
  api.route(admin, (c) => c.json({ ok: true as const }), { guard: 'admin' });
  api.route(wrong, (c) => c.json({ ok: 'nope' }));
  api.route(upload, async (c) => c.json({ bytes: (await c.req.arrayBuffer()).byteLength }), {
    rawBody: true,
  });
  api.route(rawJson, async (c) => c.json({ name: ((await c.req.json()) as { name: unknown }).name }), {
    rawBody: true,
  });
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

  it('refuses a NUL in params, query and every string or key of the JSON body (Postgres cannot store it)', async () => {
    const { app, cookie } = await setup();
    const post = (path: string, body: string) =>
      app.request(path, {
        method: 'POST',
        headers: { ...XRW, cookie, 'content-type': 'application/json' },
        body,
      });
    const param = await app.request('/api/demo/items/a%00b', { headers: { cookie } });
    expect(param.status).toBe(400);
    // The schema speaks first: a NUL only gets its own message in what the schemas let through.
    expect(await param.json()).toEqual({ error: 'Invalid params: id: Invalid UUID' });
    // A query key the schema ignores is refused too: a handler may read the raw query.
    for (const q of ['tag=a%00', 'tag=a&tag=b%00', 'x%00=1', 'other=%00']) {
      const res = await app.request(`/api/demo/items/${ID}?${q}`, { headers: { cookie } });
      expect(res.status, q).toBe(400);
      expect(((await res.json()) as { error: string }).error, q).toMatch(/^Invalid query: .*NUL character/);
    }
    // The route's own onInvalid still shapes the answer.
    expect(await (await post('/api/demo/items', '{"name":"a\\u0000"}')).json()).toEqual({
      error: 'Name required',
    });
    for (const body of ['{"name":"x","deep":{"list":[1,{"k":"\\u0000"}]}}', '{"name":"x","a\\u0000":1}']) {
      const res = await post('/api/demo/items', body);
      expect(res.status, body).toBe(400);
    }
    // An escaped backslash before u0000 is no NUL.
    expect(await (await post('/api/demo/items', '{"name":"\\\\u0000"}')).json()).toEqual({ name: '\\u0000' });
  });

  it('checks a raw JSON body for NUL but leaves a binary upload alone', async () => {
    const { app, cookie } = await setup();
    const send = (path: string, body: string | Uint8Array, type: string) =>
      app.request(path, { method: 'POST', headers: { ...XRW, cookie, 'content-type': type }, body });
    const raw = await send('/api/demo/raw', '{"name":"a\\u0000"}', 'application/json');
    expect(raw.status).toBe(400);
    expect(await raw.json()).toEqual({ error: 'Invalid body: name: NUL character not allowed' });
    expect(await (await send('/api/demo/raw', '{"name":"a"}', 'application/json')).json()).toEqual({
      name: 'a',
    });
    // Bytes with NUL in them, even sent as JSON (an uploaded .json file), reach the handler.
    const bytes = new Uint8Array([0x7b, 0x00, 0x22, 0x5c, 0x75, 0x30, 0x30, 0x30, 0x30, 0x22, 0x7d]);
    for (const type of ['application/octet-stream', 'application/json']) {
      const res = await send('/api/demo/upload', bytes, type);
      expect(res.status, type).toBe(200);
      expect(await res.json()).toEqual({ bytes: bytes.length });
    }
  });

  it('finds the first NUL at any depth without recursion', () => {
    expect(nulPath({ a: ['x', { b: 'y\u0000' }] })).toEqual(['a', 1, 'b']);
    expect(nulPath(['ok', 1, null, true])).toBeNull();
    expect(nulPath('\u0000')).toEqual([]);
    let deep: unknown = 'end\u0000';
    for (let i = 0; i < 200_000; i++) deep = [deep];
    expect(nulPath(deep)).toHaveLength(200_000);
  });

  it('refuses to register the same route twice', () => {
    const twice: RouteModule = (api) => {
      api.route(pub, (c) => c.json({ ok: true as const }));
      api.route(pub, (c) => c.json({ ok: true as const }));
    };
    expect(() => createTestApp(createTestDeps(), { routes: [twice] })).toThrow(/registered twice/);
  });
});
