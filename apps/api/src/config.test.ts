import { describe, expect, it } from 'vitest';
import { apiConfigFromEnv, envFlag, parseTrustProxyHops } from './config.ts';

describe('TRUST_PROXY_HOPS', () => {
  it('defaults to one proxy, also when set but empty', () => {
    expect(parseTrustProxyHops(undefined)).toBe(1);
    expect(parseTrustProxyHops('')).toBe(1);
    expect(parseTrustProxyHops(' 2 ')).toBe(2);
  });

  it('turns trust off at 0', () => {
    const config = apiConfigFromEnv({ TRUST_PROXY_HOPS: '0' }, 's');
    expect(config).toMatchObject({ trustProxy: false, trustProxyHops: 0 });
  });

  it('refuses anything but a whole number', () => {
    for (const bad of ['true', '-1', '1.5', 'loopback']) {
      expect(() => parseTrustProxyHops(bad)).toThrow(/whole number/);
    }
  });
});

describe('envFlag', () => {
  it('is on for exactly 1 or true, as the mail engine reads ALLOW_PRIVATE_IMAP_HOSTS', () => {
    expect(envFlag('1')).toBe(true);
    expect(envFlag('true')).toBe(true);
    for (const off of [undefined, '', '0', 'false', 'yes', 'TRUE', ' true']) expect(envFlag(off)).toBe(false);
  });
});

describe('VAPID keys', () => {
  it('needs both keys and ignores surrounding blanks', () => {
    expect(
      apiConfigFromEnv({ VAPID_PUBLIC_KEY: ' pub ', VAPID_PRIVATE_KEY: 'priv' }, 's').vapidPublicKey,
    ).toBe('pub');
    expect(apiConfigFromEnv({ VAPID_PUBLIC_KEY: 'pub' }, 's').vapidPublicKey).toBeNull();
    expect(
      apiConfigFromEnv({ VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: '  ' }, 's').vapidPublicKey,
    ).toBeNull();
  });
});
