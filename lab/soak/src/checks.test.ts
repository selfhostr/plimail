import { describe, expect, it } from 'vitest';
import {
  diffFolder,
  extendExcuse,
  type HealthView,
  isConverged,
  judgeIdle,
  parseFlags,
  rng,
  trend,
} from './checks.ts';

const now = Date.parse('2026-12-01T12:00:00Z');
const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
const healthy: HealthView = {
  mode: 'persistent',
  connected: true,
  idling: true,
  idleExpected: true,
  lastSyncAt: iso(10_000),
  lastError: null,
  cooldownUntil: null,
};
const rules = { maxSyncAgeMs: 180_000 };

describe('judgeIdle', () => {
  it('accepts an idling account that synced recently', () => {
    expect(judgeIdle(healthy, now, 0, rules)).toEqual({ ok: true, state: 'idling' });
  });

  it('flags an IDLE-capable connection that is not idling', () => {
    const v = judgeIdle({ ...healthy, idling: false }, now, 0, rules);
    expect(v).toMatchObject({ ok: false, reason: expect.stringContaining('not idling') });
  });

  it('flags an idling connection whose ticks stopped: idle alone proves nothing', () => {
    const v = judgeIdle({ ...healthy, lastSyncAt: iso(600_000) }, now, 0, rules);
    expect(v).toMatchObject({ ok: false, reason: expect.stringContaining('no successful sync') });
    expect(judgeIdle({ ...healthy, lastSyncAt: null }, now, 0, rules).ok).toBe(false);
  });

  it('accepts a documented backoff, and an injected fault until its grace ends', () => {
    const down = { ...healthy, connected: false, idling: false, lastSyncAt: null };
    expect(judgeIdle({ ...down, cooldownUntil: iso(-30_000) }, now, 0, rules)).toEqual({
      ok: true,
      state: 'backoff',
    });
    expect(judgeIdle(down, now, now + 1, rules)).toEqual({ ok: true, state: 'excused' });
    expect(judgeIdle(down, now, now, rules)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('not connected'),
    });
    // an expired cooldown is no excuse
    expect(judgeIdle({ ...down, cooldownUntil: iso(1) }, now, 0, rules).ok).toBe(false);
  });

  it('accepts poll-only accounts that poll on time, and only those', () => {
    const poll = { ...healthy, mode: 'poll-only' as const, idling: false, idleExpected: false };
    expect(judgeIdle(poll, now, 0, rules)).toEqual({ ok: true, state: 'poll-only' });
    expect(judgeIdle({ ...poll, lastSyncAt: iso(400_000) }, now, 0, rules).ok).toBe(false);
    expect(judgeIdle({ ...poll, connected: false }, now, 0, rules).ok).toBe(false);
  });

  it('never accepts a stopped account', () => {
    expect(judgeIdle({ ...healthy, mode: 'stopped' }, now, 0, rules).ok).toBe(false);
  });
});

describe('extendExcuse', () => {
  it('runs the grace from the end of a live cooldown and ignores an expired one', () => {
    const until = now + 60_000;
    const h = { ...healthy, cooldownUntil: new Date(until).toISOString() };
    expect(extendExcuse(0, h, now, 5_000)).toBe(until + 5_000);
    expect(extendExcuse(until + 99_000, h, now, 5_000)).toBe(until + 99_000);
    expect(extendExcuse(7, { ...healthy, cooldownUntil: iso(1) }, now, 5_000)).toBe(7);
  });
});

describe('diffFolder', () => {
  it('names missing, extra and flag-mismatched UIDs separately', () => {
    const d = diffFolder(
      { uids: [1, 2, 3, 5], seen: [1, 2], flagged: [3] },
      { uids: [1, 2, 3, 4], seen: [1], flagged: [3] },
    );
    expect(d).toEqual({ missing: [5], extra: [4], flagMismatch: [2] });
    expect(isConverged(d)).toBe(false);
  });

  it('is converged only when everything matches', () => {
    const s = { uids: [1, 2], seen: [2], flagged: [] };
    expect(isConverged(diffFolder(s, { uids: [2, 1], seen: [2], flagged: [] }))).toBe(true);
  });
});

describe('trend', () => {
  const series = (values: number[]) => values.map((value, i) => ({ t: i * 60_000, value }));
  const opts = { warmupMs: 120_000, maxGrowth: 10, maxRatio: 0.2 };

  it('is flat for noise around a level', () => {
    const r = trend(series([500, 200, 100, 104, 98, 101, 103, 99, 102]), opts);
    expect(r).toMatchObject({ baseline: 100, ok: true });
  });

  it('catches steady growth past both thresholds', () => {
    const r = trend(series([0, 0, 100, 110, 120, 130, 140, 150, 160]), opts);
    expect(r?.ok).toBe(false);
    expect(r?.growth).toBe(40);
    expect(r?.slopePerMin).toBeCloseTo(10);
  });

  it('needs enough samples after the warm-up', () => {
    expect(trend(series([1, 2, 3, 4, 5]), opts)).toBeNull();
    expect(trend([], opts)).toBeNull();
  });
});

describe('flags and rng', () => {
  it('parses --name=value and bare flags', () => {
    expect(Object.fromEntries(parseFlags(['--minutes=20', '--verbose', 'x']))).toEqual({
      minutes: '20',
      verbose: 'true',
    });
  });

  it('replays the same sequence for the same seed', () => {
    const a = rng(42);
    const b = rng(42);
    const xs = [a(), a(), a()];
    expect([b(), b(), b()]).toEqual(xs);
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
  });
});
