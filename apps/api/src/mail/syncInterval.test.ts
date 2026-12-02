import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeMailEngine } from '../fakeEngine.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie } from '../testing.ts';
import {
  effectiveSyncSeconds,
  RetimeScheduler,
  retimeScheduler,
  retimeUserAccounts,
  syncIntervalChanged,
} from './syncInterval.ts';

const USER = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const ON = '00000000-0000-4000-8000-0000000000a1';
const OFF = '00000000-0000-4000-8000-0000000000a2';
const THEIRS = '00000000-0000-4000-8000-0000000000a3';
const XRW = { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' };
const log = { error() {} } as never;

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
  await t.pool.query("INSERT INTO users (id, username) VALUES ($1,'u1'), ($2,'u2')", [USER, OTHER]);
  await t.pool.query(
    `INSERT INTO email_accounts (id, user_id, name, email_address, enabled) VALUES
     ($1,$4,'A','a@x.org',true), ($2,$4,'B','b@x.org',false), ($3,$5,'C','c@x.org',true)`,
    [ON, OFF, THEIRS, USER, OTHER],
  );
}, 60_000);
afterAll(() => t.close());

describe('sync interval bounds', () => {
  it('keeps 15 to 120 seconds and falls back to 60', () => {
    expect(effectiveSyncSeconds('15')).toBe(15);
    expect(effectiveSyncSeconds(120)).toBe(120);
    expect(effectiveSyncSeconds('14')).toBe(60);
    expect(effectiveSyncSeconds('121')).toBe(60);
    expect(effectiveSyncSeconds(undefined)).toBe(60);
  });

  it('only counts a change of the interval the engine would use', () => {
    expect(syncIntervalChanged(undefined, '60')).toBe(false);
    expect(syncIntervalChanged('999', '60')).toBe(false);
    expect(syncIntervalChanged('30', '45')).toBe(true);
  });
});

describe('retimeUserAccounts', () => {
  it('connects the enabled accounts of that user again, and nothing else', async () => {
    const engine = new FakeMailEngine();
    await retimeUserAccounts(t.db, engine, log, USER);
    expect(engine.calls.map((c) => [c.method, c.args[0]])).toEqual([
      ['stop', ON],
      ['start', ON],
    ]);
  });
});

describe('PATCH /api/auth/preferences syncInterval', () => {
  async function patch(body: unknown) {
    const deps = createTestDeps({}, t.db);
    deps.users.add(USER);
    const { app } = createTestApp(deps);
    const Cookie = await loginCookie(deps, { userId: USER });
    const res = await app.request('/api/auth/preferences', {
      method: 'PATCH',
      headers: { ...XRW, Cookie },
      body: JSON.stringify(body),
    });
    expect(await jsonOf(res)).toEqual({ ok: true });
    // Debounced: nothing restarts before the window is over.
    await new Promise((r) => setTimeout(r, 50));
    expect(deps.engine.calls).toEqual([]);
    await retimeScheduler(deps).flush();
    return deps.engine.calls.map((c) => c.method);
  }

  it('stores the value and retimes the accounts only when the interval changes', async () => {
    expect(await patch({ syncInterval: 30 })).toEqual(['stop', 'start']);
    const { rows } = await t.pool.query('SELECT preferences FROM users WHERE id = $1', [USER]);
    expect(rows[0].preferences.syncInterval).toBe('30');
    expect(await patch({ syncInterval: 30 })).toEqual([]);
    expect(await patch({ fontSize: 14 })).toEqual([]);
    expect(await patch({ syncInterval: 45 })).toEqual(['stop', 'start']);
  });

  it('coalesces a burst of changes into one restart', async () => {
    const deps = createTestDeps({}, t.db);
    deps.users.add(USER);
    const { app } = createTestApp(deps);
    const Cookie = await loginCookie(deps, { userId: USER });
    for (const syncInterval of [15, 120, 15, 90]) {
      await app.request('/api/auth/preferences', {
        method: 'PATCH',
        headers: { ...XRW, Cookie },
        body: JSON.stringify({ syncInterval }),
      });
    }
    await retimeScheduler(deps).flush();
    expect(deps.engine.calls.map((c) => c.method)).toEqual(['stop', 'start']);
  });
});

describe('RetimeScheduler', () => {
  function harness() {
    let now = 0;
    const timers: Array<{ at: number; fn: () => void; live: boolean }> = [];
    const runs: Array<[string, number]> = [];
    const scheduler = new RetimeScheduler(
      async (userId) => {
        runs.push([userId, now]);
      },
      {
        now: () => now,
        setTimer: (fn, ms) => {
          const timer = { at: now + ms, fn, live: true };
          timers.push(timer);
          return timer;
        },
        clearTimer: (timer) => {
          (timer as { live: boolean }).live = false;
        },
      },
    );
    const advance = async (ms: number) => {
      const end = now + ms;
      for (;;) {
        const next = timers.filter((x) => x.live && x.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        next.live = false;
        now = next.at;
        next.fn();
        await Promise.resolve();
      }
      now = end;
    };
    return { scheduler, runs, advance };
  }

  it('waits 30 s and runs once for changes in that window', async () => {
    const { scheduler, runs, advance } = harness();
    scheduler.schedule('u');
    await advance(10_000);
    scheduler.schedule('u');
    await advance(19_000);
    expect(runs).toEqual([]);
    await advance(1_000);
    expect(runs).toEqual([['u', 30_000]]);
  });

  it('restarts a user at most once a minute', async () => {
    const { scheduler, runs, advance } = harness();
    scheduler.schedule('u');
    await advance(30_000);
    scheduler.schedule('u');
    await advance(59_000);
    expect(runs).toHaveLength(1);
    await advance(1_000);
    expect(runs).toEqual([
      ['u', 30_000],
      ['u', 90_000],
    ]);
  });

  it('keeps users apart', async () => {
    const { scheduler, runs, advance } = harness();
    scheduler.schedule('a');
    scheduler.schedule('b');
    await advance(30_000);
    expect(runs.map(([id]) => id).sort()).toEqual(['a', 'b']);
  });
});
