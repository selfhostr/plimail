import { describe, expect, it } from 'vitest';
import { createTestDb } from '../testing/db.ts';
import {
  bearerToken,
  createDevice,
  DEFAULT_DEVICE_LIFETIMES,
  DEVICE_MAX_ACTIVE,
  DEVICE_TOKEN_PREFIX,
  deviceLifetimesFromEnv,
  deviceSessionId,
  isBearerHeader,
  newDeviceToken,
} from './deviceTokens.ts';

describe('device tokens', () => {
  it('are 256 random bits behind the plmd_ prefix', () => {
    const a = newDeviceToken();
    expect(a).toMatch(/^plmd_[A-Za-z0-9_-]{43}$/);
    expect(a.startsWith(DEVICE_TOKEN_PREFIX)).toBe(true);
    expect(newDeviceToken()).not.toBe(a);
  });

  it('read the Authorization header: Bearer only, case-insensitive scheme', () => {
    expect(bearerToken('Bearer plmd_x')).toBe('plmd_x');
    expect(bearerToken('bearer   plmd_x ')).toBe('plmd_x');
    expect(bearerToken('Basic dXNlcjpwYXNz')).toBeNull();
    expect(bearerToken('Bearer')).toBeNull();
    expect(bearerToken('Bearer a b')).toBeNull();
    expect(bearerToken(undefined)).toBeNull();
    expect(isBearerHeader('Bearer plmd_')).toBe(true);
    expect(isBearerHeader('bearer plmd_x y')).toBe(true);
    // Another bearer value (the monitoring token of /api/health) is not a device token attempt.
    expect(isBearerHeader('Bearer some-health-token')).toBe(false);
    expect(isBearerHeader('Bearer')).toBe(false);
    expect(isBearerHeader('Basic x')).toBe(false);
  });

  it('read their lifetimes from the environment: whole days, admin values capped by the user ones', () => {
    const day = 24 * 60 * 60 * 1000;
    expect(deviceLifetimesFromEnv({})).toEqual(DEFAULT_DEVICE_LIFETIMES);
    expect(DEFAULT_DEVICE_LIFETIMES).toEqual({
      tokenTtlMs: 90 * day,
      adminTokenTtlMs: 30 * day,
      maxAgeMs: 365 * day,
      adminMaxAgeMs: 90 * day,
    });
    expect(
      deviceLifetimesFromEnv({
        DEVICE_TOKEN_TTL_DAYS: ' 14 ',
        DEVICE_TOKEN_TTL_ADMIN_DAYS: '',
        DEVICE_MAX_AGE_DAYS: '60',
        DEVICE_MAX_AGE_ADMIN_DAYS: '120',
      }),
    ).toEqual({
      tokenTtlMs: 14 * day,
      adminTokenTtlMs: 14 * day,
      maxAgeMs: 60 * day,
      adminMaxAgeMs: 60 * day,
    });
    for (const bad of ['0', '-1', '1.5', '3651', 'ninety', '1e3']) {
      expect(() => deviceLifetimesFromEnv({ DEVICE_TOKEN_TTL_DAYS: bad })).toThrow(
        'DEVICE_TOKEN_TTL_DAYS must be a whole number of days from 1 to 3650',
      );
    }
    // The message names the variable, never the value.
    expect(() => deviceLifetimesFromEnv({ DEVICE_MAX_AGE_ADMIN_DAYS: 'secret-ish' })).toThrow(
      /^DEVICE_MAX_AGE_ADMIN_DAYS must/,
    );
  });

  it('give sockets and requests a session id that no cookie session can have', () => {
    expect(deviceSessionId('1')).toBe('device:1');
  });
});

describe('createDevice', () => {
  it('never goes past the cap, even for sign-ins that run in parallel', async () => {
    const t = await createTestDb();
    try {
      const userId = (
        await t.pool.query("INSERT INTO users (username, password_hash) VALUES ('cap', 'x') RETURNING id")
      ).rows[0].id as string;
      const now = Date.now();
      const make = () =>
        createDevice(t.db, {
          userId,
          name: 'Pixel',
          platform: 'android',
          epoch: 0,
          ip: null,
          now,
          isAdmin: false,
        });
      const made = await Promise.all(Array.from({ length: DEVICE_MAX_ACTIVE + 5 }, make));
      expect(made.filter((m) => m !== null)).toHaveLength(DEVICE_MAX_ACTIVE);
      const rows = await t.pool.query('SELECT count(*)::int AS n FROM device_tokens WHERE user_id = $1', [
        userId,
      ]);
      expect(rows.rows[0].n).toBe(DEVICE_MAX_ACTIVE);
    } finally {
      await t.close();
    }
  });
});
