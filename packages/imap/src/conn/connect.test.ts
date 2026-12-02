import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Connector, idleOptions, isPrivateAddress, type Lookup } from './connect.ts';
import { defaultTimings } from './constants.ts';
import { extractImapError, failureClass } from './errors.ts';
import { asFake, fakeFactory } from './fakeImap.ts';
import { profiles } from './profiles.ts';
import type { ImapCredentials } from './types.ts';

const creds: ImapCredentials = { host: 'imap.example.org', port: 993, secure: true, user: 'u', pass: 'p' };
const publicLookup: Lookup = async () => [{ address: '203.0.113.7', family: 4 }];

function connector(plan: Parameters<typeof fakeFactory>[0] = [], lookup: Lookup = publicLookup) {
  const f = fakeFactory(plan);
  return { ...f, c: new Connector({ factory: f.factory, timings: defaultTimings, lookup }) };
}

describe('idleOptions', () => {
  it('arms IDLE strictly faster than the fastest sync interval', () => {
    expect(defaultTimings.autoIdleDelayMs).toBeLessThan(defaultTimings.minSyncIntervalMs);
    const o = idleOptions(profiles.generic, defaultTimings);
    expect(o).toEqual({ disableAutoIdle: false, autoIdleDelay: 3000, maxIdleTime: 25 * 60_000 });
  });

  it('refuses the trap where a tick cancels the IDLE arming timer forever', () => {
    expect(() => idleOptions(profiles.generic, { ...defaultTimings, autoIdleDelayMs: 15_000 })).toThrow(
      /IDLE never starts/,
    );
  });

  it('uses the profile keepalive', () => {
    expect(idleOptions(profiles.purelymail, defaultTimings).maxIdleTime).toBe(240_000);
  });
});

describe('isPrivateAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.20.0.1',
    '192.168.1.1',
    '169.254.1.1',
    '::1',
    'fd00::1',
    'fe80::1',
    '::ffff:10.0.0.1',
    // NAT64 of 169.254.169.254: on a host with a NAT64 gateway it reaches the metadata service
    '64:ff9b::a9fe:a9fe',
    '192.0.0.8',
    '198.18.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '100::1',
    'ff02::1',
  ])('%s is private', (a) => expect(isPrivateAddress(a)).toBe(true));
  it.each(['203.0.113.7', '2001:db8::1', '::ffff:203.0.113.7'])('%s is public', (a) =>
    expect(isPrivateAddress(a)).toBe(false),
  );
});

describe('Connector.open', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('connects to the validated address, keeps the hostname for TLS, listens for errors first', async () => {
    const { c, created } = connector();
    await c.open(creds, 'pool', profiles.generic);
    const f = created[0];
    expect(f?.options.host).toBe('203.0.113.7');
    expect(f?.options.servername).toBe('imap.example.org');
    expect(f?.options.tls?.rejectUnauthorized).toBe(true);
    expect(f?.options.disableAutoIdle).toBe(true);
    expect(f?.listenersAtConnect).toContain('error');
  });

  it('only the persistent connection idles; strato opts out of IMAP4rev2 everywhere', async () => {
    const { c, created } = connector();
    await c.open({ ...creds, host: 'imap.strato.de' }, 'persistent', profiles.strato);
    await c.open({ ...creds, host: 'imap.strato.de' }, 'fresh', profiles.strato);
    expect(created[0]?.options).toMatchObject({
      disableAutoIdle: false,
      autoIdleDelay: 3000,
      disableIMAP4rev2: true,
    });
    expect(created[1]?.options).toMatchObject({ disableAutoIdle: true, disableIMAP4rev2: true });
  });

  it('force-closes a connect that hangs and reports a timeout, not a refusal', async () => {
    const { c, created } = connector(['hang']);
    const p = c.open(creds, 'pool', profiles.generic);
    const check = expect(p).rejects.toThrow(/connect timeout/);
    await vi.advanceTimersByTimeAsync(defaultTimings.connectTimeoutMs);
    await check;
    const f = asFake(created[0] as never);
    expect(f.closeCalls).toBe(1);
    expect(f.logoutCalls).toBe(0);
    expect(c.admission.inUse('imap.example.org')).toBe(0);
    const err = await p.catch((e: unknown) => e);
    expect(failureClass(extractImapError(err))).toBe('other');
  });

  it('force-closes a client whose login fails', async () => {
    const { c, created } = connector([new Error('Invalid credentials')]);
    await expect(c.open(creds, 'pool', profiles.generic)).rejects.toThrow('Invalid credentials');
    expect(created[0]?.closeCalls).toBe(1);
  });

  it('admits at most 3 handshakes per host at once', async () => {
    const { c, created } = connector(['hang', 'hang', 'hang', 'hang']);
    const opens = [1, 2, 3, 4].map(() => c.open(creds, 'pool', profiles.generic).catch(() => null));
    await vi.advanceTimersByTimeAsync(0);
    expect(created).toHaveLength(3);
    expect(c.admission.waiting('imap.example.org')).toBe(1);
    // the first three time out together, then the fourth gets its slot
    await vi.advanceTimersByTimeAsync(defaultTimings.connectTimeoutMs);
    expect(created).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(defaultTimings.connectTimeoutMs);
    await Promise.all(opens);
  });

  it('refuses plain text and private addresses unless the policy allows them', async () => {
    const { c } = connector();
    await expect(c.open({ ...creds, secure: false }, 'pool', profiles.generic)).rejects.toThrow(/Plain-text/);
    const priv = connector([], async () => [{ address: '10.0.0.5', family: 4 }]);
    await expect(priv.c.open(creds, 'pool', profiles.generic)).rejects.toThrow(/private address/);
    const f = fakeFactory();
    const lab = new Connector({
      factory: f.factory,
      timings: defaultTimings,
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
    });
    await lab.open(
      { ...creds, host: '127.0.0.1', secure: false, skipTlsVerify: true },
      'pool',
      profiles.generic,
    );
    expect(f.created[0]?.options.tls?.rejectUnauthorized).toBe(false);
  });

  it('retries once over IPv4 when IPv6 times out', async () => {
    const dual: Lookup = async () => [
      { address: '2001:db8::1', family: 6 },
      { address: '203.0.113.7', family: 4 },
    ];
    const { c, created } = connector(['hang', 'ok'], dual);
    const p = c.open(creds, 'pool', profiles.generic);
    await vi.advanceTimersByTimeAsync(defaultTimings.connectTimeoutMs);
    await p;
    expect(created.map((f) => f.options.host)).toEqual(['2001:db8::1', '203.0.113.7']);
  });

  it('does not retry over IPv4 on a refusal', async () => {
    const dual: Lookup = async () => [
      { address: '2001:db8::1', family: 6 },
      { address: '203.0.113.7', family: 4 },
    ];
    const refusal = Object.assign(new Error('Command failed'), {
      responseText: '[LIMIT] Login timeout, try again',
    });
    const { c, created } = connector([refusal], dual);
    await expect(c.open(creds, 'pool', profiles.generic)).rejects.toThrow();
    expect(created).toHaveLength(1);
  });
});
