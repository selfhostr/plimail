import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startExpiry } from './expiry.ts';
import { RegistrationStore } from './store.ts';

const DAY = 86_400_000;

beforeEach(() => vi.useFakeTimers({ now: 1_800_000_000_000 }));
afterEach(() => vi.useRealTimers());

describe('startExpiry', () => {
  it('sweeps at start, then every interval, until stopped', () => {
    const store = new RegistrationStore(':memory:');
    const reg = (n: number) =>
      store.register(
        { platform: 'fcm', deviceToken: `device-token-${n}-0123456789`, serverKey: 'k', sandbox: false },
        Date.now(),
      );
    reg(1);
    vi.setSystemTime(Date.now() + 31 * DAY);
    const stop = startExpiry(store, { inactiveDays: 30, intervalMs: DAY });
    expect(store.count()).toBe(0);

    reg(2);
    vi.advanceTimersByTime(31 * DAY);
    expect(store.count()).toBe(0);

    stop();
    reg(3);
    vi.advanceTimersByTime(31 * DAY);
    expect(store.count()).toBe(1);
    store.close();
  });

  it('logs a failed sweep instead of throwing out of the timer', () => {
    const store = new RegistrationStore(':memory:');
    store.close();
    const logs: string[] = [];
    const stop = startExpiry(store, {
      inactiveDays: 30,
      log: (level, msg) => void logs.push(`${level} ${msg}`),
    });
    stop();
    expect(logs).toEqual(['error registration expiry failed']);
  });
});
