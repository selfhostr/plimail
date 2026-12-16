import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_REGISTRATION_TTL_MS,
  MAX_REGISTRATIONS_PER_DEVICE,
  type Registration,
  RegistrationStore,
} from './store.ts';

const DAY = 86_400_000;
const T0 = 1_800_000_000_000;
let store: RegistrationStore;

const input = (deviceToken: string, serverKey: string) => ({
  platform: 'fcm' as const,
  deviceToken,
  serverKey,
  sandbox: false,
});
const reg = (deviceToken: string, serverKey: string, at: number, max?: number) =>
  store.register(input(deviceToken, serverKey), at, max) as Registration;

beforeEach(() => {
  store = new RegistrationStore(':memory:');
});
afterEach(() => store.close());

describe('registration growth', () => {
  it('deletes registrations unused for the TTL, counting pushes and registering again as use', () => {
    const idle = reg('device-idle-0123456789', 'k1', T0);
    const pushed = reg('device-push-0123456789', 'k1', T0);
    const again = reg('device-again-012345678', 'k1', T0);
    store.touch(pushed.token, T0 + 200 * DAY);
    expect(reg('device-again-012345678', 'k1', T0 + 200 * DAY).token).toBe(again.token);
    expect(store.deleteExpired(T0 + DEFAULT_REGISTRATION_TTL_MS - DAY, DEFAULT_REGISTRATION_TTL_MS)).toBe(0);
    expect(store.deleteExpired(T0 + DEFAULT_REGISTRATION_TTL_MS + DAY, DEFAULT_REGISTRATION_TTL_MS)).toBe(1);
    expect(store.get(idle.token)).toBeNull();
    expect(store.get(pushed.token)).not.toBeNull();
    expect(store.get(again.token)).not.toBeNull();
  });

  it('writes the last use at most once a day', () => {
    const r = reg('device-touch-012345678', 'k1', T0);
    store.touch(r.token, T0 + DAY / 2); // ignored: less than a day after the last write
    expect(store.deleteExpired(T0 + 10 * DAY + 1, 10 * DAY)).toBe(1);
  });

  it(`keeps at most ${MAX_REGISTRATIONS_PER_DEVICE} per device, dropping the least recently used`, () => {
    const device = 'device-many-0123456789';
    const tokens = Array.from(
      { length: MAX_REGISTRATIONS_PER_DEVICE },
      (_, i) => reg(device, `key-${i}`, T0 + i * DAY).token,
    );
    // The oldest one was used lately: the second oldest goes first.
    store.touch(tokens[0] as string, T0 + 100 * DAY);
    const other = reg('device-other-012345678', 'key-0', T0);
    const extra = reg(device, 'key-new', T0 + 101 * DAY);
    expect(store.get(extra.token)).not.toBeNull();
    expect(store.get(tokens[0] as string)).not.toBeNull();
    expect(store.get(tokens[1] as string)).toBeNull();
    expect(store.get(other.token)).not.toBeNull();
    expect(store.count()).toBe(MAX_REGISTRATIONS_PER_DEVICE + 1);
  });

  it('refuses a new registration past the total cap, but still answers an existing one', () => {
    const a = reg('device-a-0123456789ab', 'k', T0, 2);
    expect(reg('device-b-0123456789ab', 'k', T0, 2)).not.toBeNull();
    expect(store.register(input('device-c-0123456789ab', 'k'), T0, 2)).toBeNull();
    expect(reg('device-a-0123456789ab', 'k', T0, 2).token).toBe(a.token);
    store.delete(a.token);
    expect(store.register(input('device-c-0123456789ab', 'k'), T0, 2)).not.toBeNull();
  });
});
