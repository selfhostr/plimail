import { describe, expect, it } from 'vitest';
import { apiConfigFromEnv, parseTrustProxyHops } from './config.ts';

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
