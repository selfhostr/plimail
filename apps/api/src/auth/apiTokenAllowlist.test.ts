// Every route of the contract called with an API token that holds every scope: only the routes of the allowlist
// get past the gate, every other one answers 403 `token_not_allowed`. A route added to the contract is covered
// here without a change, closed until someone lists it.
import { createHash } from 'node:crypto';
import * as contract from '@plimail/contract';
import { API_TOKEN_SCOPES, type RouteContract } from '@plimail/contract';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { backgroundIdle } from '../background.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf } from '../testing.ts';
import { PgUserDirectory } from '../users.ts';
import { API_TOKEN_ALLOWLIST, API_TOKEN_NOT_ALLOWED, API_TOKEN_SCOPE_MISSING } from './apiTokenAllowlist.ts';

const TOKEN = `plm_${'Q'.repeat(43)}`;
const UUID = '00000000-0000-4000-8000-000000000000';

const routes: RouteContract[] = Object.entries(contract)
  .filter(([name, value]) => name.endsWith('Routes') && name !== 'davRoutes' && Array.isArray(value))
  .flatMap(([, value]) => value as unknown as RouteContract[]);

/** Path values that every param schema of the contract takes (ids are UUIDs or free strings). */
const concrete = (path: string) => path.replace(/:\w+/g, UUID);

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});
afterEach(async () => {
  await backgroundIdle();
});

async function tokenApp(scopes: readonly string[]) {
  await sql`TRUNCATE users, system_settings, api_tokens CASCADE`.execute(t.db);
  const deps = createTestDeps({}, t.db);
  (deps as { users: unknown }).users = new PgUserDirectory(t.db, deps.log);
  const { id } = await t.db
    .insertInto('users')
    .values({ username: 'ann', password_hash: 'x', is_admin: true })
    .returning('id')
    .executeTakeFirstOrThrow();
  await t.pool.query(
    `INSERT INTO system_settings (key, value, updated_at) VALUES ('api_tokens_enabled', 'true', NOW())`,
  );
  const token = await t.pool.query(
    `INSERT INTO api_tokens (user_id, name, token_hash, scopes, expires_at, confirmed_with)
     VALUES ($1, 'all', $2, $3::jsonb, NOW() + interval '1 day', 'password') RETURNING id`,
    [id, createHash('sha256').update(TOKEN).digest('hex'), JSON.stringify(scopes)],
  );
  const { app } = createTestApp(deps);
  // The walk makes more requests than a token may in a minute.
  const unlimited = () => deps.auth.limiter.reset(`api-token:${token.rows[0].id}`);
  return { app, unlimited };
}

async function callWithToken(target: Awaited<ReturnType<typeof tokenApp>>, route: RouteContract) {
  target.unlimited();
  const res = await target.app.request(concrete(route.path), {
    method: route.method,
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: route.method === 'GET' ? undefined : '{}',
    redirect: 'manual',
  });
  const body = res.headers.get('content-type')?.includes('json') ? await jsonOf(res) : null;
  return { status: res.status, code: body?.code as string | undefined };
}

describe('the API token allowlist', () => {
  it('names only routes of the contract, under /api', () => {
    const byId = new Map(routes.map((r) => [r.id, r]));
    for (const id of Object.keys(API_TOKEN_ALLOWLIST)) {
      expect(byId.has(id), id).toBe(true);
      expect(byId.get(id)?.path.startsWith('/api/'), id).toBe(true);
    }
  });

  it('never opens the sign-in, session, token, admin or account routes', () => {
    const forbidden =
      /^(auth|authQr|passkeys|totp|oidc|apiTokens\.(list|create|revoke)|admin|accounts\.(create|delete|update))/;
    expect(Object.keys(API_TOKEN_ALLOWLIST).filter((id) => forbidden.test(id))).toEqual([]);
  });

  it('lets a token with every scope through to the listed routes only', async () => {
    const app = await tokenApp(API_TOKEN_SCOPES);
    const passed: string[] = [];
    const wrong: string[] = [];
    for (const route of routes) {
      // Outside /api a token is not a credential at all (CardDAV discovery, the OAuth sign-ins).
      if (!route.path.startsWith('/api/')) continue;
      // The bot routes take a bot token only: they are held to that below, not to the gate of the API tokens.
      if (route.id.startsWith('botApi.')) continue;
      const { status, code } = await callWithToken(app, route);
      const refused = status === 403 && code === API_TOKEN_NOT_ALLOWED;
      if (!refused) passed.push(route.id);
      if (refused === Object.hasOwn(API_TOKEN_ALLOWLIST, route.id))
        wrong.push(`${route.id}: ${status} ${code ?? ''}`);
    }
    expect(wrong).toEqual([]);
    expect(passed.sort()).toEqual(Object.keys(API_TOKEN_ALLOWLIST).sort());
  });

  it('gives an API token nothing on a bot route, and a bot token nothing on a user route', async () => {
    const app = await tokenApp(API_TOKEN_SCOPES);
    const hits: string[] = [];
    for (const route of routes.filter((r) => r.id.startsWith('botApi.'))) {
      expect(Object.hasOwn(API_TOKEN_ALLOWLIST, route.id), route.id).toBe(false);
      const { status } = await callWithToken(app, route);
      // refused as a wrong bot token (401), or as a malformed request (400) before anything is looked at
      if (status !== 401 && status !== 400) hits.push(`${route.id}: ${status}`);
    }
    expect(hits).toEqual([]);
    // a bot token (plb_) on the user routes of the bots: no session, no API token, nothing
    const BOT = `plb_${'Q'.repeat(43)}`;
    for (const route of routes.filter((r) => r.id.startsWith('chat.') && r.path.includes('/bots'))) {
      const res = await app.app.request(concrete(route.path), {
        method: route.method,
        headers: {
          Authorization: `Bearer ${BOT}`,
          'Content-Type': 'application/json',
          'X-Requested-With': 'Plimail',
        },
        body: route.method === 'GET' ? undefined : '{}',
      });
      expect([route.id, res.status]).toEqual([route.id, 401]);
    }
  });

  it('holds a listed route to its scope', async () => {
    const app = await tokenApp([]);
    for (const route of routes) {
      const entry = API_TOKEN_ALLOWLIST[route.id];
      if (!entry) continue;
      const { status, code } = await callWithToken(app, route);
      if (entry.scope)
        expect({ id: route.id, status, code }).toEqual({
          id: route.id,
          status: 403,
          code: API_TOKEN_SCOPE_MISSING,
        });
      else expect(code, route.id).not.toBe(API_TOKEN_SCOPE_MISSING);
    }
  });
});
