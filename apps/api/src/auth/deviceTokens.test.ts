import { describe, expect, it } from 'vitest';
import {
  bearerToken,
  DEVICE_TOKEN_PREFIX,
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
    expect(isBearerHeader('Bearer')).toBe(true);
    expect(isBearerHeader('Bearer a b')).toBe(true);
    expect(isBearerHeader('Basic x')).toBe(false);
    expect(isBearerHeader('Bearerish x')).toBe(false);
  });

  it('give sockets and requests a session id that no cookie session can have', () => {
    expect(deviceSessionId('1')).toBe('device:1');
  });
});
