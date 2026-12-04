import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { CaldavReadOnlyError, ResponseTooLargeError } from '@plimail/calendar';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { caldavTransport, checkAddresses, guardedLookup, type Policy, pinnedFetch } from './transport.ts';

afterEach(() => vi.unstubAllEnvs());

// A port nothing listens on: a request that got past the check would fail with a connection error.
const URL_ = 'http://127.0.0.1:9/cal/e.ics';
// These tests are about other rules: the port of a private address is free here (see 'private ports').
const policy = { allowPrivate: true, plaintextPrivateOnly: false, privateAnyPort: true };

describe('pinnedFetch with CALDAV_READ_ONLY', () => {
  it('refuses a write verb before any lookup or connection', async () => {
    vi.stubEnv('CALDAV_READ_ONLY', '1');
    for (const method of ['PUT', 'DELETE', 'MOVE', 'MKCALENDAR', 'PROPPATCH', 'POST']) {
      await expect(pinnedFetch(URL_, { method, body: 'x' }, policy)).rejects.toBeInstanceOf(
        CaldavReadOnlyError,
      );
      await expect(
        caldavTransport(
          async () => ['192.0.2.1'],
          async () => true,
        ).fetch(URL_, { method }, policy),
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

const strict = { allowPrivate: true, plaintextPrivateOnly: true, privateAnyPort: true };

describe('pinnedFetch plaintext literal', () => {
  const cases: [string, string, Policy, 'refused' | 'passes'][] = [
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

  it('guardedLookup fails with ETIMEOUT when the resolver never answers (INV-18)', async () => {
    const err = await new Promise<Error | null>((resolve) =>
      guardedLookup(strict, false, () => {}, 20)('dav.example.test', { all: true }, (e) => resolve(e)),
    );
    expect(err).toMatchObject({ code: 'ETIMEOUT' });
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

describe('private ports', () => {
  const closed = { allowPrivate: true, plaintextPrivateOnly: true };
  const refusal = async (url: string, pol: Policy) => {
    const err = (await pinnedFetch(url, { method: 'PROPFIND', signal: AbortSignal.timeout(3000) }, pol).catch(
      (e: unknown) => e,
    )) as Error;
    return /only reached on port 80 or 443/.test(err.message);
  };

  it.each([
    ['http://127.0.0.1:22/', true],
    ['http://172.17.0.5:6379/', true],
    ['http://[::1]:5432/', true],
    ['https://10.0.0.7:8443/', true],
    ['http://127.0.0.1:80/', false],
    ['http://127.0.0.1/', false],
    ['https://127.0.0.1:443/', false],
  ] as const)('a private address literal %s, port policy off: refused=%s', async (url, refused) => {
    expect(await refusal(url, closed)).toBe(refused);
    expect(await refusal(url, { ...closed, privateAnyPort: true })).toBe(false);
  });

  it('a name that resolves to a private address, on another port, is refused after the lookup', () => {
    expect(checkAddresses(['172.17.0.5'], closed, true, '5232')).toBe(
      'A private address is only reached on port 80 or 443',
    );
    expect(checkAddresses(['172.17.0.5'], closed, true, '')).toBeNull();
    expect(checkAddresses(['172.17.0.5'], closed, true, '443')).toBeNull();
    expect(checkAddresses(['172.17.0.5'], { ...closed, privateAnyPort: true }, true, '5232')).toBeNull();
    // A public server keeps its own port.
    expect(checkAddresses(['93.184.216.34'], closed, false, '8443')).toBeNull();
  });

  it('the CalDAV transport reads the admin setting on each request', async () => {
    let any = false;
    const t = caldavTransport(
      async () => ['192.0.2.1'],
      async () => any,
    );
    const run = () =>
      t
        .fetch('http://127.0.0.1:9/', { method: 'PROPFIND', signal: AbortSignal.timeout(3000) }, closed)
        .catch((e: unknown) => (e as Error).message);
    expect(await run()).toBe('A private address is only reached on port 80 or 443');
    any = true;
    expect(await run()).not.toBe('A private address is only reached on port 80 or 443');
  });
});

describe('pinnedFetch response cap', () => {
  const serve = async (handler: http.RequestListener) => {
    const server = http.createServer(handler);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    return { url, close: () => new Promise<void>((r) => server.close(() => r())) };
  };

  it('returns a normal answer unchanged', async () => {
    const s = await serve((_q, res) => res.end('hello'));
    const res = await pinnedFetch(s.url, { method: 'GET' }, { ...policy, maxBytes: 100 });
    expect(await res.text()).toBe('hello');
    await s.close();
  });

  it('cuts an endless chunked stream at the cap without buffering it', async () => {
    let sent = 0;
    const s = await serve((_q, res) => {
      res.writeHead(200);
      const pump = () => {
        while (!res.destroyed) {
          sent += 64 * 1024;
          if (!res.write(Buffer.alloc(64 * 1024))) return void res.once('drain', pump);
        }
      };
      pump();
    });
    const before = process.memoryUsage().rss;
    const err = await pinnedFetch(s.url, { method: 'GET' }, { ...policy, maxBytes: 1024 * 1024 }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ResponseTooLargeError);
    expect(sent).toBeLessThan(64 * 1024 * 1024);
    expect(process.memoryUsage().rss - before).toBeLessThan(200 * 1024 * 1024);
    await s.close();
  });

  it('refuses a declared length over the cap and defaults to 50 MB', async () => {
    const s = await serve((_q, res) => {
      res.setHeader('content-length', String(60 * 1024 * 1024));
      res.flushHeaders();
    });
    await expect(pinnedFetch(s.url, { method: 'GET' }, policy)).rejects.toBeInstanceOf(ResponseTooLargeError);
    await s.close();
  });
});

describe('pinnedFetch default deadline', () => {
  it('gives up on a silent server when the caller passes no signal', async () => {
    const server = http.createServer(() => {});
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    try {
      await expect(
        pinnedFetch(`http://127.0.0.1:${port}/`, { method: 'GET' }, { ...policy, timeoutMs: 150 }),
      ).rejects.toThrow(/timed out/);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
