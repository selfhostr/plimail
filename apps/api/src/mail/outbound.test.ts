import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  guardedFetch,
  httpsTransport,
  MAX_REDIRECTS,
  type Outbound,
  OutboundError,
  type ResolvedAddress,
  type TransportRequest,
} from './outbound.ts';

type Reply = {
  status: number;
  headers?: Record<string, string>;
  body?: Uint8Array[] | (() => AsyncIterable<Uint8Array>);
};

/** A fake network: DNS from a table, answers by URL. Records every connection. */
function fakeNet(
  dns: Record<string, string[]>,
  replies: Record<string, Reply | ((r: TransportRequest) => Reply | Promise<Reply>)>,
) {
  const seen: TransportRequest[] = [];
  const lookups: string[] = [];
  const outbound: Outbound = {
    resolve: async (host) => {
      lookups.push(host);
      const found = dns[host];
      if (!found) throw new Error('ENOTFOUND');
      return found.map((address): ResolvedAddress => ({ address, family: address.includes(':') ? 6 : 4 }));
    },
    transport: async (req) => {
      seen.push(req);
      const r = replies[req.url.toString()];
      if (!r) throw new Error('ECONNREFUSED');
      const reply = typeof r === 'function' ? await r(req) : r;
      const chunks = reply.body ?? [];
      return {
        status: reply.status,
        headers: new Headers(reply.headers ?? {}),
        body:
          typeof chunks === 'function'
            ? chunks()
            : (async function* () {
                yield* chunks;
              })(),
        cancel: () => {},
      };
    },
  };
  return { outbound, seen, lookups };
}

const GET = { method: 'GET' as const, headersTimeoutMs: 1000, timeoutMs: 2000 };
const reason = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'ok';
  } catch (err) {
    return err instanceof OutboundError ? err.reason : String(err);
  }
};

