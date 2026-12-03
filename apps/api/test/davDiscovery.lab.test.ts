// The DAV discovery against the lab's Radicale (`pnpm lab:up`; runs with `pnpm --filter @plimail/api test:db`).
// Radicale answers RFC 6764 well-known URLs (a redirect to `/`), challenges with Basic, then answers
// current-user-principal and both home sets.
// The lab has no TLS, so the transport below stands in for HTTPS: the discovery builds and checks
// https://lab.example/... (guardedFetch refuses anything else), the transport carries the request to
// Radicale over plain HTTP on the loopback. The name resolves to a public address so the
// address checks pass; nothing leaves the machine.
import { describe, expect, it } from 'vitest';
import { discoverDav } from '../src/davDiscovery/discover.ts';
import type { Outbound, TransportRequest } from '../src/mail/outbound.ts';

const RADICALE = new URL(process.env.PLIMAIL_TEST_CARDDAV_URL ?? 'http://127.0.0.1:5232/');

function labOutbound(seen: TransportRequest[]): Outbound {
  return {
    resolve: async () => [{ address: '93.184.216.34', family: 4 }],
    transport: async (req) => {
      seen.push(req);
      const target = new URL(req.url.pathname + req.url.search, RADICALE);
      const res = await fetch(target, {
        method: req.method,
        headers: req.headers,
        body: req.body,
        redirect: 'manual',
        signal: req.signal,
      });
      const bytes = new Uint8Array(await res.arrayBuffer());
      return {
        status: res.status,
        headers: res.headers,
        body: (async function* () {
          if (bytes.length) yield bytes;
        })(),
        cancel() {},
      };
    },
  };
}

const noSrv = { resolveSrv: async () => [], resolveTxt: async () => [] };

describe('dav discovery against Radicale', () => {
  it('finds the calendar and the contacts through the well-known URLs', async () => {
    const seen: TransportRequest[] = [];
    const r = await discoverDav(
      { email: 'u1@lab.example', imapHost: 'dav.lab.example', username: 'u1', password: 'test' },
      { outbound: labOutbound(seen), dns: noSrv },
    );
    expect(r.caldav).toMatchObject({ serverUrl: 'https://lab.example/', source: 'well-known' });
    expect(r.caldav?.homeUrl).toBe('https://lab.example/u1/');
    expect(r.carddav?.homeUrl).toBe('https://lab.example/u1/');
    expect(r.authFailed).toBe(false);
    expect(seen[0]?.url.href).toBe('https://lab.example/.well-known/caldav');
    // Radicale challenges (Basic): the first request to each URL carries no credentials.
    expect(seen[0]?.headers.Authorization).toBeUndefined();
    expect(seen.every((q) => q.url.protocol === 'https:')).toBe(true);
  });

  it('reports a refused password', async () => {
    const r = await discoverDav(
      { email: 'u1@lab.example', imapHost: null, username: 'u1', password: 'wrong' },
      { outbound: labOutbound([]), dns: noSrv },
    );
    expect(r).toEqual({ caldav: null, carddav: null, suggestions: [], authFailed: true });
  });
});
