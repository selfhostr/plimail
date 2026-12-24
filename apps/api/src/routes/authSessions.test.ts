// auth.sessions, auth.revokeSession, auth.revokeOtherSessions and auth.events on the real schema (PGlite,
// or the lab Postgres with PLIMAIL_TEST_DATABASE_URL), the sessions in PgSessionStore.
import { createHash } from 'node:crypto';
import { createLogger } from '@plimail/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PgSessionStore } from '../pgSessionStore.ts';
import { SESSION_IDLE_MS, signSessionId } from '../session.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, type TestDeps } from '../testing.ts';
import { PgUserDirectory } from '../users.ts';
import { sessionHandle } from './authSessions.ts';

const XRW = { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' };
const UA = 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});
beforeEach(async () => {
  await sql`TRUNCATE users, auth_events, sessions CASCADE`.execute(t.db);
});

function build() {
  const deps = createTestDeps({}, t.db) as TestDeps;
  (deps as { sessions: unknown }).sessions = new PgSessionStore(t.db);
  (deps as { users: unknown }).users = new PgUserDirectory(t.db, createLogger({ logLevel: 'silent' }));
  const closed: string[] = [];
  deps.hub.closeSession = (id) => void closed.push(id);
  deps.hub.closeUser = (userId, except) => void closed.push(`user:${userId}:${except}`);
  const { app } = createTestApp(deps);
  return { app, deps, closed };
}

async function user(name: string): Promise<string> {
  const r = await t.db
    .insertInto('users')
    .values({ username: name })
    .returning('id')
    .executeTakeFirstOrThrow();
  return r.id;
}

/** A signed-in session stored under `sid`, and its cookie. */
async function session(deps: TestDeps, sid: string, userId: string, extra: Record<string, unknown> = {}) {
  await deps.sessions.create(
    sid,
    { userId, username: 'x', ...extra },
    new Date(Date.now() + SESSION_IDLE_MS),
  );
  return `connect.sid=${encodeURIComponent(signSessionId(sid, deps.config.sessionSecret))}`;
}

const req = (app: ReturnType<typeof build>['app'], cookie: string, method: string, path: string) =>
  app.request(path, { method, headers: { ...XRW, Cookie: cookie } });

describe('auth.sessions', () => {
  it('lists only the user’s sessions, the current first, with a hash for id and the sign-in client', async () => {
    const { app, deps } = build();
    const ann = await user('ann');
    const bob = await user('bob');
    const cookie = await session(deps, 'ann-current', ann, { signInIp: '203.0.113.7', signInUserAgent: UA });
    await session(deps, 'ann-other', ann);
    await session(deps, 'bob-1', bob);
    await deps.sessions.create('pending', { pendingUserId: ann }, new Date(Date.now() + 60_000));

    const res = await req(app, cookie, 'GET', '/api/auth/sessions');
    expect(res.status).toBe(200);
    const { sessions } = await jsonOf(res);
    expect(sessions).toHaveLength(2);
    expect(sessions[0]).toMatchObject({
      id: sessionHandle('ann-current'),
      current: true,
      ip: '203.0.113.7',
      userAgent: UA,
    });
    expect(sessions[1]).toMatchObject({
      id: sessionHandle('ann-other'),
      current: false,
      ip: null,
      userAgent: null,
    });
    const text = JSON.stringify(sessions);
    expect(text).not.toContain('ann-current');
    expect(text).not.toContain(sessionHandle('bob-1'));
    expect(Date.parse(sessions[0].lastSeenAt)).toBeGreaterThanOrEqual(Date.parse(sessions[0].createdAt));
  });

  it('keeps the client of a completed sign-in on the session', async () => {
    const { app } = build();
    const res = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { ...XRW, 'User-Agent': UA, 'X-Forwarded-For': '198.51.100.20' },
      body: JSON.stringify({ username: 'first', password: 'password-123-long' }),
    });
    expect(res.status).toBe(200);
    const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0] as string;
    const { sessions } = await jsonOf(await req(app, cookie, 'GET', '/api/auth/sessions'));
    expect(sessions).toEqual([
      expect.objectContaining({ current: true, ip: '198.51.100.20', userAgent: UA }),
    ]);
  });
});

describe('auth.revokeSession', () => {
  it('ends one of the user’s other sessions and closes its sockets', async () => {
    const { app, deps, closed } = build();
    const ann = await user('ann');
    const cookie = await session(deps, 'ann-current', ann);
    const other = await session(deps, 'ann-other', ann);
    const res = await req(app, cookie, 'DELETE', `/api/auth/sessions/${sessionHandle('ann-other')}`);
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toEqual({ ok: true });
    expect(await deps.sessions.get('ann-other')).toBeNull();
    expect(closed).toEqual(['ann-other']);
    expect((await req(app, other, 'GET', '/api/auth/sessions')).status).toBe(401);
  });

  it('refuses the current session, and answers 404 for another user’s session (INV-24)', async () => {
    const { app, deps, closed } = build();
    const ann = await user('ann');
    const bob = await user('bob');
    const cookie = await session(deps, 'ann-current', ann);
    await session(deps, 'bob-1', bob);
    const self = await req(app, cookie, 'DELETE', `/api/auth/sessions/${sessionHandle('ann-current')}`);
    expect(self.status).toBe(400);
    const foreign = await req(app, cookie, 'DELETE', `/api/auth/sessions/${sessionHandle('bob-1')}`);
    expect(foreign.status).toBe(404);
    expect(await jsonOf(foreign)).toEqual({ error: 'Session not found' });
    // The raw session id is not a handle either.
    expect((await req(app, cookie, 'DELETE', '/api/auth/sessions/bob-1')).status).toBe(404);
    expect(await deps.sessions.get('bob-1')).not.toBeNull();
    expect(await deps.sessions.get('ann-current')).not.toBeNull();
    expect(closed).toEqual([]);
  });
});

