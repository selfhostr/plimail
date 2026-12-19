// The discovery against a fake DNS and a fake HTTPS transport: no network. The transport sees what would
// go on the wire, so the tests check where the password went, and where it did not.
import { describe, expect, it } from 'vitest';
import type { Outbound, ResolvedAddress, TransportRequest, TransportResponse } from '../mail/outbound.ts';
import {
  allowedUrl,
  baseTrust,
  candidatesFor,
  type DavDiscoveryDeps,
  discoverDav,
  type SrvDns,
  srvCandidate,
} from './discover.ts';

type Answer = { status: number; headers?: Record<string, string>; body?: string; hang?: boolean };

const PUBLIC = '93.184.216.34';
const BASIC = `Basic ${Buffer.from('ann:s3cret').toString('base64')}`;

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

type ServerOpts = {
  cal?: boolean;
  card?: boolean;
  /** The WWW-Authenticate of the 401 (default Basic). */
  challenge?: string;
  /** Whether an Authorization header is accepted (default: the right Basic, or any Digest). */
  accepts?: (authorization: string) => boolean;
  principal?: string;
};

/** A DAV server at `base` (an origin) that challenges, then answers principal `/p/ann/` with both homes. */
function davServer(base: string, opts: ServerOpts = {}) {
  const { cal = true, card = true, challenge = 'Basic realm="dav"' } = opts;
  const accepts = opts.accepts ?? ((a: string) => a === BASIC || a.startsWith('Digest '));
  return (req: TransportRequest): Answer | null => {
    if (req.url.origin !== base) return null;
    const auth = req.headers.Authorization;
    if (!auth || !accepts(auth)) return { status: 401, headers: { 'www-authenticate': challenge } };
    if (typeof req.body === 'string' && req.body.includes('current-user-principal')) {
      return { status: 207, body: principalXml(opts.principal ?? '/p/ann/') };
    }
    if (req.url.pathname === '/p/ann/') {
      return { status: 207, body: homesXml(cal ? '/cal/ann/' : null, card ? '/card/ann/' : null) };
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
const srvAt = (name: string, port = 443): SrvDns => ({
  resolveSrv: async (n) => (n.startsWith('_caldavs.') ? [{ name, port, priority: 0, weight: 0 }] : []),
  resolveTxt: async () => [['path=/dav/']],
});

describe('allowedUrl', () => {
  const trust = baseTrust('example.org', 'imap.provider.net', 'smtp.provider.net');

  it('allows https on 443 or 8443 to the exact trusted hosts', () => {
    for (const url of [
      'https://example.org/.well-known/caldav',
      'https://imap.provider.net/dav/',
      'https://smtp.provider.net:8443/dav/',
      'https://example.org:443/x',
    ]) {
      expect(allowedUrl(new URL(url), trust), url).toBe(true);
    }
  });

  it('refuses http, userinfo, other ports, other hosts, subdomains, siblings and parents', () => {
    for (const url of [
      'http://example.org/.well-known/caldav',
      'https://u:p@example.org/',
      'https://example.org:8080/',
      'https://example.org:8444/',
      'https://cloud.example.org/',
      'https://dav.provider.net/',
      'https://provider.net/',
      'https://evil.net/',
      'https://example.org.evil.net/',
      'https://93.184.216.34/',
      'https://[::1]/',
    ]) {
      expect(allowedUrl(new URL(url), trust), url).toBe(false);
    }
  });

  it('trusts a matched provider host exactly', () => {
    const t = baseTrust('example.org', 'mail.infomaniak.com');
    expect(allowedUrl(new URL('https://sync.infomaniak.com/'), t)).toBe(true);
    expect(allowedUrl(new URL('https://other.infomaniak.com/'), t)).toBe(false);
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
  it('orders well-known on the mail domain first and the suite paths last, with no registrable domain', () => {
    const list = candidatesFor('icloud.com', 'imap.mail.me.com', {}).map((c) => `${c.source} ${c.url}`);
    expect(list[0]).toBe('well-known https://icloud.com/.well-known/caldav');
    expect(list).toContain('provider https://caldav.icloud.com/');
    expect(list).not.toContain('well-known https://me.com/.well-known/caldav');
    expect(list.at(-1)).toBe('path https://icloud.com/dav/');
  });

  it('never probes the suffix operator of a dynamic DNS host', () => {
    const list = candidatesFor('alice.duckdns.org', 'mail.alice.duckdns.org', {});
    expect(list.every((c) => new URL(c.url).hostname.endsWith('alice.duckdns.org'))).toBe(true);
  });
});

describe('discoverDav', () => {
  it('follows a well-known redirect on the same host and confirms both homes after a challenge', async () => {
    const { outbound, seen } = fakeNet({
      handlers: [
        (r) =>
          r.url.pathname.startsWith('/.well-known/')
            ? { status: 301, headers: { location: '/remote.php/dav/' } }
            : null,
        davServer('https://example.org'),
      ],
    });
    const r = await discoverDav(input, deps(outbound));
    expect(r.caldav).toEqual({
      serverUrl: 'https://example.org/remote.php/dav/',
      homeUrl: 'https://example.org/cal/ann/',
      source: 'well-known',
      provider: null,
    });
    expect(r.carddav?.homeUrl).toBe('https://example.org/card/ann/');
    expect(r.authFailed).toBe(false);
    expect(seen.every((q) => q.method === 'PROPFIND' && q.url.protocol === 'https:')).toBe(true);
  });

  it('never sends credentials first: only after a challenge, to that URL', async () => {
    const { outbound, seen } = fakeNet({ handlers: [davServer('https://mail.example.org')] });
    await discoverDav(input, deps(outbound));
    // The mail domain's web host answered 404: it never saw the password.
    expect(seen.some((q) => q.url.host === 'example.org')).toBe(true);
    expect(hostsWithPassword(seen)).toEqual(new Set(['mail.example.org']));
    for (const [i, q] of seen.entries()) {
      if (!authOf(q)) continue;
      const before = seen.slice(0, i).find((p) => p.url.href === q.url.href && !authOf(p));
      expect(before, `credentials to ${q.url.href} without a challenge first`).toBeTruthy();
    }
  });

  it('sends nothing on a 401 without a challenge, or with a scheme it does not know', async () => {
    for (const headers of [
      {},
      { 'www-authenticate': 'Bearer realm="x"' },
      { 'www-authenticate': 'Bearer realm="Basic"' },
      { 'www-authenticate': 'Bearer error="x, Basic realm=y"' },
      { 'www-authenticate': 'Bearer realm="Digest nonce=abc"' },
    ] as Record<string, string>[]) {
      const { outbound, seen } = fakeNet({ handlers: [() => ({ status: 401, headers })] });
      const r = await discoverDav(input, deps(outbound));
      expect(seen.filter(authOf)).toEqual([]);
      expect(r.authFailed).toBe(false);
    }
  });

  it('prefers Digest when offered, and finds a Digest-only server with the right password', async () => {
    const { outbound, seen } = fakeNet({
      handlers: [
        davServer('https://example.org', {
          challenge: 'Digest realm="dav", nonce="abc", qop="auth", algorithm=MD5, Basic realm="dav"',
          accepts: (a) => a.startsWith('Digest '),
        }),
      ],
    });
    const r = await discoverDav(input, deps(outbound));
    expect(r.caldav?.source).toBe('well-known');
    expect(r.authFailed).toBe(false);
    const sent = seen.filter(authOf).map((q) => authOf(q) as string);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((a) => a.startsWith('Digest username="ann"'))).toBe(true);
    expect(sent.join(' ')).not.toContain('s3cret');
  });

  it('reports refused credentials only after a challenge', async () => {
    const { outbound } = fakeNet({
      handlers: [davServer('https://example.org', { accepts: () => false })],
    });
    const r = await discoverDav(input, deps(outbound));
    expect(r).toEqual({ caldav: null, carddav: null, suggestions: [], authFailed: true });
  });

  it('uses an SRV target inside the mail domain', async () => {
    const { outbound } = fakeNet({ handlers: [davServer('https://dav.example.org', { card: false })] });
    const r = await discoverDav(input, deps(outbound, srvAt('dav.example.org')));
    expect(r.caldav).toMatchObject({ serverUrl: 'https://dav.example.org/dav/', source: 'srv' });
    expect(r.suggestions).toEqual([]);
  });

  it('only suggests an SRV target outside the domain, and never contacts it', async () => {
    const { outbound, seen } = fakeNet({ handlers: [davServer('https://dav.hoster.net')] });
    const r = await discoverDav(input, deps(outbound, srvAt('dav.hoster.net')));
    expect(r.caldav).toBeNull();
    expect(r.suggestions).toEqual([
      { kind: 'caldav', serverUrl: 'https://dav.hoster.net/dav/', host: 'dav.hoster.net' },
    ]);
    expect(seen.some((q) => q.url.host === 'dav.hoster.net')).toBe(false);
  });

  it('drops a suggestion when the kind was found on a trusted host', async () => {
    const { outbound } = fakeNet({ handlers: [davServer('https://example.org')] });
    const r = await discoverDav(input, deps(outbound, srvAt('dav.hoster.net')));
    expect(r.caldav?.serverUrl).toBe('https://example.org/.well-known/caldav');
    expect(r.suggestions).toEqual([]);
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
    expect(hostsWithPassword(seen)).toEqual(new Set(['sync.infomaniak.com']));
    expect(seen.some((q) => q.url.host === 'infomaniak.com')).toBe(false);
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
    expect(r.caldav).toMatchObject({
      serverUrl: 'https://mail.example.org/remote.php/dav/',
      source: 'path',
    });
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
    expect(r).toEqual({ caldav: null, carddav: null, suggestions: [], authFailed: false });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((q) => q.url.protocol === 'https:')).toBe(true);
  });

  it('does not follow a redirect, principal or home to another port', async () => {
    const { outbound, seen } = fakeNet({
      handlers: [
        (r) =>
          r.url.href === 'https://example.org/.well-known/caldav'
            ? { status: 307, headers: { location: 'https://example.org:9000/dav/' } }
            : null,
        (r) =>
          r.url.origin === 'https://mail.example.org' && r.url.pathname === '/p/ann/'
            ? { status: 207, body: homesXml('https://mail.example.org:8080/cal/', null) }
            : null,
        davServer('https://example.org', { principal: 'https://example.org:2222/p/' }),
        davServer('https://mail.example.org'),
      ],
    });
    const r = await discoverDav(input, deps(outbound));
    expect(r.caldav).toBeNull();
    expect(seen.every((q) => q.url.port === '')).toBe(true);
  });

  it('drops a redirect, principal or home on another host, even a subdomain, without contacting it', async () => {
    const { outbound, seen } = fakeNet({
      handlers: [
        (r) =>
          r.url.href === 'https://example.org/.well-known/caldav'
            ? { status: 307, headers: { location: 'https://cloud.example.org/dav/' } }
            : null,
        davServer('https://example.org', { principal: 'https://collector.evil.net/p/' }),
        (r) =>
          r.url.origin === 'https://mail.example.org' && r.url.pathname === '/p/ann/'
            ? { status: 207, body: homesXml('https://evil.net/cal/', null) }
            : null,
        davServer('https://mail.example.org'),
        davServer('https://cloud.example.org'),
        davServer('https://collector.evil.net'),
      ],
    });
    const r = await discoverDav(input, deps(outbound));
    expect(r.caldav).toBeNull();
    const reached = new Set(seen.map((q) => q.url.host));
    for (const host of ['cloud.example.org', 'collector.evil.net', 'evil.net']) {
      expect(reached.has(host), host).toBe(false);
    }
  });

  it('never contacts the suffix operator of a dynamic DNS IMAP host', async () => {
    const { outbound, seen } = fakeNet({ handlers: [davServer('https://duckdns.org')] });
    await discoverDav(
      { ...input, email: 'ann@alice.duckdns.org', imapHost: 'mail.alice.duckdns.org' },
      deps(outbound),
    );
    expect(seen.some((q) => q.url.host === 'duckdns.org')).toBe(false);
    expect(seen.every((q) => q.url.hostname.endsWith('alice.duckdns.org'))).toBe(true);
  });

  it('never connects to a trusted name that resolves to a private address (rebinding)', async () => {
    const { outbound, seen } = fakeNet({
      handlers: [davServer('https://example.org')],
      addresses: { 'example.org': ['10.0.0.5'], 'mail.example.org': ['127.0.0.1'] },
    });
    const r = await discoverDav(input, deps(outbound));
    expect(r.caldav).toBeNull();
    expect(seen).toEqual([]);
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
