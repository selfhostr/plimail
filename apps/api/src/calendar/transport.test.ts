import { CaldavReadOnlyError } from '@plimail/calendar';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { caldavTransport, checkAddresses, guardedLookup, pinnedFetch } from './transport.ts';

afterEach(() => vi.unstubAllEnvs());

// A port nothing listens on: a request that got past the check would fail with a connection error.
const URL_ = 'http://127.0.0.1:9/cal/e.ics';
const policy = { allowPrivate: true, plaintextPrivateOnly: false };

describe('pinnedFetch with CALDAV_READ_ONLY', () => {
  it('refuses a write verb before any lookup or connection', async () => {
    vi.stubEnv('CALDAV_READ_ONLY', '1');
    for (const method of ['PUT', 'DELETE', 'MOVE', 'MKCALENDAR', 'PROPPATCH', 'POST']) {
      await expect(pinnedFetch(URL_, { method, body: 'x' }, policy)).rejects.toBeInstanceOf(
        CaldavReadOnlyError,
      );
      await expect(
        caldavTransport(async () => ['192.0.2.1']).fetch(URL_, { method }, policy),
      ).rejects.toBeInstanceOf(CaldavReadOnlyError);
    }
  });

  it('lets a read through to the network', async () => {
    vi.stubEnv('CALDAV_READ_ONLY', '1');
    const err = await pinnedFetch(URL_, { method: 'PROPFIND' }, policy).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(CaldavReadOnlyError);
  });
});

const strict = { allowPrivate: true, plaintextPrivateOnly: true };

describe('pinnedFetch plaintext literal', () => {
  const cases: [
    string,
    string,
    { allowPrivate: boolean; plaintextPrivateOnly: boolean },
    'refused' | 'passes',
  ][] = [
    ['http://172.17.0.5:9/', 'private v4', strict, 'passes'],
    ['http://127.0.0.1:9/', 'loopback v4', strict, 'passes'],
    ['http://[::1]:9/', 'loopback v6', strict, 'passes'],
    ['http://[fd00::5]:9/', 'unique-local v6', strict, 'passes'],
    ['http://93.184.216.34:9/', 'public v4', strict, 'refused'],
    ['http://[2606:2800:220:1::1]:9/', 'public v6', strict, 'refused'],
    [
      'http://93.184.216.34:9/',
      'public v4, private hosts off',
      { allowPrivate: false, plaintextPrivateOnly: true },
      'refused',
    ],
    [
      'http://172.17.0.5:9/',
      'private v4, private hosts off',
      { allowPrivate: false, plaintextPrivateOnly: true },
      'refused',
    ],
  ];
  it.each(cases)('%s (%s)', async (url, _label, pol, verdict) => {
    const err = (await pinnedFetch(url, { method: 'PROPFIND', signal: AbortSignal.timeout(3000) }, pol).catch(
      (e: unknown) => e,
    )) as Error;
    // "passes" means it got past the policy and failed on the connection (nothing listens there).
    const policyError = /only allowed for a private|private or reserved/.test(err.message);
    expect(policyError).toBe(verdict === 'refused');
  });
});

describe('checkAddresses (names resolved to addresses)', () => {
  const off = { allowPrivate: false, plaintextPrivateOnly: true };
  it.each([
    [['172.17.0.5'], strict, true, null],
    [['fd00::5'], strict, true, null],
    [['93.184.216.34'], strict, true, 'Plaintext HTTP is only allowed for a private address'],
    [['172.17.0.5', '93.184.216.34'], strict, true, 'Plaintext HTTP is only allowed for a private address'],
    [['93.184.216.34'], strict, false, null],
    [['172.17.0.5'], strict, false, null],
    [['172.17.0.5'], off, false, 'Host resolves to a private or reserved IP address'],
    [['172.17.0.5'], off, true, 'Host resolves to a private or reserved IP address'],
    [['93.184.216.34'], off, false, null],
    [['93.184.216.34'], off, true, 'Plaintext HTTP is only allowed for a private address'],
  ] as const)('%j %j plain=%s', (addrs, pol, plain, expected) => {
    expect(checkAddresses(addrs, pol, plain)).toBe(expected);
  });

  it('guardedLookup applies it to the resolver answer', async () => {
    const run = (addr: string, plain: boolean) =>
      new Promise<Error | null>((res) =>
        guardedLookup(strict, plain, (_h, _o, cb) => cb(null, [{ address: addr, family: 4 }]))(
          'radicale.lan',
          {},
          (e) => res(e),
        ),
      );
    expect(await run('172.17.0.5', true)).toBeNull();
    expect((await run('93.184.216.34', true))?.message).toMatch(/private address/);
    expect(await run('93.184.216.34', false)).toBeNull();
  });
});
