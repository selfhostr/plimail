import { describe, expect, it } from 'vitest';
import { RateLimiter } from './rateLimit.ts';

describe('RateLimiter', () => {
  it('counts per key within a window and starts over after it', () => {
    let now = 0;
    const l = new RateLimiter(2, 1000, () => now);
    expect([l.take('a'), l.take('a'), l.take('a'), l.take('b')]).toEqual([true, true, false, true]);
    now = 1000;
    expect(l.take('a')).toBe(true);
  });

  it('gives back the memory of expired keys as new keys arrive', () => {
    let now = 0;
    const l = new RateLimiter(1, 1000, () => now);
    for (let i = 0; i < 1000; i++) l.take(`old-${i}`);
    now = 5000;
    for (let i = 0; i < 1000; i++) l.take(`new-${i}`);
    expect(l.size).toBe(1000);
  });

  it('does not lose a live window when it reclaims: a restarted key moves behind the expired ones', () => {
    let now = 0;
    const l = new RateLimiter(1, 1000, () => now);
    l.take('a');
    now = 500;
    l.take('b');
    now = 1200;
    // 'a' restarts and must not be dropped as if it were still the old expired window
    expect(l.take('a')).toBe(true);
    expect(l.take('a')).toBe(false);
    expect(l.take('b')).toBe(false);
  });

  // Before: past 100 000 keys, every new key walked the whole table, so a flood of distinct keys within one
  // window cost a full scan per request.
  it('takes a flood of distinct keys in one window without walking the table each time', () => {
    const l = new RateLimiter(1, 60_000, () => 0);
    const started = performance.now();
    for (let i = 0; i < 130_000; i++) l.take(`k${i}`);
    expect(l.size).toBe(130_000);
    // About 0.1 s now; the full scans took over a minute.
    expect(performance.now() - started).toBeLessThan(5000);
  }, 30_000);
});
