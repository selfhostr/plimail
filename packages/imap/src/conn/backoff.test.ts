import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authDelayMs, Cooldowns, refusalDelayMs } from './backoff.ts';
import { defaultTimings as t } from './constants.ts';

const MIN = 60_000;

describe('ladders', () => {
  it('refusal: 30 s doubling, capped at 15 min', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 20].map((n) => refusalDelayMs(n, t))).toEqual([
      30_000,
      60_000,
      120_000,
      240_000,
      480_000,
      15 * MIN,
      15 * MIN,
      15 * MIN,
    ]);
  });

  it('auth: 5 min doubling, capped at 6 h; a non-finite count counts as one', () => {
    expect([1, 2, 3, 6, 7, 8, 11, 50].map((n) => authDelayMs(n, t))).toEqual([
      5 * MIN,
      10 * MIN,
      20 * MIN,
      160 * MIN,
      320 * MIN,
      6 * 60 * MIN,
      6 * 60 * MIN,
      6 * 60 * MIN,
    ]);
    expect(authDelayMs(Number.NaN, t)).toBe(5 * MIN);
    expect(authDelayMs(Number.POSITIVE_INFINITY, t)).toBe(5 * MIN);
  });
});

describe('Cooldowns', () => {
  beforeEach(() => vi.useFakeTimers({ now: 0 }));
  afterEach(() => vi.useRealTimers());

  it('climbs the refusal ladder and expires', () => {
    const c = new Cooldowns();
    expect(c.refusal('a')).toBe(30_000);
    expect(c.refusal('a')).toBe(60_000);
    expect(c.liveUntil('a')).toBe(60_000);
    vi.advanceTimersByTime(60_000);
    expect(c.liveUntil('a')).toBe(0);
    // still remembered: the next refusal keeps climbing until a success clears it
    expect(c.refusal('a')).toBe(120_000);
    c.clearLive('a');
    expect(c.refusal('a')).toBe(30_000);
  });

  it('auth and refusal share the live slot; switching kind restarts the count', () => {
    const c = new Cooldowns();
    c.refusal('a');
    c.refusal('a');
    expect(c.auth('a')).toBe(5 * MIN);
    expect(c.auth('a')).toBe(10 * MIN);
    expect(c.refusal('a')).toBe(30_000);
  });

  it('a good live sync does not reset the secondary ladder', () => {
    const c = new Cooldowns();
    c.secondaryFailure('a');
    expect(c.secondaryFailure('a')).toBe(60_000);
    c.clearLive('a');
    expect(c.secondaryUntil('a')).toBe(60_000);
    expect(c.liveUntil('a')).toBe(0);
    expect(c.blockedUntil('a')).toBe(60_000);
    c.clear('a');
    expect(c.blockedUntil('a')).toBe(0);
  });

  it('keeps accounts apart', () => {
    const c = new Cooldowns();
    c.auth('a');
    expect(c.liveUntil('b')).toBe(0);
  });
});
