// The discovery against a fake DNS and a fake HTTPS transport: no network. The transport sees what would
// go on the wire, so the tests check where the password went, and where it did not.
import { describe, expect, it } from 'vitest';
import type { Outbound, ResolvedAddress, TransportRequest, TransportResponse } from '../mail/outbound.ts';
import {
  baseTrust,
  candidatesFor,
  type DavDiscoveryDeps,
  discoverDav,
  mayCarryPassword,
  type SrvDns,
  srvCandidate,
} from './discover.ts';

type Answer = { status: number; headers?: Record<string, string>; body?: string; hang?: boolean };

const PUBLIC = '93.184.216.34';

function principalXml(href: string) {
  return `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>${href}</d:href></d:current-user-principal></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`;
}

function homesXml(cal: string | null, card: string | null) {
  const props = [
    cal ? `<c:calendar-home-set><d:href>${cal}</d:href></c:calendar-home-set>` : '',
    card ? `<a:addressbook-home-set><d:href>${card}</d:href></a:addressbook-home-set>` : '',
  ].join('');
  return `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="urn:ietf:params:xml:ns:carddav"><d:response><d:href>/p/</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`;
}

/** A DAV server at `base` (an origin) whose principal is `/p/ann/` with both homes. */
function davServer(base: string, homes: { cal?: boolean; card?: boolean } = { cal: true, card: true }) {
  return (req: TransportRequest): Answer | null => {
    if (req.url.origin !== base) return null;
    if (req.body?.includes('current-user-principal')) return { status: 207, body: principalXml('/p/ann/') };
    if (req.url.pathname === '/p/ann/') {
      return {
        status: 207,
        body: homesXml(homes.cal ? '/cal/ann/' : null, homes.card ? '/card/ann/' : null),
      };
    }
    return { status: 404 };
  };
}

function fakeNet(opts: {
  handlers: ((req: TransportRequest) => Answer | null)[];
  addresses?: Record<string, string[]>;
}) {
  const seen: TransportRequest[] = [];
  const resolve = async (host: string): Promise<ResolvedAddress[]> => {
    const list = opts.addresses?.[host] ?? [PUBLIC];
    return list.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  };
  const transport = async (req: TransportRequest): Promise<TransportResponse> => {
    seen.push(req);
    let answer: Answer = { status: 404 };
    for (const h of opts.handlers) {
      const a = h(req);
      if (a) {
        answer = a;
        break;
      }
    }
    if (answer.hang) {
      await new Promise((_, reject) =>
        req.signal.addEventListener('abort', () => reject(new Error('abort'))),
      );
    }
    const bytes = new TextEncoder().encode(answer.body ?? '');
    return {
      status: answer.status,
      headers: new Headers(answer.headers ?? {}),
      body: (async function* () {
        if (bytes.length) yield bytes;
      })(),
      cancel() {},
    };
  };
  const outbound: Outbound = { resolve, transport };
  return { outbound, seen };
}

const noDns: SrvDns = { resolveSrv: async () => [], resolveTxt: async () => [] };

const input = { email: 'ann@example.org', imapHost: 'mail.example.org', username: 'ann', password: 's3cret' };
const deps = (outbound: Outbound, dns: SrvDns = noDns): DavDiscoveryDeps => ({
  outbound,
  dns,
  budgetMs: 2000,
});
const authOf = (r: TransportRequest) => r.headers.Authorization;
const hostsWithPassword = (seen: TransportRequest[]) => new Set(seen.filter(authOf).map((r) => r.url.host));

describe('mayCarryPassword', () => {
  const trust = baseTrust('example.org', 'imap.provider.net', ['dav.srv-target.net']);

  it('allows https to the mail domain, below it, the IMAP host zone and the exact extra hosts', () => {
    for (const url of [
      'https://example.org/.well-known/caldav',
      'https://cloud.example.org/remote.php/dav/',
      'https://imap.provider.net/dav/',
      'https://dav.provider.net/',
      'https://dav.srv-target.net:8443/dav',
    ]) {
      expect(mayCarryPassword(new URL(url), trust), url).toBe(true);
    }
  });

  it('refuses http, userinfo, other hosts, look-alikes and IP literals', () => {
    for (const url of [
      'http://example.org/.well-known/caldav',
      'https://u:p@example.org/',
      'https://evil.net/',
      'https://example.org.evil.net/',
      'https://notexample.org/',
      'https://x.srv-target.net/',
      'https://93.184.216.34/',
      'https://[::1]/',
    ]) {
      expect(mayCarryPassword(new URL(url), trust), url).toBe(false);
    }
  });

  it('does not trust a whole public suffix for an IMAP host on one', () => {
    const t = baseTrust('example.org', 'co.uk');
    expect(mayCarryPassword(new URL('https://attacker.co.uk/'), t)).toBe(false);
  });
});

