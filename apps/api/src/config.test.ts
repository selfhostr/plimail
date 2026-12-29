import { describe, expect, it } from 'vitest';
import {
  ApiConfigError,
  apiConfigFromEnv,
  BACKUP_MAX_BYTES_DEFAULT,
  backupMaxBytes,
  type EnvFlagRule,
  envFlag,
  liveKitFromEnv,
  parseOriginUrl,
  parseTrustProxyHops,
} from './config.ts';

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

  it('keeps the origins of PUSH_RELAY_PREVIOUS_URLS, without the present one', () => {
    const former = (PUSH_RELAY_PREVIOUS_URLS?: string) =>
      apiConfigFromEnv({ PUSH_RELAY_URL: 'https://new.example.org', PUSH_RELAY_PREVIOUS_URLS }, 's')
        .pushRelayPreviousOrigins;
    expect(former()).toEqual([]);
    expect(former('https://old.example.org/, https://new.example.org,')).toEqual(['https://old.example.org']);
  });
});

describe('parseOriginUrl (APP_URL, FRONTEND_URL)', () => {
  it.each([
    ['https://mail.example.com', 'https://mail.example.com'],
    ['https://mail.example.com/', 'https://mail.example.com'],
    [' https://Mail.Example.com:8443 ', 'https://mail.example.com:8443'],
    ['https://mail.example.com:443', 'https://mail.example.com'],
    ['http://mail.example.com', 'http://mail.example.com'],
  ])('keeps the origin of %s', (raw, origin) => {
    expect(parseOriginUrl('APP_URL', raw)).toBe(origin);
  });

  it('reads unset and blank as null', () => {
    expect(parseOriginUrl('APP_URL', undefined)).toBeNull();
    expect(parseOriginUrl('APP_URL', '  ')).toBeNull();
  });

  it.each([
    ['secret-host.test', /absolute http\(s\) URL/],
    ['secret-host.test:443', /absolute http\(s\) URL/],
    ['ftp://secret-host.test', /absolute http\(s\) URL/],
    ['wss://secret-host.test', /absolute http\(s\) URL/],
    ['https://user:pw@secret-host.test', /user name or password/],
    ['https://secret-host.test/plimail', /origin only/],
    ['https://secret-host.test/plimail/', /origin only/],
    ['https://secret-host.test?x=1', /origin only/],
    ['https://secret-host.test/#top', /origin only/],
  ])('refuses %s without echoing it', (raw, message) => {
    let thrown: unknown;
    try {
      parseOriginUrl('APP_URL', raw);
    } catch (err) {
      thrown = err;
    }
    expect((thrown as Error).message).toMatch(/^APP_URL /);
    expect((thrown as Error).message).toMatch(message);
    expect((thrown as Error).message).not.toContain('secret-host');
  });

  it('requires https in production except on loopback hosts', () => {
    expect(() => parseOriginUrl('APP_URL', 'http://mail.example.com', true)).toThrow(/must be https/);
    expect(parseOriginUrl('APP_URL', 'http://localhost:3000', true)).toBe('http://localhost:3000');
    expect(parseOriginUrl('APP_URL', 'http://127.0.0.1:3000', true)).toBe('http://127.0.0.1:3000');
    expect(parseOriginUrl('APP_URL', 'http://[::1]:3000', true)).toBe('http://[::1]:3000');
    expect(parseOriginUrl('APP_URL', 'https://mail.example.com', true)).toBe('https://mail.example.com');
  });

  it('gives apiConfigFromEnv the origins, so CORS and the WebSocket compare them exactly', () => {
    const c = apiConfigFromEnv(
      { APP_URL: 'https://mail.example.com/', FRONTEND_URL: 'http://localhost:5173/' },
      's',
    );
    expect(c.appUrl).toBe('https://mail.example.com');
    expect(c.frontendUrl).toBe('http://localhost:5173');
    expect(c.corsOrigin).toBe('http://localhost:5173');
    expect(apiConfigFromEnv({ APP_URL: 'https://mail.example.com/' }, 's').corsOrigin).toBe(
      'https://mail.example.com',
    );
  });

  it('lists every problem of apiConfigFromEnv at once', () => {
    let thrown: unknown;
    try {
      apiConfigFromEnv(
        {
          APP_URL: 'mail.example.com',
          FRONTEND_URL: 'localhost:5173',
          TRUST_PROXY_HOPS: 'x',
          BACKUP_MAX_BYTES: '1',
        },
        's',
      );
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(ApiConfigError);
    expect((thrown as ApiConfigError).issues.map((l) => l.split(' ')[0])).toEqual([
      'APP_URL',
      'FRONTEND_URL',
      'TRUST_PROXY_HOPS',
      'BACKUP_MAX_BYTES',
    ]);
  });
});

describe('backupMaxBytes', () => {
  it('reads unset and blank as the default', () => {
    expect(backupMaxBytes(undefined)).toBe(BACKUP_MAX_BYTES_DEFAULT);
    expect(backupMaxBytes(' ')).toBe(BACKUP_MAX_BYTES_DEFAULT);
    expect(backupMaxBytes(' 1048576 ')).toBe(1048576);
    expect(backupMaxBytes('2147483648')).toBe(2147483648);
  });

  it.each(['50MB', '-1', '1.5e7', '1048575', '2147483649'])('refuses %s', (raw) => {
    expect(() => backupMaxBytes(raw)).toThrow(/^BACKUP_MAX_BYTES must be a whole number of bytes/);
  });
});

describe('LIVEKIT_*', () => {
  const all = {
    LIVEKIT_URL: 'http://livekit:7880',
    LIVEKIT_PUBLIC_URL: 'wss://rtc.example.com',
    LIVEKIT_API_KEY: 'APIkey',
    LIVEKIT_API_SECRET: 'x'.repeat(32),
  };

  it('is off without any of them, and on with all four as origins', () => {
    expect(liveKitFromEnv({})).toBeNull();
    expect(liveKitFromEnv({ LIVEKIT_URL: '  ' })).toBeNull();
    expect(apiConfigFromEnv({}, 's').livekit).toBeNull();
    expect(liveKitFromEnv({ ...all, LIVEKIT_URL: 'ws://livekit:7880' })).toEqual({
      url: 'http://livekit:7880',
      publicUrl: 'wss://rtc.example.com',
      apiKey: 'APIkey',
      apiSecret: 'x'.repeat(32),
    });
    expect(apiConfigFromEnv(all, 's').livekit?.publicUrl).toBe('wss://rtc.example.com');
    expect(liveKitFromEnv({ ...all, LIVEKIT_PUBLIC_URL: 'https://rtc.example.com' })?.publicUrl).toBe(
      'wss://rtc.example.com',
    );
  });

  it('refuses a part of them, naming what is missing and never a value', () => {
    for (const name of Object.keys(all)) {
      const part = { ...all, [name]: '' };
      expect(() => liveKitFromEnv(part)).toThrow(new RegExp(`${name} is missing`));
      expect(() => apiConfigFromEnv(part, 's')).toThrow(ApiConfigError);
    }
    expect(() => liveKitFromEnv({ LIVEKIT_API_KEY: 'k' })).toThrow(
      /LIVEKIT_URL, LIVEKIT_PUBLIC_URL, LIVEKIT_API_SECRET are missing/,
    );
  });

  it('refuses a short secret, a path, a wrong scheme and warns of a plain ws address on a public host', () => {
    expect(() => liveKitFromEnv({ ...all, LIVEKIT_API_SECRET: 'short' })).toThrow(/32 characters or more/);
    expect(() => liveKitFromEnv({ ...all, LIVEKIT_URL: 'http://livekit:7880/x' })).toThrow(/origin only/);
    expect(() => liveKitFromEnv({ ...all, LIVEKIT_PUBLIC_URL: 'ftp://rtc.example.com' })).toThrow(
      /LIVEKIT_PUBLIC_URL/,
    );
    expect(() => liveKitFromEnv({ ...all, LIVEKIT_PUBLIC_URL: 'wss://u:p@rtc.example.com' })).toThrow(
      /user name/,
    );
    expect(() => liveKitFromEnv({ ...all, LIVEKIT_API_KEY: 'a b' })).toThrow(/spaces/);
    const plain = { ...all, LIVEKIT_PUBLIC_URL: 'ws://rtc.example.com' };
    expect(liveKitFromEnv(plain)?.publicUrl).toBe('ws://rtc.example.com');
    expect(liveKitFromEnv({ ...all, LIVEKIT_PUBLIC_URL: 'ws://localhost:7880' }, true)?.publicUrl).toBe(
      'ws://localhost:7880',
    );
    try {
      liveKitFromEnv({ ...all, LIVEKIT_API_SECRET: 'tooshort' });
    } catch (err) {
      expect(String(err)).not.toContain('tooshort');
    }
  });
});
