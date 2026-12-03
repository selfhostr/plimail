import { describe, expect, it } from 'vitest';
import { apiConfigFromEnv, type EnvFlagRule, envFlag, parseTrustProxyHops } from './config.ts';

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
  it('is on for exactly 1 or true by default, as the mail engine reads ALLOW_PRIVATE_IMAP_HOSTS', () => {
    expect(envFlag('1')).toBe(true);
    expect(envFlag('true')).toBe(true);
    for (const off of [undefined, '', '0', 'false', 'yes', 'TRUE', ' true']) expect(envFlag(off)).toBe(false);
  });

  // Each row is the legacy outcome of the reader that now goes through envFlag, value by value.
  const values = [
    undefined,
    '',
    ' ',
    '0',
    'false',
    'FALSE',
    ' False ',
    '1',
    'true',
    'TRUE',
    ' true',
    'yes',
    'on',
    'ON',
    'off',
    'no',
    '2',
    'x',
  ];
  const table: Record<EnvFlagRule, boolean[]> = {
    //            undef  ''     ' '    0      false  FALSE  ' False '  1     true  TRUE  ' true' yes   on    ON    off   no    2     x
    strict: [
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ],
    failClosed: [
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
    ],
    words: [
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      true,
      true,
      true,
      false,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
    ],
    defaultOn: [
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
    ],
  };
  for (const rule of Object.keys(table) as EnvFlagRule[]) {
    it(`reads ${rule} like the legacy readers`, () => {
      expect(values.map((v) => envFlag(v, rule))).toEqual(table[rule]);
    });
  }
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

describe('push relay origin', () => {
  it('keeps the https origin of PUSH_RELAY_URL, null otherwise', () => {
    expect(apiConfigFromEnv({ PUSH_RELAY_URL: ' https://push.example.org/x ' }, 's').pushRelayOrigin).toBe(
      'https://push.example.org',
    );
    expect(apiConfigFromEnv({ PUSH_RELAY_URL: 'http://push.example.org' }, 's').pushRelayOrigin).toBeNull();
    expect(apiConfigFromEnv({ PUSH_RELAY_URL: 'nope' }, 's').pushRelayOrigin).toBeNull();
    expect(apiConfigFromEnv({}, 's').pushRelayOrigin).toBeNull();
  });
});
