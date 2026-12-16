// A NUL (U+0000) in any input of any route is a 400, never a 500: Postgres refuses it in text and jsonb
// (`invalid byte sequence for encoding "UTF8": 0x00`), so route.ts refuses it before the handler. Every
// route of the contract the app registers is sent a NUL in each path param, in its query and in its JSON
// body, signed in as an admin, on the real schema (PGlite, or the lab Postgres with
// PLIMAIL_TEST_DATABASE_URL). The responses are checked against the contract (`validateResponses`).
import * as contract from '@plimail/contract';
import { BinaryBody, type RouteContract } from '@plimail/contract';
import { createLogger } from '@plimail/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createTestDb, type TestDb } from './testing/db.ts';
import { createTestApp, createTestDeps, loginCookie } from './testing.ts';
import { PgUserDirectory } from './users.ts';

const NUL = 'a\u0000b';
/** The value of the params a probe does not target: well formed, so the NUL is the only bad input. */
const ID = '6f1c1a54-8c7e-4c55-9d43-1b1f0b6a7f10';
const WITH_BODY = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Every route contract exported by @plimail/contract, once. */
function allContracts(): RouteContract[] {
  const byId = new Map<string, RouteContract>();
  for (const value of Object.values(contract)) {
    if (!Array.isArray(value)) continue;
    for (const r of value as unknown[]) {
      const c = r as Partial<RouteContract>;
      // The CardDAV routes (`auth: 'basic'`) are mounted by dav/, not through route.ts.
      if (
        c &&
        typeof c.id === 'string' &&
        typeof c.path === 'string' &&
        c.responses &&
        c.auth !== ('basic' as string)
      ) {
        byId.set(c.id, c as RouteContract);
      }
    }
  }
  return [...byId.values()];
}

/** The field names of an object schema, or a guess when the schema is something else. */
function keysOf(schema: unknown, fallback: string[]): string[] {
  let s = schema;
  // Unwrap effects such as .optional(), .default() or .transform() down to the object, if there is one.
  for (let i = 0; i < 5 && s instanceof z.ZodType; i++) {
    if (s instanceof z.ZodObject) return Object.keys(s.shape).length ? Object.keys(s.shape) : fallback;
    const def = (s as { def?: { innerType?: unknown; in?: unknown; schema?: unknown } }).def;
    s = def?.innerType ?? def?.in ?? def?.schema;
  }
  return fallback;
}

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
}, 60_000);
afterAll(async () => {
  await t?.close();
});

async function build() {
  const deps = createTestDeps({}, t.db);
  (deps as { users: unknown }).users = new PgUserDirectory(t.db, createLogger({ logLevel: 'silent' }));
  const { app } = createTestApp(deps);
  const { id } = await t.db
    .insertInto('users')
    .values({ username: `nul-admin-${Math.random()}`, is_admin: true })
    .returning('id')
    .executeTakeFirstOrThrow();
  const cookie = await loginCookie(deps, { userId: id, username: 'nul-admin', isAdmin: true });
  const registered = new Set(app.routes.map((r) => `${r.method} ${r.path}`));
  return { app, cookie, registered };
}

type Probe = { name: string; path: string; init: RequestInit };

/** The requests that put a NUL in each input of a route: params, then query, then body. */
function probes(r: RouteContract, cookie: string): Probe[] {
  const headers = { 'X-Requested-With': 'Plimail', Cookie: cookie, 'Content-Type': 'application/json' };
  const params = [...r.path.matchAll(/:(\w+)/g)].map((m) => m[1] as string);
  const plain = r.path.replace(/:(\w+)/g, ID);
  const out: Probe[] = [];
  for (const p of params) {
    const path = r.path.replace(/:(\w+)/g, (_m, name) => (name === p ? encodeURIComponent(NUL) : ID));
    out.push({ name: `params.${p}`, path, init: { method: r.method, headers } });
  }
  const query = keysOf(r.query, ['q'])
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(NUL)}`)
    .join('&');
  out.push({ name: 'query', path: `${plain}?${query}`, init: { method: r.method, headers } });
  if (WITH_BODY.has(r.method) && r.body !== BinaryBody) {
    const body = Object.fromEntries(keysOf(r.body, ['name']).map((k) => [k, NUL]));
    out.push({ name: 'body', path: plain, init: { method: r.method, headers, body: JSON.stringify(body) } });
    const nested = JSON.stringify({ items: [{ deep: [NUL] }] });
    out.push({ name: 'body (nested)', path: plain, init: { method: r.method, headers, body: nested } });
  }
  return out;
}

describe('NUL in route input', () => {
  // 400 is the standard answer; 404 is what a route answers for a malformed id when its spec says so
  // (its own `onInvalid`, e.g. `Account not found`). Before route.ts refused NUL, many of these were a 500.
  it('answers 400 (or the route’s own 404 for a malformed id) on every registered route, never 500', async () => {
    const { app, cookie, registered } = await build();
    const routes = allContracts().filter((r) => registered.has(`${r.method} ${r.path}`));
    expect(routes.length).toBeGreaterThan(200);
    const failures: string[] = [];
    let sent = 0;
    for (const r of routes) {
      for (const probe of probes(r, cookie)) {
        sent++;
        let status: number;
        try {
          status = (await app.request(probe.path, probe.init)).status;
        } catch (err) {
          failures.push(`${r.id} ${probe.name}: threw ${(err as Error).message}`);
          continue;
        }
        if (status !== 400 && status !== 404) failures.push(`${r.id} ${probe.name}: ${status}`);
      }
    }
    expect(failures).toEqual([]);
    expect(sent).toBeGreaterThan(routes.length);
  }, 120_000);

  it('names the part and the field in the standard message', async () => {
    const { app, cookie } = await build();
    const headers = { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' };
    const login = await app.request('/api/auth/login', {
      method: 'POST',
      headers,
      body: JSON.stringify({ username: NUL, password: 'x' }),
    });
    expect(login.status).toBe(400);
    expect(await login.json()).toMatchObject({ error: expect.stringMatching(/NUL character not allowed/) });
    const invite = await app.request(`/api/auth/invite/${encodeURIComponent(NUL)}`, { headers });
    expect(invite.status).toBe(400);
    const search = await app.request(`/api/contacts?search=${encodeURIComponent(NUL)}`, {
      headers: { ...headers, Cookie: cookie },
    });
    expect(search.status).toBe(400);
    expect(await search.json()).toEqual({ error: 'Invalid query: search: NUL character not allowed' });
  });
});
