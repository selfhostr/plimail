import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CHUNK,
  DEFAULT_REGISTRATION_TTL_MS,
  MAX_REGISTRATIONS_PER_DEVICE,
  type Registration,
  RegistrationStore,
  UNKNOWN_KEY_TTL_MS,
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
    store.sawInstanceKey('k1', T0);
    store.touch(pushed.token, T0 + 200 * DAY);
    expect(reg('device-again-012345678', 'k1', T0 + 200 * DAY).token).toBe(again.token);
    expect(store.expire(T0 + DEFAULT_REGISTRATION_TTL_MS - DAY, DEFAULT_REGISTRATION_TTL_MS)).toBe(0);
    expect(store.expire(T0 + DEFAULT_REGISTRATION_TTL_MS + DAY, DEFAULT_REGISTRATION_TTL_MS)).toBe(1);
    expect(store.get(idle.token)).toBeNull();
    expect(store.get(pushed.token)).not.toBeNull();
    expect(store.get(again.token)).not.toBeNull();
  });

  it('writes the last use at most once a day', () => {
    const r = reg('device-touch-012345678', 'k1', T0);
    store.touch(r.token, T0 + DAY / 2); // ignored: less than a day after the last write
    expect(store.expire(T0 + 10 * DAY + 1, 10 * DAY)).toBe(1);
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

describe('a relay filled with made-up registrations', () => {
  const tokenOf = (device: string, key: string, at: number) => reg(device, key, at).token;

  it('drops them early when no allowed instance uses their server key, and never a phone a push reached', () => {
    const fake = tokenOf('device-fake-0123456789', 'made-up', T0);
    const reached = tokenOf('device-real-0123456789', 'made-up-too', T0);
    const quiet = tokenOf('device-quiet-012345678', 'instance', T0);
    store.delivered(reached, T0);
    store.sawInstanceKey('instance', T0);
    const at = T0 + UNKNOWN_KEY_TTL_MS;
    expect(store.expire(at - DAY, DEFAULT_REGISTRATION_TTL_MS)).toBe(0);
    expect(store.expire(at + DAY, DEFAULT_REGISTRATION_TTL_MS)).toBe(1);
    expect(store.get(fake)).toBeNull();
    expect(store.get(reached)).not.toBeNull();
    expect(store.get(quiet)).not.toBeNull();
    expect(store.count()).toBe(2);
  });

  it('makes room from the oldest of them first, sparing the phones of the instances in use', () => {
    const quiet = tokenOf('device-quiet-012345678', 'instance', T0);
    store.sawInstanceKey('instance', T0);
    const fakes = Array.from({ length: 300 }, (_, i) =>
      tokenOf(`device-fake-${i}-0123456`, `made-up-${i}`, T0 + i),
    );
    expect(store.makeRoom(200)).toBe(2);
    expect(store.get(fakes[0] as string)).toBeNull();
    expect(store.get(fakes[1] as string)).toBeNull();
    expect(store.get(fakes[2] as string)).not.toBeNull();
    expect(store.get(quiet)).not.toBeNull();
    expect(store.count()).toBe(299);
  });

  it('when they carry the key of a real instance, takes only from the key that floods', () => {
    const quiet = tokenOf('device-quiet-012345678', 'instance', T0);
    const reached = tokenOf('device-real-0123456789', 'flooded', T0);
    store.delivered(reached, T0);
    for (const key of ['instance', 'flooded']) store.sawInstanceKey(key, T0);
    for (let i = 0; i < 200; i++) tokenOf(`device-fake-${i}-0123456`, 'flooded', T0 + 1 + i);
    while (store.makeRoom(200) > 0);
    expect(store.get(quiet)).not.toBeNull();
    expect(store.get(reached)).not.toBeNull();
    // Down to what is no flood any more: one instance's phones that got no push yet stay.
    expect(store.count()).toBe(4);
  });

  it('expires many a few at a time', () => {
    for (let i = 0; i < CHUNK + 5; i++) tokenOf(`device-fake-${i}-0123456`, `made-up-${i}`, T0);
    const at = T0 + UNKNOWN_KEY_TTL_MS + DAY;
    expect([1, 2, 3].map(() => store.expire(at, DEFAULT_REGISTRATION_TTL_MS))).toEqual([CHUNK, 5, 0]);
    expect(store.count()).toBe(0);
  });

  it('has no room to make among phones that got a push', () => {
    store.delivered(tokenOf('device-real-0123456789', 'k', T0), T0);
    expect(store.makeRoom(1)).toBe(0);
  });
});

describe('the file of another version', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'relay-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  // The tables of the version before, and its statements that write (store.ts, 2026-12-20).
  const OLD_TABLES = `
    CREATE TABLE IF NOT EXISTS registrations (
      token        TEXT PRIMARY KEY,
      platform     TEXT NOT NULL CHECK (platform IN ('apns', 'fcm')),
      device_token TEXT NOT NULL,
      server_key   TEXT NOT NULL,
      sandbox      INTEGER NOT NULL DEFAULT 0,
      created_at   INTEGER NOT NULL,
      UNIQUE (platform, device_token, server_key)
    );
    CREATE TABLE IF NOT EXISTS registration_activity (token TEXT PRIMARY KEY, used_at INTEGER NOT NULL);`;
  const oldInsert = (db: DatabaseSync, token: string) =>
    db
      .prepare(
        'INSERT INTO registrations (token, platform, device_token, server_key, sandbox, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(token, 'fcm', `device-${token}`, 'k', 0, T0);

  it('keeps the phones registered before for as long as before, and goes back and forth', () => {
    const path = join(dir, 'relay.sqlite');
    const old = new DatabaseSync(path);
    old.exec(OLD_TABLES);
    oldInsert(old, 'before');
    old.close();

    const now = new RegistrationStore(path);
    expect(now.count()).toBe(1);
    while (now.catchUp(T0));
    const added = now.register(input('device-added-012345678', 'k2'), T0) as Registration;
    expect(now.makeRoom(1)).toBe(1); // the new one, never the old one
    expect(now.get(added.token)).toBeNull();
    const kept = now.register(input('device-added-012345678', 'k2'), T0) as Registration;
    now.close();

    const back = new DatabaseSync(path);
    back.exec(OLD_TABLES);
    expect(back.prepare('SELECT count(*) AS n FROM registrations').get()).toEqual({ n: 2 });
    oldInsert(back, 'during');
    back.prepare('DELETE FROM registrations WHERE token = ?').run(kept.token);
    back.close();

    const again = new RegistrationStore(path);
    expect(again.count()).toBe(2);
    while (again.catchUp(T0));
    expect(again.expire(T0 + UNKNOWN_KEY_TTL_MS + DAY, DEFAULT_REGISTRATION_TTL_MS)).toBe(0);
    expect(again.get('before')).not.toBeNull();
    expect(again.get('during')).not.toBeNull();
    again.close();
  });

  it('dates every registration again after a long absence: another version may have served them', () => {
    const path = join(dir, 'relay.sqlite');
    const at = T0 + 100 * DAY;
    const sweep = (s: RegistrationStore) => {
      while (s.catchUp(at));
      return s.expire(at, DEFAULT_REGISTRATION_TTL_MS);
    };
    for (const [closedAt, expired] of [
      [at - DAY / 2, 1],
      [T0, 0],
    ] as const) {
      rmSync(path, { force: true });
      const before = new RegistrationStore(path, T0);
      before.register(input('device-phone-012345678', 'k'), T0);
      before.close(closedAt);
      const after = new RegistrationStore(path, at);
      expect(sweep(after)).toBe(expired);
      after.close(at);
    }
  });
});