describe('srvCandidate', () => {
  it('builds the URL from the record and its TXT path', async () => {
    const dns: SrvDns = {
      resolveSrv: async (n) =>
        n === '_caldavs._tcp.example.org'
          ? [
              { name: 'slow.example.net', port: 443, priority: 20, weight: 0 },
              { name: 'dav.example.net', port: 8443, priority: 10, weight: 5 },
            ]
          : [],
      resolveTxt: async () => [['path=/cal', 'dav/']],
    };
    expect((await srvCandidate('example.org', 'caldav', dns))?.href).toBe(
      'https://dav.example.net:8443/caldav/',
    );
    expect(await srvCandidate('example.org', 'carddav', dns)).toBeNull();
  });

  it('falls back to the well-known path, and ignores "." and odd ports', async () => {
    const at = (name: string, port: number): SrvDns => ({
      resolveSrv: async () => [{ name, port, priority: 0, weight: 0 }],
      resolveTxt: async () => {
        throw new Error('ENODATA');
      },
    });
    expect((await srvCandidate('example.org', 'carddav', at('dav.example.net', 443)))?.href).toBe(
      'https://dav.example.net/.well-known/carddav',
    );
    expect(await srvCandidate('example.org', 'caldav', at('.', 443))).toBeNull();
    expect(await srvCandidate('example.org', 'caldav', at('dav.example.net', 22))).toBeNull();
    expect(await srvCandidate('example.org', 'caldav', at('dav.example.net', 80))).toBeNull();
  });
});

describe('candidatesFor', () => {
  it('orders well-known on the mail domain first and the suite paths last', () => {
    const list = candidatesFor('icloud.com', 'imap.mail.me.com', {}).map((c) => `${c.source} ${c.url}`);
    expect(list[0]).toBe('well-known https://icloud.com/.well-known/caldav');
    expect(list).toContain('provider https://caldav.icloud.com/');
    expect(list.at(-1)).toBe('path https://icloud.com/dav/');
    expect(list.every((l) => l.includes(' https://'))).toBe(true);
  });
});