describe('guardedFetch (SSRF guard)', () => {
  it('refuses private and reserved IP literals in every spelling, before any connection', async () => {
    const { outbound, seen } = fakeNet({}, {});
    for (const host of [
      '127.0.0.1',
      '2130706433', // inet_aton: 127.0.0.1
      '0x7f000001',
      '127.1',
      '10.0.0.5',
      '169.254.169.254',
      '[::1]',
      '[::ffff:127.0.0.1]', // IPv4-mapped
      '[::ffff:a9fe:a9fe]',
      '[64:ff9b::a00:1]', // NAT64 of 10.0.0.1
      '[2002:c0a8:101::1]', // 6to4 of 192.168.1.1
      '[2001:0::1]', // Teredo
      '[fc00::1]',
      '[fe80::1]',
      'localhost',
      'printer.local',
      'db.internal',
    ]) {
      expect([host, await reason(guardedFetch(outbound, `https://${host}/a.png`, GET))]).toEqual([
        host,
        'blocked',
      ]);
    }
    expect(seen).toEqual([]);
  });

  it('refuses a name when any of its addresses is private, and never connects', async () => {
    const { outbound, seen } = fakeNet({ 'evil.example': ['93.184.216.34', '10.1.2.3'] }, {});
    expect(await reason(guardedFetch(outbound, 'https://evil.example/x', GET))).toBe('blocked');
    expect(seen).toEqual([]);
  });

  it('refuses plain http and URLs with credentials', async () => {
    const { outbound, seen } = fakeNet({ 'a.example': ['93.184.216.34'] }, {});
    expect(await reason(guardedFetch(outbound, 'http://a.example/x', GET))).toBe('protocol');
    expect(await reason(guardedFetch(outbound, 'https://u:p@a.example/x', GET))).toBe('protocol');
    expect(await reason(guardedFetch(outbound, 'not a url', GET))).toBe('protocol');
    expect(seen).toEqual([]);
  });

  it('connects to the address it checked (no second lookup), with the host name kept for TLS', async () => {
    const { outbound, seen, lookups } = fakeNet(
      { 'img.example': ['93.184.216.34'] },
      { 'https://img.example/a.png': { status: 200, body: [new Uint8Array([1, 2, 3])] } },
    );
    const res = await guardedFetch(outbound, 'https://img.example/a.png', GET);
    expect(res.status).toBe(200);
    expect(await res.read(10)).toEqual(new Uint8Array([1, 2, 3]));
    expect(lookups).toEqual(['img.example']);
    expect(seen[0]?.address).toEqual({ address: '93.184.216.34', family: 4 });
    expect(seen[0]?.url.hostname).toBe('img.example');
  });

  it('checks every redirect hop: a redirect to a private address or to http is refused', async () => {
    const { outbound, seen } = fakeNet(
      { 'a.example': ['93.184.216.34'], 'rebind.example': ['192.168.0.15'] },
      {
        'https://a.example/1': { status: 302, headers: { location: 'https://rebind.example/admin' } },
        'https://a.example/2': { status: 301, headers: { location: 'https://[::ffff:7f00:1]/' } },
        'https://a.example/3': { status: 302, headers: { location: 'http://a.example/plain' } },
      },
    );
    expect(await reason(guardedFetch(outbound, 'https://a.example/1', GET))).toBe('blocked');
    expect(await reason(guardedFetch(outbound, 'https://a.example/2', GET))).toBe('blocked');
    expect(await reason(guardedFetch(outbound, 'https://a.example/3', GET))).toBe('protocol');
    expect(seen.map((r) => r.url.pathname)).toEqual(['/1', '/2', '/3']);
  });

  it('lenient (favicons): follows a redirect to http, skips the certificate check, still blocks private hops', async () => {
    const { outbound, seen } = fakeNet(
      { 'a.example': ['93.184.216.34'], 'rebind.example': ['192.168.0.15'] },
      {
        'https://a.example/icon': { status: 301, headers: { location: 'http://a.example/plain.ico' } },
        'http://a.example/plain.ico': { status: 200, body: [new Uint8Array([7])] },
        'https://a.example/evil': { status: 302, headers: { location: 'http://rebind.example/' } },
      },
    );
    const lenient = { ...GET, lenient: true };
    const res = await guardedFetch(outbound, 'https://a.example/icon', lenient);
    expect(res.status).toBe(200);
    expect(res.url).toBe('http://a.example/plain.ico');
    expect(seen.map((r) => r.insecureTls)).toEqual([true, true]);
    expect(await reason(guardedFetch(outbound, 'https://a.example/evil', lenient))).toBe('blocked');
    // Without lenient the certificate is checked.
    await guardedFetch(outbound, 'http://a.example/plain.ico', lenient);
    await reason(guardedFetch(outbound, 'https://a.example/icon', GET));
    expect(seen.at(-1)?.insecureTls).toBe(false);
  });

  it('follows at most MAX_REDIRECTS redirects', async () => {
    const replies: Record<string, Reply> = {};
    for (let i = 0; i <= MAX_REDIRECTS + 1; i++) {
      replies[`https://a.example/${i}`] = { status: 302, headers: { location: `/${i + 1}` } };
    }
    const { outbound, seen } = fakeNet({ 'a.example': ['93.184.216.34'] }, replies);
    expect(await reason(guardedFetch(outbound, 'https://a.example/0', GET))).toBe('redirects');
    expect(seen).toHaveLength(MAX_REDIRECTS + 1);
  });

  it('keeps a POST through 307 and 308, and turns it into a GET on 303', async () => {
    const { outbound, seen } = fakeNet(
      { 'a.example': ['93.184.216.34'] },
      {
        'https://a.example/u': { status: 307, headers: { location: '/v' } },
        'https://a.example/v': { status: 303, headers: { location: '/w' } },
        'https://a.example/w': { status: 200 },
      },
    );
    const res = await guardedFetch(outbound, 'https://a.example/u', {
      ...GET,
      method: 'POST',
      body: 'List-Unsubscribe=One-Click',
    });
    expect(res.status).toBe(200);
    expect(seen.map((r) => [r.method, r.body])).toEqual([
      ['POST', 'List-Unsubscribe=One-Click'],
      ['POST', 'List-Unsubscribe=One-Click'],
      ['GET', undefined],
    ]);
  });

  it('answers a redirect as is when asked not to follow it (a request with a credential)', async () => {
    const { outbound, seen } = fakeNet(
      { 'a.example': ['93.184.216.34'] },
      { 'https://a.example/x': { status: 307, headers: { location: 'https://a.example/y' } } },
    );
    const res = await guardedFetch(outbound, 'https://a.example/x', { ...GET, followRedirects: false });
    expect(res.status).toBe(307);
    expect(seen).toHaveLength(1);
  });

  it('streams the body under the same byte cap, and stops on the caller signal', async () => {
    const { outbound } = fakeNet(
      { 'a.example': ['93.184.216.34'] },
      { 'https://a.example/s': { status: 200, body: [new Uint8Array(4), new Uint8Array(4)] } },
    );
    const res = await guardedFetch(outbound, 'https://a.example/s', GET);
    const sizes: number[] = [];
    for await (const c of res.stream(8)) sizes.push(c.byteLength);
    expect(sizes).toEqual([4, 4]);
    const capped = await guardedFetch(outbound, 'https://a.example/s', GET);
    const read = async () => {
      for await (const _ of capped.stream(6)) {
        // drain
      }
    };
    expect(await reason(read())).toBe('too_large');
    const gone = new AbortController();
    gone.abort();
    expect(await reason(guardedFetch(outbound, 'https://a.example/s', { ...GET, signal: gone.signal }))).toBe(
      'timeout',
    );
  });

  it('caps the body and the time', async () => {
    const { outbound } = fakeNet(
      { 'a.example': ['93.184.216.34'] },
      {
        'https://a.example/big': { status: 200, body: [new Uint8Array(6), new Uint8Array(6)] },
        'https://a.example/slow': (req) =>
          new Promise((_, reject) =>
            req.signal.addEventListener('abort', () => reject(new Error('aborted'))),
          ),
      },
    );
    const big = await guardedFetch(outbound, 'https://a.example/big', GET);
    expect(await reason(big.read(10))).toBe('too_large');
    expect(
      await reason(guardedFetch(outbound, 'https://a.example/slow', { ...GET, headersTimeoutMs: 20 })),
    ).toBe('timeout');
  });
});

