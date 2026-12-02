import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { expireOnce } from './expiry.ts';
import { RegistrationStore } from './store.ts';

const DAY = 86_400_000;
const T0 = 1_800_000_000_000;
const device = (n: number) => ({
  platform: 'fcm' as const,
  deviceToken: `fcm-device-token-${n}-0123456789`,
  serverKey: 'key',
  sandbox: false,
});

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('RegistrationStore', () => {
  it('refuses a new device past the cap but still answers one already registered', () => {
    const store = new RegistrationStore(':memory:');
    const first = store.register(device(1), T0, 2);
    expect(store.register(device(2), T0, 2)).not.toBeNull();
    expect(store.register(device(3), T0, 2)).toBeNull();
    expect(store.register(device(1), T0, 2)?.token).toBe(first?.token);
    expect(store.count()).toBe(2);
    store.close();
  });

  it('expires what was neither registered again nor delivered to', () => {
    const store = new RegistrationStore(':memory:');
    const idle = store.register(device(1), T0) as { token: string };
    const pushed = store.register(device(2), T0) as { token: string };
    const reRegistered = store.register(device(3), T0) as { token: string };
    store.touch(pushed.token, T0 + 100 * DAY);
    store.register(device(3), T0 + 100 * DAY);
    const log: string[] = [];
    const removed = expireOnce(store, {
      inactiveDays: 90,
      now: () => T0 + 120 * DAY,
      log: (_l, msg) => void log.push(msg),
    });
    expect(removed).toBe(1);
    expect(log).toEqual(['inactive registrations expired']);
    expect(store.get(idle.token)).toBeNull();
    expect(store.get(pushed.token)).not.toBeNull();
    expect(store.get(reRegistered.token)).not.toBeNull();
    store.close();
  });

  it('writes a delivery at most once an hour', () => {
    const store = new RegistrationStore(':memory:');
    const reg = store.register(device(1), T0) as { token: string };
    store.touch(reg.token, T0 + 30 * 60_000);
    // Still at T0: the touch inside the hour wrote nothing, so a cutoff just after T0 expires it.
    expect(store.expireInactive(T0 + 1)).toBe(1);
    store.close();
  });

  it('adds last_seen_at to a file from before it, counting devices as seen when they registered', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-'));
    dirs.push(dir);
    const path = join(dir, 'relay.sqlite');
    const old = new DatabaseSync(path);
    old.exec(`
      CREATE TABLE registrations (
        token TEXT PRIMARY KEY, platform TEXT NOT NULL, device_token TEXT NOT NULL, server_key TEXT NOT NULL,
        sandbox INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, UNIQUE (platform, device_token, server_key)
      );
      INSERT INTO registrations VALUES ('t1', 'fcm', 'd1', 'k', 0, ${T0});
    `);
    old.close();
    const store = new RegistrationStore(path);
    expect(store.get('t1')?.deviceToken).toBe('d1');
    expect(store.expireInactive(T0)).toBe(0);
    expect(store.expireInactive(T0 + 1)).toBe(1);
    store.close();
    // Opening it again does not fail on the column it now has.
    new RegistrationStore(path).close();
  });
});