describe('discoverDav', () => {
  it('follows a well-known redirect inside the mail domain and confirms both homes', async () => {
    const { outbound, seen } = fakeNet({
      handlers: [
        (r) =>
          r.url.href === 'https://example.org/.well-known/caldav' ||
          r.url.href === 'https://example.org/.well-known/carddav'
            ? { status: 301, headers: { location: 'https://cloud.example.org/remote.php/dav/' } }
            : null,
        davServer('https://cloud.example.org'),
      ],
    });
    const r = await discoverDav(input, deps(outbound));
    expect(r.caldav).toEqual({
      serverUrl: 'https://cloud.example.org/remote.php/dav/',
      homeUrl: 'https://cloud.example.org/cal/ann/',
      source: 'well-known',
      provider: null,
    });
    expect(r.carddav?.homeUrl).toBe('https://cloud.example.org/card/ann/');
    expect(r.authFailed).toBe(false);
    expect(seen.every((q) => q.method === 'PROPFIND' && q.url.protocol === 'https:')).toBe(true);
    expect(authOf(seen[0] as TransportRequest)).toBe(`Basic ${Buffer.from('ann:s3cret').toString('base64')}`);
  });

  it('uses the SRV target and its path', async () => {
    const dns: SrvDns = {
      resolveSrv: async (n) =>
        n.startsWith('_caldavs.') ? [{ name: 'dav.hoster.net', port: 443, priority: 0, weight: 0 }] : [],
      resolveTxt: async () => [['path=/dav/']],
    };
    const { outbound } = fakeNet({ handlers: [davServer('https://dav.hoster.net', { cal: true })] });
    const r = await discoverDav(input, deps(outbound, dns));
    expect(r.caldav).toMatchObject({ serverUrl: 'https://dav.hoster.net/dav/', source: 'srv' });
    expect(r.carddav).toBeNull();
  });

  it('finds a known provider from the IMAP host of a custom domain', async () => {
    const { outbound, seen } = fakeNet({ handlers: [davServer('https://sync.infomaniak.com')] });
    const r = await discoverDav({ ...input, imapHost: 'mail.infomaniak.com' }, deps(outbound));
    expect(r.caldav).toMatchObject({
      serverUrl: 'https://sync.infomaniak.com/',
      source: 'provider',
      provider: 'infomaniak',
    });
    expect(r.carddav?.provider).toBe('infomaniak');
    expect(hostsWithPassword(seen).has('sync.infomaniak.com')).toBe(true);
  });

  it('finds a Nextcloud by its path on the IMAP host', async () => {
    const { outbound } = fakeNet({
      handlers: [
        (r) =>
          r.url.pathname.startsWith('/remote.php/dav/') || r.url.pathname === '/p/ann/'
            ? null
            : { status: 404 },
        davServer('https://mail.example.org'),
      ],
    });
    const r = await discoverDav(input, deps(outbound));
    expect(r.caldav).toMatchObject({ serverUrl: 'https://mail.example.org/remote.php/dav/', source: 'path' });
  });

  it('prefers the better candidate when several answer', async () => {
    const { outbound } = fakeNet({
      handlers: [davServer('https://example.org'), davServer('https://mail.example.org')],
    });
    const r = await discoverDav(input, deps(outbound));
    expect(r.caldav).toMatchObject({
      serverUrl: 'https://example.org/.well-known/caldav',
      source: 'well-known',
    });
  });

  it('never follows a redirect to plain http', async () => {
    const { outbound, seen } = fakeNet({
      handlers: [(r) => ({ status: 302, headers: { location: `http://${r.url.host}/dav/` } })],
    });
    const r = await discoverDav(input, deps(outbound));
    expect(r).toEqual({ caldav: null, carddav: null, authFailed: false });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((q) => q.url.protocol === 'https:')).toBe(true);
  });

  it('does not send the password to a host outside the trusted ones (redirect or principal)', async () => {
    const { outbound, seen } = fakeNet({
      handlers: [
        (r) =>
          r.url.href === 'https://example.org/.well-known/caldav'
            ? { status: 307, headers: { location: 'https://collector.evil.net/dav/' } }
            : null,
        (r) =>
          r.url.href === 'https://example.org/.well-known/carddav'
            ? { status: 207, body: principalXml('https://collector.evil.net/p/') }
            : null,
        davServer('https://collector.evil.net'),
      ],
    });
    const r = await discoverDav(input, deps(outbound));
    expect(r.caldav).toBeNull();
    expect(r.carddav).toBeNull();
    expect(seen.some((q) => q.url.host === 'collector.evil.net')).toBe(false);
  });

  it('drops a home on a foreign host', async () => {
    const { outbound } = fakeNet({
      handlers: [
        (r) =>
          r.url.origin === 'https://example.org' && r.url.pathname === '/p/ann/'
            ? { status: 207, body: homesXml('https://evil.net/cal/', '/card/ann/') }
            : null,
        davServer('https://example.org'),
      ],
    });
    const r = await discoverDav(input, deps(outbound));
    expect(r.caldav).toBeNull();
    expect(r.carddav?.homeUrl).toBe('https://example.org/card/ann/');
  });

  it('never connects to a trusted name that resolves to a private address (rebinding)', async () => {
    const { outbound, seen } = fakeNet({
      handlers: [davServer('https://example.org')],
      addresses: { 'example.org': ['10.0.0.5'], 'mail.example.org': ['127.0.0.1'] },
    });
    const r = await discoverDav(input, deps(outbound));
    expect(r.caldav).toBeNull();
    expect(seen.some((q) => q.url.hostname === 'example.org' || q.url.hostname === 'mail.example.org')).toBe(
      false,
    );
    // The socket of every request that went out is pinned to the public address that was checked.
    expect(seen.every((q) => q.address.address === PUBLIC)).toBe(true);
  });

  it('reports refused credentials', async () => {
    const { outbound } = fakeNet({
      handlers: [(r) => (r.url.origin === 'https://example.org' ? { status: 401 } : null)],
    });
    const r = await discoverDav(input, deps(outbound));
    expect(r).toEqual({ caldav: null, carddav: null, authFailed: true });
  });

  it('stays within its budget when servers never answer', async () => {
    const { outbound } = fakeNet({ handlers: [() => ({ status: 207, hang: true })] });
    const t0 = Date.now();
    const r = await discoverDav(input, { outbound, dns: noDns, budgetMs: 300, headersTimeoutMs: 100 });
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(r.caldav).toBeNull();
  });

  it('bounds a DNS lookup that never answers', async () => {
    const dns: SrvDns = { resolveSrv: () => new Promise(() => {}), resolveTxt: async () => [] };
    const { outbound } = fakeNet({ handlers: [davServer('https://example.org')] });
    const r = await discoverDav(input, { outbound, dns, budgetMs: 2000, srvTimeoutMs: 50 });
    expect(r.caldav?.source).toBe('well-known');
  });

  it('does nothing without a password or with a bad address', async () => {
    const { outbound, seen } = fakeNet({ handlers: [] });
    await discoverDav({ ...input, password: '' }, deps(outbound));
    await discoverDav({ ...input, email: 'not an address' }, deps(outbound));
    expect(seen).toEqual([]);
  });
});