describe('ports', () => {
  it('goes to 80 and 443 only, redirects included, unless the caller says the address was typed', async () => {
    const net = fakeNet(
      { 'a.test': ['93.184.216.34'] },
      {
        'https://a.test/': { status: 302, headers: { location: 'https://a.test:9200/x' } },
        'https://a.test:9200/x': { status: 200 },
      },
    );
    expect(await reason(guardedFetch(net.outbound, 'https://a.test/', GET))).toBe('blocked');
    expect(await reason(guardedFetch(net.outbound, 'https://a.test:9200/x', GET))).toBe('blocked');
    expect(net.seen.map((r) => r.url.port)).toEqual(['']);
    expect(await reason(guardedFetch(net.outbound, 'https://a.test:9200/x', { ...GET, anyPort: true }))).toBe(
      'ok',
    );
  });
});

describe('httpsTransport', () => {
  it('opens the socket to the checked address, whatever the host name would resolve to', async () => {
    let connected = false;
    const server = createServer((socket) => {
      connected = true;
      socket.destroy();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as { port: number };
    try {
      await httpsTransport({
        url: new URL(`https://does-not-resolve.invalid:${port}/`),
        address: { address: '127.0.0.1', family: 4 },
        method: 'GET',
        headers: {},
        signal: AbortSignal.timeout(2000),
      }).catch(() => undefined);
      expect(connected).toBe(true);
    } finally {
      server.close();
    }
  });
});
