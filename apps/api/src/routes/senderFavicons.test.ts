// senderFavicons.get against a fake network (mail/fakeOutbound.ts): nothing here opens a socket.
import pngjs from 'pngjs';
import { describe, expect, it } from 'vitest';
import { fakeOutbound, ICON_PNG as PNG, pngOfSide } from '../mail/fakeOutbound.ts';
import { FaviconCache } from '../mail/senderFavicon.ts';
import { createTestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie } from '../testing.ts';
import { senderFaviconRoutes } from './senderFavicons.ts';

// One 64 px entry this does not read (size 0): the ICO is served as fetched.
const ICO = new Uint8Array([0, 0, 1, 0, 1, 0, 64, 64, 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 22, 0, 0, 0]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>');
const html = (s: string) => ({
  status: 200,
  headers: { 'content-type': 'text/html; charset=utf-8' },
  body: new TextEncoder().encode(s),
});

/** A host with no home page and no root touch icon: only its favicon.ico can answer. */
const noPage = (net: ReturnType<typeof fakeOutbound>, host: string) => {
  net.replies.set(`https://${host}/`, { status: 404 });
  net.replies.set(`https://${host}/apple-touch-icon.png`, { status: 404 });
};

async function build(deps = createTestDeps(), now?: () => number) {
  const net = fakeOutbound();
  deps.users.add('u1', false);
  const cache = new FaviconCache(now);
  const { app } = createTestApp(deps, {
    routes: [senderFaviconRoutes({ outbound: net.outbound, cache, now })],
  });
  const cookie = await loginCookie(deps, { userId: 'u1' });
  const get = (domain: string) => app.request(`/api/sender-favicons/${domain}`, { headers: { cookie } });
  return { app, net, get, deps, cache };
}

describe('senderFavicons.get', () => {
  it('needs a session', async () => {
    const { app } = await build();
    const res = await app.request('/api/sender-favicons/example.com');
    expect(res.status).toBe(401);
  });

  it('serves /favicon.ico, last resort, under its sniffed type with the hardening and long cache headers', async () => {
    const { net, get } = await build();
    net.dns.set('shop.ch', ['93.184.216.34']);
    net.replies.set('https://shop.ch/', html('<p>no icon links</p>'));
    net.replies.set('https://shop.ch/apple-touch-icon.png', { status: 404 });
    net.replies.set('https://shop.ch/favicon.ico', {
      status: 200,
      headers: { 'content-type': 'application/octet-stream' },
      body: ICO,
    });
    const res = await get('shop.ch');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/x-icon');
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('private, max-age=604800');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(ICO);
    // Cached: a second request does not touch the network.
    expect((await get('shop.ch')).status).toBe(200);
    expect(net.requests.map((r) => r.url.pathname)).toEqual(['/', '/apple-touch-icon.png', '/favicon.ico']);
    expect(net.requests[0]?.headers.Cookie).toBeUndefined();
  });

  it('falls back to the home page icon links, skipping SVG, and rejects an HTML soft 404', async () => {
    const { net, get } = await build();
    net.dns.set('bank.ch', ['93.184.216.34']);
    net.replies.set('https://bank.ch/favicon.ico', html('<html>not here</html>'));
    net.replies.set(
      'https://bank.ch/',
      html(
        '<head><link rel="icon" type="image/svg+xml" href="/i.svg"><link rel="mask-icon" href="/m.png">' +
          '<link rel="shortcut icon" href="/static/fav.png?v=2&amp;x=1"></head>',
      ),
    );
    net.replies.set('https://bank.ch/apple-touch-icon.png', html('<html>not here</html>'));
    net.replies.set('https://bank.ch/static/fav.png?v=2&x=1', { status: 200, body: PNG });
    const res = await get('bank.ch');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(net.requests.map((r) => r.url.toString())).toEqual([
      'https://bank.ch/',
      'https://bank.ch/apple-touch-icon.png',
      'https://bank.ch/static/fav.png?v=2&x=1',
    ]);
  });

  it('answers an empty 404 for SVG, oversized or missing icons, and remembers it', async () => {
    const { net, get } = await build();
    net.dns.set('svgicons.org', ['93.184.216.34']);
    net.replies.set('https://svgicons.org/favicon.ico', {
      status: 200,
      headers: { 'content-type': 'image/png' },
      body: SVG,
    });
    net.replies.set('https://svgicons.org/', html('<link rel=icon href=/big.png>'));
    net.replies.set('https://svgicons.org/big.png', { status: 200, body: new Uint8Array(200 * 1024) });
    const res = await get('svgicons.org');
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const seen = net.requests.length;
    expect((await get('svgicons.org')).status).toBe(404);
    expect(net.requests.length).toBe(seen);
  });

  it('answers 404 when the only icon is smaller than 64 px, so the client shows the initial', async () => {
    const { net, get } = await build();
    net.dns.set('tiny.ch', ['93.184.216.34']);
    net.replies.set('https://tiny.ch/', html('<link rel="icon" href="/fav-32.png">'));
    net.replies.set('https://tiny.ch/fav-32.png', { status: 200, body: pngOfSide(32) });
    net.replies.set('https://tiny.ch/favicon.ico', { status: 200, body: pngOfSide(16) });
    for (const path of ['apple-touch-icon.png', ''].map((p) => `https://www.tiny.ch/${p}`))
      net.replies.set(path, { status: 404 });
    net.replies.set('https://tiny.ch/apple-touch-icon.png', { status: 404 });
    net.replies.set('https://www.tiny.ch/favicon.ico', { status: 404 });
    const res = await get('tiny.ch');
    expect(res.status).toBe(404);
    expect(res.headers.get('x-favicon-miss')).toBe('not-found');
  });

  it('fetches only the registrable domain: two subdomains make one fetch, never to the subdomain', async () => {
    const { net, get } = await build();
    net.dns.set('acme.co.uk', ['93.184.216.34']);
    net.replies.set('https://acme.co.uk/', { status: 404 });
    net.replies.set('https://acme.co.uk/apple-touch-icon.png', { status: 200, body: PNG });
    expect((await get('victim42.track.acme.co.uk')).status).toBe(200);
    expect((await get('news.acme.co.uk')).status).toBe(200);
    expect(net.requests.map((r) => r.url.toString())).toEqual([
      'https://acme.co.uk/',
      'https://acme.co.uk/apple-touch-icon.png',
    ]);
  });

  it('answers 404 without a fetch for a public suffix itself', async () => {
    const { net, get } = await build();
    expect((await get('co.uk')).status).toBe(404);
    expect((await get('foo.kawasaki.jp')).status).toBe(404);
    expect(net.requests).toEqual([]);
  });

  it('never connects to a private address, on the first hop or after a redirect', async () => {
    const { net, get } = await build();
    net.dns.set('inside.net', ['10.0.0.5']);
    net.dns.set('hop.net', ['93.184.216.34']);
    net.replies.set('https://hop.net/favicon.ico', {
      status: 302,
      headers: { location: 'https://inside.net/favicon.ico' },
    });
    net.replies.set('https://hop.net/', { status: 404 });
    expect((await get('inside.net')).status).toBe(404);
    expect((await get('hop.net')).status).toBe(404);
    expect(net.requests.some((r) => r.url.hostname === 'inside.net')).toBe(false);
  });

  it('retries a transient failure after 5 minutes only', async () => {
    let now = 1_000_000;
    const { net, get } = await build(createTestDeps(), () => now);
    net.dns.set('slow.ch', ['93.184.216.34']);
    net.replies.set('https://slow.ch/favicon.ico', { status: 503 });
    net.replies.set('https://slow.ch/', { status: 503 });
    expect((await get('slow.ch')).status).toBe(404);
    const seen = net.requests.length;
    net.replies.set('https://slow.ch/favicon.ico', { status: 200, body: PNG });
    net.replies.set('https://slow.ch/', { status: 404 });
    net.replies.set('https://slow.ch/apple-touch-icon.png', { status: 404 });
    expect((await get('slow.ch')).status).toBe(404);
    expect(net.requests.length).toBe(seen);
    now += 5 * 60_000 + 1;
    expect((await get('slow.ch')).status).toBe(200);
  });

  it('tells a transient miss from a definitive one', async () => {
    const { net, get } = await build();
    net.dns.set('slow.ch', ['93.184.216.34']);
    net.replies.set('https://slow.ch/favicon.ico', { status: 503 });
    net.dns.set('none.ch', ['93.184.216.34']);
    for (const path of ['favicon.ico', '', 'apple-touch-icon.png'])
      net.replies.set(`https://none.ch/${path}`, { status: 404 });
    expect((await get('slow.ch')).headers.get('x-favicon-miss')).toBe('transient');
    expect((await get('none.ch')).headers.get('x-favicon-miss')).toBe('not-found');
  });

  it('serves a multi-size favicon.ico as the PNG of its largest entry', async () => {
    const { net, get } = await build();
    const inner = new Uint8Array(pngjs.PNG.sync.write(new pngjs.PNG({ width: 128, height: 128 })));
    const file = new Uint8Array(6 + 16 + inner.byteLength + 200 * 1024);
    const v = new DataView(file.buffer);
    v.setUint16(2, 1, true);
    v.setUint16(4, 1, true);
    file[6] = 128;
    file[7] = 128;
    v.setUint32(6 + 8, inner.byteLength, true);
    v.setUint32(6 + 12, 22, true);
    file.set(inner, 22);
    net.dns.set('multi.ch', ['93.184.216.34']);
    noPage(net, 'multi.ch');
    // Past the 100 KiB served cap as a whole file (trailing padding), within it once reduced.
    net.replies.set('https://multi.ch/favicon.ico', { status: 200, body: file });
    const res = await get('multi.ch');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(inner);
  });

  it('refuses a bad domain with an empty 400 before any fetch', async () => {
    const { net, get } = await build();
    for (const d of [
      'localhost',
      '127.0.0.1',
      '127.1',
      '0x7f.1',
      '%5B%3A%3A1%5D',
      'example.com%3A8443',
      'a%40example.com',
      'printer.local',
      'router.home.arpa',
      'under_score.example.com',
      `${'a'.repeat(64)}.com`,
      `${'a.'.repeat(10)}com`,
      '%20',
    ]) {
      const res = await get(d);
      expect(res.status, d).toBe(400);
      expect(await res.text()).toBe('');
    }
    expect(net.requests).toEqual([]);
  });

  it('fetches an IDN by its ASCII form', async () => {
    const { net, get } = await build();
    net.dns.set('xn--bcher-kva.de', ['93.184.216.34']);
    noPage(net, 'xn--bcher-kva.de');
    net.replies.set('https://xn--bcher-kva.de/favicon.ico', { status: 200, body: PNG });
    expect((await get(encodeURIComponent('Bücher.de.'))).status).toBe(200);
  });

  it('limits a user to 300 requests a minute with Retry-After', async () => {
    const { net, get } = await build();
    net.dns.set('a.ch', ['93.184.216.34']);
    noPage(net, 'a.ch');
    net.replies.set('https://a.ch/favicon.ico', { status: 200, body: PNG });
    for (let i = 0; i < 300; i++) expect((await get('a.ch')).status).toBe(200);
    const res = await get('a.ch');
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('answers 404 without fetching when the user turned sender favicons off', async () => {
    const t = await createTestDb();
    try {
      const u = await t.pool.query(
        `INSERT INTO users (username, password_hash, preferences) VALUES ('f', 'x', '{"senderFavicons": false}') RETURNING id`,
      );
      const deps = createTestDeps({}, t.db);
      const net = fakeOutbound();
      net.dns.set('example.com', ['93.184.216.34']);
      net.replies.set('https://example.com/favicon.ico', { status: 200, body: PNG });
      const userId = String(u.rows[0].id);
      deps.users.add(userId, false);
      const { app } = createTestApp(deps, { routes: [senderFaviconRoutes({ outbound: net.outbound })] });
      const cookie = await loginCookie(deps, { userId });
      const res = await app.request('/api/sender-favicons/example.com', { headers: { cookie } });
      expect(res.status).toBe(404);
      expect(net.requests).toEqual([]);
    } finally {
      await t.close();
    }
  });

  it("answers another user's first read of a cached icon no faster than the fetch (no cross-user oracle)", async () => {
    // Every clock read moves 100 ms on, so the fetch has a cost the cache remembers.
    let t = 0;
    const now = () => (t += 100);
    const deps = createTestDeps();
    const net = fakeOutbound();
    deps.users.add('u1', false);
    deps.users.add('u2', false);
    const waits: number[] = [];
    const sleep = async (ms: number) => {
      waits.push(ms);
    };
    const cache = new FaviconCache(now);
    const { app } = createTestApp(deps, {
      routes: [senderFaviconRoutes({ outbound: net.outbound, cache, now, sleep })],
    });
    const c1 = await loginCookie(deps, { userId: 'u1' });
    const c2 = await loginCookie(deps, { userId: 'u2' });
    const get = (cookie: string) => app.request('/api/sender-favicons/shop.ch', { headers: { cookie } });
    net.dns.set('shop.ch', ['93.184.216.34']);
    noPage(net, 'shop.ch');
    net.replies.set('https://shop.ch/favicon.ico', { status: 200, body: PNG });

    expect((await get(c1)).status).toBe(200);
    expect((await get(c1)).status).toBe(200);
    expect(waits).toEqual([]); // the fetcher and its later reads are never delayed
    expect((await get(c2)).status).toBe(200);
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThan(0);
    expect((await get(c2)).status).toBe(200);
    expect(waits).toHaveLength(1); // only the first read of each user
    expect(net.requests).toHaveLength(3); // one resolution: page, touch icon, favicon.ico
  });

  it('caps the replayed fetch time at the fetch budget', () => {
    const cache = new FaviconCache(() => 0);
    cache.set('a.ch', { kind: 'miss', reason: 'not-found' }, 60_000);
    expect(cache.read('a.ch', 'u1')?.delayMs).toBe(15_000);
    expect(cache.read('a.ch', 'u1')?.delayMs).toBe(0);
  });
});
