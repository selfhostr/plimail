import { describe, expect, it } from 'vitest';
import { anyPortFromEnv } from './deps.ts';
import { sameHost, validateHost, validateHostLiteral, validatePort } from './hosts.ts';

describe('validateHostLiteral', () => {
  it.each([
    ['localhost', 'Host cannot be a local address'],
    ['LOCALHOST.', 'Host cannot be a local address'],
    ['printer.local', 'Host cannot be a local address'],
    ['x.localhost.', 'Host cannot be a local address'],
    ['db.internal', 'Host cannot be a local address'],
    ['127.0.0.1', 'Host cannot be a private or reserved IP address'],
    ['10.1.2.3', 'Host cannot be a private or reserved IP address'],
    ['172.31.0.1', 'Host cannot be a private or reserved IP address'],
    ['192.168.0.1', 'Host cannot be a private or reserved IP address'],
    ['169.254.169.254', 'Host cannot be a private or reserved IP address'],
    ['100.64.0.1', 'Host cannot be a private or reserved IP address'],
    ['0x7f.1', 'Host cannot be a private or reserved IP address'],
    ['2130706433', 'Host cannot be a private or reserved IP address'],
    ['0177.0.0.1', 'Host cannot be a private or reserved IP address'],
    ['[::1]', 'Host cannot be a private or reserved IP address'],
    ['::ffff:7f00:1', 'Host cannot be a private or reserved IP address'],
    ['::ffff:127.0.0.1', 'Host cannot be a private or reserved IP address'],
    ['fe80::1', 'Host cannot be a private or reserved IP address'],
    ['fd00::1', 'Host cannot be a private or reserved IP address'],
    ['2002:7f00:1::', 'Host cannot be a private or reserved IP address'],
    ['2001:0:4136:e378::1', 'Host cannot be a private or reserved IP address'],
    ['64:ff9b::7f00:1', 'Host cannot be a private or reserved IP address'],
    ['１２７.０.０.１', 'Host cannot be a private or reserved IP address'],
  ])('refuses %s', (host, error) => {
    expect(validateHostLiteral(host)).toBe(error);
  });

  it('accepts public names and addresses, and everything when private hosts are allowed', () => {
    for (const h of ['imap.example.org', '93.184.216.34', '2606:2800:220:1::1', 'xn--bcher-kva.example']) {
      expect(validateHostLiteral(h)).toBeNull();
    }
    expect(validateHostLiteral('localhost', { allowPrivate: true })).toBeNull();
    expect(validateHostLiteral('10.0.0.1', { allowPrivate: true })).toBeNull();
  });
});

describe('validateHost', () => {
  it('refuses a name that resolves to a private address, ignores DNS errors', async () => {
    expect(await validateHost('a.example', async () => ['93.184.216.34', '10.0.0.9'])).toBe(
      'Host resolves to a private or reserved IP address',
    );
    expect(await validateHost('a.example', async () => ['2001:db8::1', '::1'])).toBe(
      'Host resolves to a private or reserved IP address',
    );
    expect(await validateHost('a.example', async () => ['93.184.216.34'])).toBeNull();
    expect(
      await validateHost('a.example', async () => {
        throw new Error('ENOTFOUND');
      }),
    ).toBeNull();
  });

  it('does not resolve when private hosts are allowed or the host is a public literal', async () => {
    const never = async (): Promise<string[]> => {
      throw new Error('resolved');
    };
    expect(await validateHost('a.example', async () => ['10.0.0.9'], { allowPrivate: true })).toBeNull();
    expect(await validateHost('93.184.216.34', never)).toBeNull();
  });
});

describe('validatePort', () => {
  it('checks the range, then the allowed list', () => {
    expect(validatePort(993, [143, 993], false)).toBeNull();
    expect(validatePort(1143, [143, 993], false)).toBe('Port 1143 is not allowed. Allowed: 143, 993');
    expect(validatePort(0, [143, 993], true)).toBe('Port 0 is not a valid port number');
    expect(validatePort(70000, [143, 993], true)).toBe('Port 70000 is not a valid port number');
    expect(validatePort(1143, [143, 993], true)).toBeNull();
  });
});

describe('sameHost', () => {
  it('ignores case, spaces and trailing dots', () => {
    expect(sameHost(' IMAP.Example.org.. ', 'imap.example.org')).toBe(true);
    expect(sameHost('a.example', 'b.example')).toBe(false);
    expect(sameHost(null, '')).toBe(true);
  });
});

describe('anyPortFromEnv', () => {
  it('opens every port only with ALLOW_NONSTANDARD_PORTS, not with ALLOW_PRIVATE_IMAP_HOSTS', () => {
    expect(anyPortFromEnv({ ALLOW_PRIVATE_IMAP_HOSTS: 'true' })).toBe(false);
    expect(anyPortFromEnv({ ALLOW_NONSTANDARD_PORTS: 'true' })).toBe(true);
    expect(anyPortFromEnv({ ALLOW_NONSTANDARD_PORTS: '1' })).toBe(true);
    expect(anyPortFromEnv({ ALLOW_NONSTANDARD_PORTS: 'yes' })).toBe(false);
    expect(anyPortFromEnv({})).toBe(false);
  });
});