describe('auth.revokeOtherSessions', () => {
  it('forgets the other trusted browsers, not this one nor another user’s, and leaves the API tokens', async () => {
    const { app, deps } = build();
    const [ann, bob] = [await user('ann'), await user('bob')];
    const hash = (v: string) => createHash('sha256').update(v).digest('hex');
    for (const [u, v] of [
      [ann, 'here'],
      [ann, 'elsewhere'],
      [bob, 'bobs'],
    ] as const)
      await t.pool.query('INSERT INTO trusted_devices (user_id, token_hash) VALUES ($1, $2)', [u, hash(v)]);
    await t.pool.query(
      `INSERT INTO api_tokens (user_id, name, token_hash, expires_at, confirmed_with)
       VALUES ($1, 't', 'h', now() + interval '1 day', 'password')`,
      [ann],
    );
    const cookie = await session(deps, 'ann-current', ann);
    const res = await req(app, `${cookie}; mf_td=here`, 'POST', '/api/auth/sessions/revoke-others');
    expect(res.status).toBe(200);
    const left = await t.pool.query('SELECT token_hash FROM trusted_devices');
    expect(left.rows.map((r) => r.token_hash).sort()).toEqual([hash('here'), hash('bobs')].sort());
    expect((await t.pool.query('SELECT 1 FROM api_tokens WHERE user_id = $1', [ann])).rows).toHaveLength(1);
  });

  it('ends every other session of the user only', async () => {
    const { app, deps, closed } = build();
    const ann = await user('ann');
    const bob = await user('bob');
    const cookie = await session(deps, 'ann-current', ann);
    await session(deps, 'ann-2', ann);
    await session(deps, 'ann-3', ann);
    await session(deps, 'bob-1', bob);
    const res = await req(app, cookie, 'POST', '/api/auth/sessions/revoke-others');
    expect(await jsonOf(res)).toEqual({ ok: true, revoked: 2 });
    expect(await deps.sessions.get('ann-current')).not.toBeNull();
    expect(await deps.sessions.get('ann-2')).toBeNull();
    expect(await deps.sessions.get('bob-1')).not.toBeNull();
    expect(closed).toEqual([`user:${ann}:ann-current`]);
  });
});

describe('auth.events', () => {
  async function event(userId: string | null, type: string, at: string, success = true) {
    await t.db
      .insertInto('auth_events')
      .values({
        event_type: type,
        user_id: userId,
        username: 'x',
        ip: '198.51.100.4',
        success,
        created_at: new Date(at),
      })
      .execute();
  }

  it('returns the user’s own events, newest first, paged by limit and before', async () => {
    const { app, deps } = build();
    const ann = await user('ann');
    const bob = await user('bob');
    const cookie = await session(deps, 'ann-current', ann);
    await event(ann, 'login_success', '2026-12-01T08:00:00Z');
    await event(ann, 'login_fail', '2026-12-01T09:00:00Z', false);
    await event(ann, 'password_changed', '2026-12-01T10:00:00Z');
    await event(bob, 'login_success', '2026-12-01T11:00:00Z');
    await event(null, 'login_fail', '2026-12-01T12:00:00Z', false);

    const all = await jsonOf(await req(app, cookie, 'GET', '/api/auth/events'));
    expect(all.events.map((e: { type: string }) => e.type)).toEqual([
      'password_changed',
      'login_fail',
      'login_success',
    ]);
    expect(all.events[1]).toEqual({
      id: expect.any(String),
      type: 'login_fail',
      at: '2026-12-01T09:00:00.000Z',
      ip: '198.51.100.4',
      userAgent: null,
      success: false,
    });
    const page = await jsonOf(
      await req(app, cookie, 'GET', '/api/auth/events?limit=1&before=2026-12-01T10:00:00.000Z'),
    );
    expect(page.events.map((e: { type: string }) => e.type)).toEqual(['login_fail']);
  });

  it('refuses a bad limit or date', async () => {
    const { app, deps } = build();
    const cookie = await session(deps, 'ann-current', await user('ann'));
    expect((await req(app, cookie, 'GET', '/api/auth/events?limit=0')).status).toBe(400);
    expect((await req(app, cookie, 'GET', '/api/auth/events?limit=abc')).status).toBe(400);
    expect((await req(app, cookie, 'GET', '/api/auth/events?before=yesterday')).status).toBe(400);
    expect((await req(app, cookie, 'GET', '/api/auth/events?limit=500')).status).toBe(200);
  });
});
