import { describe, expect, it } from 'vitest';
import type { StatusCadence } from '../sync/counts.ts';
import { FRESHNESS_GRACE_MS, StatusFreshnessWatch, statusBoundMs, statusFreshness } from './freshness.ts';
import type { FolderState } from './rules.ts';

const MIN = 60_000;

function folder(path: string, observedAt: number | null): FolderState {
  return {
    id: `id-${path}`,
    path,
    cachedTotal: 0,
    cachedUnread: 0,
    attemptedAt: observedAt === null ? null : new Date(observedAt),
    server: observedAt === null ? null : { total: 0, unread: 0, at: new Date(observedAt) },
    statusError: null,
    checkpoint: { uidNext: null, uidValidity: null, modseq: null, at: null },
  };
}

const paths = (n: number) => ['INBOX', ...Array.from({ length: n - 1 }, (_, i) => `F${i}`)];

/**
 * The scheduler's rotation (rules 70 and 76) on a healthy account: INBOX every cycle, `share` other
 * folders per cycle, least recently asked first.
 */
function rotate(all: string[], share: number, cycleMs: number, cycles: number) {
  const at = new Map<string, number>();
  const others = all.filter((p) => p !== 'INBOX');
  let t = 0;
  for (let c = 0; c < cycles; c++) {
    t = c * cycleMs;
    at.set('INBOX', t);
    others.sort((a, b) => (at.get(a) ?? -1) - (at.get(b) ?? -1));
    for (const p of others.slice(0, share)) at.set(p, t);
  }
  return { at, end: t };
}

describe('statusBoundMs', () => {
  it('uses the fixed allowances before a cadence is measured, the measured cadence after', () => {
    expect(statusBoundMs('INBOX', 30, null)).toBe(180_000);
    expect(statusBoundMs('Archive', 30, null)).toBe(Math.ceil(29 / 5) * MIN * 1.5);
    const slow: StatusCadence = { cycleMs: 2 * MIN, rotationMs: 12 * MIN, lastCycleAt: 0 };
    expect(statusBoundMs('INBOX', 30, slow)).toBe(6 * MIN);
    expect(statusBoundMs('Archive', 30, slow)).toBe(24 * MIN);
  });
});

describe('statusFreshness', () => {
  it('a healthy rotation never has a stale folder, whatever its pace', () => {
    for (const [n, share, cycleMs] of [
      [30, 5, MIN],
      [120, 5, MIN],
      [40, 20, 2 * MIN],
      [8, 5, 75_000],
    ] as const) {
      const all = paths(n);
      const cadence: StatusCadence = {
        cycleMs,
        rotationMs: Math.ceil((n - 1) / share) * cycleMs,
        lastCycleAt: 0,
      };
      const { at, end } = rotate(all, share, cycleMs, 400);
      const folders = all.map((p) => folder(p, at.get(p) ?? null));
      // just before the next cycle, the worst moment
      const now = end + cycleMs - 1;
      expect(statusFreshness(folders, cadence, () => 0, now).stale).toBe(0);
    }
  });

  it('counts a folder the rotation left behind, a folder never observed, and the oldest age', () => {
    const cadence: StatusCadence = { cycleMs: MIN, rotationMs: 6 * MIN, lastCycleAt: 0 };
    const now = 100 * MIN;
    const folders = [
      folder('INBOX', now - MIN),
      folder('Fresh', now - 5 * MIN),
      folder('Behind', now - 40 * MIN),
      folder('Never', null),
    ];
    expect(statusFreshness(folders, cadence, () => 0, now)).toEqual({
      folders: 4,
      stale: 2,
      neverObserved: 1,
      oldestAgeMs: 40 * MIN,
      boundMs: 12 * MIN,
    });
  });

  it('a stopped scheduler makes INBOX stale after three cycles', () => {
    const cadence: StatusCadence = { cycleMs: MIN, rotationMs: 6 * MIN, lastCycleAt: 0 };
    const folders = [folder('INBOX', 0)];
    expect(statusFreshness(folders, cadence, () => 0, 3 * MIN).stale).toBe(0);
    expect(statusFreshness(folders, cadence, () => 0, 3 * MIN + 1).stale).toBe(1);
  });
});

describe('StatusFreshnessWatch', () => {
  function setup(folders: FolderState[], cadence: StatusCadence | null) {
    let now = 1_000 * MIN;
    const warns: unknown[] = [];
    const infos: unknown[] = [];
    const accounts = new Set(['a']);
    const list = { folders };
    const watch = new StatusFreshnessWatch({
      accounts: () => accounts,
      folders: async () => list.folders,
      cadence: () => cadence,
      log: { warn: (o: unknown) => warns.push(o), info: (o: unknown) => infos.push(o) },
      now: () => now,
    });
    return { watch, warns, infos, accounts, list, advance: (ms: number) => (now += ms), now: () => now };
  }

  it('judges nothing during the grace after a start, even samples from before the restart', async () => {
    const cadence: StatusCadence = { cycleMs: MIN, rotationMs: 6 * MIN, lastCycleAt: 0 };
    const t = setup([folder('INBOX', 0), folder('Old', 0)], cadence);
    expect(t.watch.freshness('a')).toBeUndefined();
    await t.watch.checkAll();
    expect(t.watch.freshness('a')).toMatchObject({ folders: 2, stale: 0 });
    t.advance(FRESHNESS_GRACE_MS - 1);
    await t.watch.checkAll();
    expect(t.watch.freshness('a')?.stale).toBe(0);
    expect(t.warns).toHaveLength(0);
    // nothing refreshed them since the start: past the grace INBOX (3 cycles) is stale, the other folder
    // once its own bound (2 rotations, 12 min) has gone by as well
    t.advance(2);
    await t.watch.checkAll();
    expect(t.watch.freshness('a')?.stale).toBe(1);
    expect(t.warns).toMatchObject([{ accountId: 'a', stale: 1, signal: 'status_stale' }]);
    t.advance(2 * MIN);
    await t.watch.checkAll();
    expect(t.watch.freshness('a')?.stale).toBe(2);
    // logged once, not on every check
    expect(t.warns).toHaveLength(1);
    // the scheduler caught up
    t.list.folders = [folder('INBOX', t.now()), folder('Old', t.now())];
    await t.watch.checkAll();
    expect(t.watch.freshness('a')?.stale).toBe(0);
    expect(t.infos).toHaveLength(1);
  });

  it('gives a folder that appeared later its own bound from when it was first seen', async () => {
    const cadence: StatusCadence = { cycleMs: MIN, rotationMs: 6 * MIN, lastCycleAt: 0 };
    const t = setup([folder('INBOX', 0)], cadence);
    await t.watch.checkAll();
    t.advance(FRESHNESS_GRACE_MS + MIN);
    t.list.folders = [folder('INBOX', t.now()), folder('New', null)];
    await t.watch.checkAll();
    expect(t.watch.freshness('a')).toMatchObject({ stale: 0, neverObserved: 1 });
    t.advance(12 * MIN + 1);
    t.list.folders = [folder('INBOX', t.now()), folder('New', null)];
    await t.watch.checkAll();
    expect(t.watch.freshness('a')).toMatchObject({ stale: 1, neverObserved: 1 });
  });

  it('drops an account that no longer runs', async () => {
    const t = setup([folder('INBOX', 0)], null);
    await t.watch.checkAll();
    expect(t.watch.freshness('a')).toBeDefined();
    t.accounts.clear();
    await t.watch.checkAll();
    expect(t.watch.freshness('a')).toBeUndefined();
  });
});
