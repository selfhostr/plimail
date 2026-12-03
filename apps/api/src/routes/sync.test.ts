// sync.status (specs/api/sync.md#syncstatus).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import { RECENT_ERRORS_ACCOUNTS_MAX, RecentErrors, syncStateOf } from './sync.ts';

type Row = Record<string, unknown>;
let t: TestDb;
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows as Row[];

async function insert(table: string, row: Row): Promise<string> {
  const cols = Object.keys(row);
  const [r] = await q(
    `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
    Object.values(row),
  );
  return r?.id as string;
}

async function world() {
  const deps: TestDeps = createTestDeps();
  deps.db = t.db;
  const { app } = createTestApp(deps);
  async function user(preferences: Row = {}) {
    const tag = `s-${++n}-${randomUUID().slice(0, 8)}`;
    const userId = await insert('users', {
      username: tag,
      password_hash: 'x',
      preferences: JSON.stringify(preferences),
    });
    deps.users.add(userId);
    const cookie = await loginCookie(deps, { userId });
    const account = (extra: Row = {}) =>
      insert('email_accounts', {
        user_id: userId,
        name: 'Work',
        email_address: `${tag}@example.org`,
        ...extra,
      });
    return { userId, cookie, account };
  }
  const get = (cookie: string) => app.request('/api/sync-status', { headers: { cookie } });
  return { deps, user, get };
}

describe('sync.status', () => {
  it('needs a session', async () => {
    const w = await world();
    expect((await w.get('')).status).toBe(401);
  });

  it("lists only the user's accounts, with folders, state and errors", async () => {
    const w = await world();
    const ann = await w.user({ syncInterval: 30 });
    const bob = await w.user();
    const running = await ann.account({ sort_order: 0 });
    const off = await ann.account({ sort_order: 1, enabled: false });
    await bob.account();
    await q(
      "INSERT INTO folders (account_id, name, path, status_synced_at) VALUES ($1, 'INBOX', 'INBOX', '2026-12-02T10:00:00Z'), ($1, 'Archive', 'Archive', NULL)",
      [running],
    );
    await w.deps.engine.start(running);
    w.deps.engine.fail(running, 'Connection timed out');
    w.deps.engine.fail(running, 'Connection timed out');
    w.deps.engine.fail(running, 'Login refused');

    const res = await w.get(ann.cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { accounts: Row[] };
    expect(body.accounts.map((a) => a.accountId)).toEqual([running, off]);
    const [a, b] = body.accounts as [Row, Row];
    expect(a).toMatchObject({ state: 'failed', connected: false, mode: null, pollIntervalSec: null });
    expect((a.recentErrors as Row[]).map((e) => e.error)).toEqual(['Login refused', 'Connection timed out']);
    expect(a.folders).toEqual([
      { path: 'Archive', lastSyncAt: expect.any(String), lastMembershipCheckAt: null, synced: true },
      {
        path: 'INBOX',
        lastSyncAt: expect.any(String),
        lastMembershipCheckAt: '2026-12-02T10:00:00.000Z',
        synced: true,
      },
    ]);
    expect(b).toMatchObject({
      state: 'stopped',
      mode: null,
      connected: false,
      recentErrors: [],
      folders: [],
    });
  });

  it('reports a polled account with the interval the engine applies', async () => {
    const w = await world();
    const ann = await w.user({ syncInterval: 30 });
    const id = await ann.account();
    w.deps.engine.health = () => ({
      connected: true,
      idling: false,
      mode: 'poll',
      lastSyncAt: '2026-12-02T18:00:00.000Z',
      lastError: null,
      cooldownUntil: null,
      state: 'polling',
      problem: null,
      lastSyncAgeMs: 0,
    });
    const body = (await (await w.get(ann.cookie)).json()) as { accounts: Row[] };
    expect(body.accounts[0]).toMatchObject({
      accountId: id,
      state: 'polling',
      pollIntervalSec: 30,
      lastSyncAt: '2026-12-02T18:00:00.000Z',
    });
  });
});

describe('syncStateOf', () => {
  const base = { connected: true, idling: true, mode: 'idle' as const, lastSyncAt: null, lastError: null };
  const now = Date.parse('2026-12-02T18:00:00Z');
  it("prefers the engine's own state", () => {
    expect(syncStateOf({ ...base, state: 'failed' }, now)).toBe('failed');
    expect(syncStateOf({ ...base, state: 'weird' }, now)).toBe('idle');
  });
  it('reads the other fields otherwise', () => {
    expect(syncStateOf({ ...base, idling: false }, now)).toBe('syncing');
    expect(syncStateOf({ ...base, mode: 'poll', idling: false }, now)).toBe('polling');
    expect(
      syncStateOf({ ...base, connected: false, mode: null, cooldownUntil: '2026-12-02T18:01:00Z' }, now),
    ).toBe('reconnecting');
    expect(syncStateOf({ ...base, connected: false, mode: null, lastError: 'x' }, now)).toBe('failed');
    expect(syncStateOf({ ...base, connected: false, mode: null }, now)).toBe('stopped');
  });
});

describe('RecentErrors', () => {
  it('keeps 10, most recent first, and folds a repeat of the latest', () => {
    const r = new RecentErrors();
    for (let i = 0; i < 12; i++) r.add('a', { at: `t${i}`, code: 'connection', error: `e${i}` });
    r.add('a', { at: 'later', code: 'connection', error: 'e11' });
    const list = r.of('a');
    expect(list).toHaveLength(10);
    expect(list[0]).toEqual({ at: 'later', code: 'connection', error: 'e11' });
    expect(list[9]?.error).toBe('e2');
  });

  it('keeps a bounded number of accounts, dropping the one that failed least recently', () => {
    const r = new RecentErrors();
    for (let i = 0; i < RECENT_ERRORS_ACCOUNTS_MAX; i++)
      r.add(`acc${i}`, { at: 't', code: 'connection', error: 'e' });
    r.add('acc0', { at: 't2', code: 'connection', error: 'again' });
    r.add('new', { at: 't3', code: 'connection', error: 'e' });
    expect(r.size).toBe(RECENT_ERRORS_ACCOUNTS_MAX);
    expect(r.of('acc1')).toEqual([]);
    expect(r.of('acc0')).toHaveLength(2);
    expect(r.of('new')).toHaveLength(1);
  });
});
