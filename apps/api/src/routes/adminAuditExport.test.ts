// The security log narrowed on the server and downloaded (specs/api/admin.md#adminexportauthevents): the filter and
// the dates, CSV a spreadsheet opens without running anything, JSON, the bound, the trace the download leaves.
import { AUTH_EVENTS_EXPORT_MAX } from '@plimail/contract';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie } from '../testing.ts';

let t: TestDb;
let get: (path: string, who?: 'admin' | 'user') => Promise<Response>;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => t?.close());
beforeEach(async () => {
  await t.pool.query('TRUNCATE auth_events CASCADE');
  const deps = createTestDeps();
  deps.db = t.db;
  const cookies: Record<string, string> = {};
  for (const who of ['admin', 'user']) {
    const { rows } = await t.pool.query(
      `INSERT INTO users (username, password_hash, is_admin) VALUES ($1, 'x', $2)
       ON CONFLICT (username) DO UPDATE SET is_admin = EXCLUDED.is_admin RETURNING id`,
      [`audit-${who}`, who === 'admin'],
    );
    deps.users.add(rows[0].id, who === 'admin');
    cookies[who] = await loginCookie(deps, { userId: rows[0].id });
  }
  const { app } = createTestApp(deps);
  get = async (path, who = 'admin') =>
    app.request(path, { headers: { cookie: cookies[who] as string, 'X-Requested-With': 'Plimail' } });
});

const event = (type: string, username: string, ok: boolean, at: string, actor: string | null = null) =>
  t.pool.query(
    `INSERT INTO auth_events (event_type, username, success, created_at, actor_username, ip)
     VALUES ($1, $2, $3, $4, $5, '192.0.2.10')`,
    [type, username, ok, at, actor],
  );

const LIST = '/api/admin/auth-events';
const FILE = '/api/admin/auth-events/export';

async function seed() {
  await event('login', 'claire', true, '2026-12-01T08:00:00Z');
  await event('login_failed', '=cmd|calc', false, '2026-12-02T08:00:00Z');
  await event('admin_user_create', 'zoé; "la" petite', true, '2026-12-03T08:00:00Z', 'noe');
}

describe('admin.getAuthEvents: narrowed by the server', () => {
  it('by kind and by dates, the total with them', async () => {
    await seed();
    const types = async (q: string) => {
      const b = await jsonOf(await get(`${LIST}?${q}`));
      return [b.total, b.events.map((e: { event_type: string }) => e.event_type)];
    };
    expect(await types('')).toEqual([3, ['admin_user_create', 'login_failed', 'login']]);
    expect(await types('kind=failed')).toEqual([1, ['login_failed']]);
    expect(await types('kind=admin')).toEqual([1, ['admin_user_create']]);
    expect(await types('kind=signin&limit=1')).toEqual([2, ['login_failed']]);
    expect(await types('from=2026-12-02T08:00:00Z&to=2026-12-03T08:00:00Z')).toEqual([1, ['login_failed']]);
  });

  it('refuses a kind or a date it does not know', async () => {
    expect((await get(`${LIST}?kind=nope`)).status).toBe(400);
    expect((await get(`${LIST}?from=yesterday`)).status).toBe(400);
  });
});

describe('admin.exportAuthEvents', () => {
  it('writes a CSV for a spreadsheet: byte order mark, quoted cells, nothing it would run', async () => {
    await seed();
    const res = await get(`${FILE}?to=2026-12-04T00:00:00Z&separator=semicolon`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toMatch(
      /^attachment; filename="plimail-audit-\d{4}-\d\d-\d\d\.csv"$/,
    );
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder().decode(bytes).split('\r\n')).toEqual([
      'created_at_utc;event_type;username;actor_username;ip;success;user_id;detail',
      '2026-12-03 08:00:00;"admin_user_create";"zoé; ""la"" petite";"noe";"192.0.2.10";"true";"";""',
      '2026-12-02 08:00:00;"login_failed";"\'=cmd|calc";"";"192.0.2.10";"false";"";""',
      '2026-12-01 08:00:00;"login";"claire";"";"192.0.2.10";"true";"";""',
      '',
    ]);
  });

  it('keeps the filter, as JSON too', async () => {
    await seed();
    const res = await get(`${FILE}?format=json&kind=failed`);
    expect(res.headers.get('content-disposition')).toMatch(/\.json"$/);
    expect(await jsonOf(res)).toMatchObject([
      { event_type: 'login_failed', username: '=cmd|calc', created_at: '2026-12-02T08:00:00.000Z' },
    ]);
    expect(await jsonOf(await get(`${FILE}?format=json&to=2020-01-01T00:00:00Z`))).toEqual([]);
  });

  it('writes every row once across its batches, up to the bound', async () => {
    await t.pool.query(
      `INSERT INTO auth_events (event_type, username, success, created_at)
       SELECT 'login', 'u' || g, true, '2026-12-01T00:00:00Z' FROM generate_series(1, $1) g`,
      [AUTH_EVENTS_EXPORT_MAX + 10],
    );
    const rows = (await jsonOf(await get(`${FILE}?format=json`))) as { id: string }[];
    expect(rows).toHaveLength(AUTH_EVENTS_EXPORT_MAX);
    expect(new Set(rows.map((r) => r.id)).size).toBe(AUTH_EVENTS_EXPORT_MAX);
  });

  it('leaves a trace in the log it gives, and is for admins only', async () => {
    expect((await get(FILE, 'user')).status).toBe(403);
    await (await get(FILE)).text();
    const { rows } = await t.pool.query('SELECT event_type, actor_username, success FROM auth_events');
    expect(rows).toEqual([
      { event_type: 'admin_audit_export', actor_username: 'audit-admin', success: true },
    ]);
  });

  it('is counted: 429 past twenty in ten minutes', async () => {
    for (let i = 0; i < 20; i++) await (await get(FILE)).text();
    const res = await get(FILE);
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBeTruthy();
  });
});
