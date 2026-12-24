import { describe, expect, it } from 'vitest';
import { fakeOutbound, ICON_PNG as PNG, pngOfSide, PNG as TINY_HEADER } from './fakeOutbound.ts';
import { guardedFetch } from './outbound.ts';
import {
  declaredSide,
  FAVICON_MAX_SIDE,
  FaviconCache,
  faviconProviderFrom,
  fetchDomainFavicon,
  iconLinks,
  manifestIcons,
  normalizeSenderDomain,
  orderIcons,
  registrableDomain,
} from './senderFavicon.ts';

const urls = (list: { url: string }[]) => list.map((c) => c.url);

describe('sender favicon helpers', () => {
  it('normalizes a domain to lowercase ASCII and refuses anything else', () => {
    expect(normalizeSenderDomain(' Example.COM. ')).toBe('example.com');
    expect(normalizeSenderDomain('münchen.de')).toBe('xn--mnchen-3ya.de');
    for (const bad of [
      '',
      'com',
      '1.2.3.4',
      '::1',
      'a.b:443',
      'x/y.com',
      'a..b',
      '-a.com',
      'a.onion',
      'x.123',
    ])
      expect(normalizeSenderDomain(bad), bad).toBeNull();
  });

  it('reduces a domain to its registrable domain by the ICANN public suffix rules', () => {
    expect(registrableDomain('victim42.track.evil.com')).toBe('evil.com');
    expect(registrableDomain('example.com')).toBe('example.com');
    expect(registrableDomain('mail.shop.co.uk')).toBe('shop.co.uk');
    expect(registrableDomain('a.b.unknowntld')).toBe('b.unknowntld');
    // Wildcard `*.kawasaki.jp` with the exception `!city.kawasaki.jp`.
    expect(registrableDomain('x.foo.kawasaki.jp')).toBe('x.foo.kawasaki.jp');
    expect(registrableDomain('www.city.kawasaki.jp')).toBe('city.kawasaki.jp');
    // IDN rule (`公司.cn`) matches its ASCII form.
    expect(registrableDomain('a.b.xn--55qx5d.cn')).toBe('b.xn--55qx5d.cn');
    // Private section left out: a free per-recipient host collapses to the platform.
    expect(registrableDomain('victim42.github.io')).toBe('github.io');
    expect(registrableDomain('co.uk')).toBeNull();
    expect(registrableDomain('foo.kawasaki.jp')).toBeNull();
  });

  it('lists raster https and http icon links with their declared size, SVG and data: out', () => {
    const page = `<link rel="apple-touch-icon" href="/touch.png">
      <LINK REL="icon" sizes="192x192" href="/big.png"><link rel=icon sizes=32x32 href='//cdn.example.com/32.png'>
      <link rel="icon" href="data:image/png;base64,AAAA"><link rel="icon" href="/v.svg">
      <link rel="icon" type="image/svg+xml" href="/v"><link rel="icon" href="http://plain.example.com/x.png">
      <link rel="stylesheet" href="/s.css">`;
    expect(iconLinks(page, 'https://www.example.com/home')).toEqual([
      { url: 'https://www.example.com/touch.png', side: undefined, touch: true },
      { url: 'https://www.example.com/big.png', side: 192, touch: false },
      { url: 'https://cdn.example.com/32.png', side: 32, touch: false },
      { url: 'http://plain.example.com/x.png', side: undefined, touch: false },
    ]);
  });

  it('parses sizes: the largest entry, any, by the smaller side, junk ignored', () => {
    expect(declaredSide('16x16 32x32 128x128')).toBe(128);
    expect(declaredSide('48X48')).toBe(48);
    expect(declaredSide('any')).toBe(Number.POSITIVE_INFINITY);
    expect(declaredSide('16x16 ANY')).toBe(Number.POSITIVE_INFINITY);
    expect(declaredSide('120x60')).toBe(60);
    expect(declaredSide('big')).toBeUndefined();
    expect(declaredSide('')).toBeUndefined();
    expect(declaredSide(undefined)).toBeUndefined();
    expect(declaredSide(192)).toBeUndefined();
  });

  it('orders icons largest first up to 256 px, then any, then bigger, then unknown; too small left out', () => {
    const c = (url: string, side?: number, touch = false) => ({ url, side, touch });
    expect(
      urls(
        orderIcons([
          c('/unknown'),
          c('/16', 16),
          c('/32', 32),
          c('/64', 64),
          c('/512', 512),
          c('/any', Number.POSITIVE_INFINITY),
          c('/192', 192),
          c('/1024', 1024),
          c('/180', 180),
          c('/192', 96),
        ]),
      ),
    ).toEqual(['/192', '/180', '/64', '/any', '/512', '/1024', '/unknown']);
    // A touch icon with no sizes is taken as Apple's 180 px, one declared at 57 px is left out.
    expect(urls(orderIcons([c('/t57', 57, true), c('/t', undefined, true), c('/t152', 152, true)]))).toEqual([
      '/t',
      '/t152',
    ]);
  });

  it('reads a hostile home page of unclosed link tags in linear time', () => {
    const page = '<link'.repeat((128 * 1024) / 5);
    const started = performance.now();
    expect(iconLinks(page, 'https://example.com/')).toEqual([]);
    // Quadratic, this took over a second; linear, a few milliseconds.
    expect(performance.now() - started).toBeLessThan(250);
    expect(
      urls(
        iconLinks('<link rel="icon" href="/a.png"<link rel="icon" href="/b.png">', 'https://example.com/'),
      ),
    ).toEqual(['https://example.com/b.png']);
  });

  it('readPrefix keeps the first bytes and does not fail on a long body', async () => {
    const net = fakeOutbound();
    net.dns.set('long.example.com', ['93.184.216.34']);
    net.replies.set('https://long.example.com/', { status: 200, body: new Uint8Array(1000).fill(65) });
    const res = await guardedFetch(net.outbound, 'https://long.example.com/', {
      method: 'GET',
      headersTimeoutMs: 1000,
      timeoutMs: 1000,
    });
    expect((await res.readPrefix(10)).byteLength).toBe(10);
  });
});

describe('fetchDomainFavicon fallbacks', () => {
  // An ICO directory with one entry of `side` px this does not read (size 0): served as fetched.
  const icoOf = (side: number) =>
    new Uint8Array([0, 0, 1, 0, 1, 0, side, side, 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 22, 0, 0, 0]);
  const ICO = icoOf(64);
  const html = (body: string) => ({
    status: 200,
    headers: { 'content-type': 'text/html' },
    body: new TextEncoder().encode(body),
  });
  const setup = () => {
    const net = fakeOutbound();
    for (const h of ['a.example.com', 'www.a.example.com', 'twenty-icons.com'])
      net.dns.set(h, ['93.184.216.34']);
    const get = (url: string, accept: string) =>
      guardedFetch(net.outbound, url, {
        method: 'GET',
        headers: { Accept: accept },
        headersTimeoutMs: 1000,
        timeoutMs: 1000,
      });
    return { net, get };
  };

  it('finds the icon on the www host when the bare domain has nothing', async () => {
    const { net, get } = setup();
    net.replies.set('https://www.a.example.com/favicon.ico', { status: 200, body: PNG });
    const r = await fetchDomainFavicon(get, 'a.example.com');
    expect(r.kind).toBe('image');
    expect(net.requests.some((q) => q.url.toString() === 'https://www.a.example.com/favicon.ico')).toBe(true);
  });

  it('tries plain http when the site does not answer on https, and asks with the lenient guard', async () => {
    const { net } = setup();
    const lenientGet = (url: string, accept: string) =>
      guardedFetch(net.outbound, url, {
        method: 'GET',
        headers: { Accept: accept },
        headersTimeoutMs: 1000,
        timeoutMs: 1000,
        lenient: true,
      });
    net.replies.set('http://a.example.com/favicon.ico', { status: 200, body: PNG });
    expect((await fetchDomainFavicon(lenientGet, 'a.example.com')).kind).toBe('image');
    expect(net.requests.every((q) => q.insecureTls === true)).toBe(true);
  });

  it('falls back to the apple-touch-icon at the root when the page declares no icon', async () => {
    const { net, get } = setup();
    net.replies.set('https://a.example.com/', html('<html><head></head></html>'));
    net.replies.set('https://a.example.com/apple-touch-icon.png', { status: 200, body: PNG });
    expect((await fetchDomainFavicon(get, 'a.example.com')).kind).toBe('image');
  });

  it('reads an ICO and a linked icon of the home page', async () => {
    const { net, get } = setup();
    net.replies.set('https://a.example.com/favicon.ico', { status: 200, body: ICO });
    expect(await fetchDomainFavicon(get, 'a.example.com')).toMatchObject({
      kind: 'image',
      type: 'image/x-icon',
    });
    const second = setup();
    second.net.replies.set('https://a.example.com/', html('<link rel="icon" href="/i/x.png">'));
    second.net.replies.set('https://a.example.com/i/x.png', { status: 200, body: PNG });
    expect((await fetchDomainFavicon(second.get, 'a.example.com')).kind).toBe('image');
  });

  it('asks the icon service last, and only when a provider is given', async () => {
    const { net, get } = setup();
    for (const host of ['a.example.com', 'www.a.example.com'])
      for (const path of ['favicon.ico', '', 'apple-touch-icon.png'])
        net.replies.set(`https://${host}/${path}`, { status: 404 });
    net.replies.set('https://twenty-icons.com/a.example.com/64', { status: 200, body: PNG });
    expect(await fetchDomainFavicon(get, 'a.example.com')).toEqual({ kind: 'miss', reason: 'not-found' });
    expect(net.requests.some((q) => q.url.host === 'twenty-icons.com')).toBe(false);
    expect((await fetchDomainFavicon(get, 'a.example.com', 'https://twenty-icons.com')).kind).toBe('image');
  });

  it('refuses SVG, HTML soft 404 and a redirect to a private address; transient stays retryable', async () => {
    const { net, get } = setup();
    net.replies.set('https://a.example.com/favicon.ico', {
      status: 200,
      headers: { 'content-type': 'image/svg+xml' },
      body: new TextEncoder().encode('<svg onload="x"/>'),
    });
    net.replies.set('https://www.a.example.com/favicon.ico', {
      status: 302,
      headers: { location: 'https://10.0.0.1/favicon.ico' },
    });
    net.replies.set('https://a.example.com/', html('<p>soft 404</p>'));
    net.replies.set('https://a.example.com/apple-touch-icon.png', { status: 404 });
    net.replies.set('https://www.a.example.com/', html('<p>soft 404</p>'));
    net.replies.set('https://www.a.example.com/apple-touch-icon.png', { status: 404 });
    expect(await fetchDomainFavicon(get, 'a.example.com')).toEqual({ kind: 'miss', reason: 'not-found' });
    expect(net.requests.some((q) => q.url.hostname === '10.0.0.1')).toBe(false);
    net.replies.set('https://a.example.com/favicon.ico', { status: 503 });
    expect(await fetchDomainFavicon(get, 'a.example.com')).toEqual({ kind: 'miss', reason: 'transient' });
  });

  it('finds an icon link past 200 KB of inline CSS', async () => {
    const { net, get } = setup();
    const css = `<style>${'a{b:c}'.repeat(40_000)}</style>`;
    net.replies.set('https://a.example.com/', html(`<head>${css}<link rel="icon" href="/late.png"></head>`));
    net.replies.set('https://a.example.com/late.png', { status: 200, body: PNG });
    expect((await fetchDomainFavicon(get, 'a.example.com')).kind).toBe('image');
  });

  it('takes an icon from the web app manifest when the page links none', async () => {
    const { net, get } = setup();
    net.replies.set('https://a.example.com/', html('<link rel="manifest" href="/app/site.webmanifest">'));
    net.replies.set('https://a.example.com/app/site.webmanifest', {
      status: 200,
      headers: { 'content-type': 'application/manifest+json' },
      body: new TextEncoder().encode(
        JSON.stringify({
          icons: [
            { src: 'logo.svg', type: 'image/svg+xml', sizes: 'any' },
            { src: 'i-512.png', sizes: '512x512' },
            { src: 'i-192.png', sizes: '192x192' },
          ],
        }),
      ),
    });
    net.replies.set('https://a.example.com/app/i-192.png', { status: 200, body: PNG });
    expect((await fetchDomainFavicon(get, 'a.example.com')).kind).toBe('image');
    expect(net.requests.map((q) => q.url.pathname)).not.toContain('/app/logo.svg');
  });

  it('lists manifest icons with their sizes, leaving SVG, data: and monochrome out', () => {
    const json = JSON.stringify({
      icons: [
        { src: '/16.png', sizes: '16x16' },
        { src: '/512.png', sizes: '512x512' },
        { src: '/96.png', sizes: '96x96' },
        { src: '/m.png', sizes: '96x96', purpose: 'monochrome' },
        { src: 'data:image/png;base64,AA', sizes: '64x64' },
        { src: '/v.svg', sizes: 'any' },
        { src: '/r.png', sizes: 'any' },
      ],
    });
    const icons = manifestIcons(json, 'https://a.example.com/m.json');
    expect(icons.map((c) => [c.url, c.side])).toEqual([
      ['https://a.example.com/16.png', 16],
      ['https://a.example.com/512.png', 512],
      ['https://a.example.com/96.png', 96],
      ['https://a.example.com/r.png', Number.POSITIVE_INFINITY],
    ]);
    expect(urls(orderIcons(icons))).toEqual([
      'https://a.example.com/96.png',
      'https://a.example.com/r.png',
      'https://a.example.com/512.png',
    ]);
    expect(manifestIcons('not json', 'https://a.example.com/')).toEqual([]);
  });

  it('prefers the declared touch icon, then the root one, then sized links and manifest, favicon.ico last', async () => {
    const { net, get } = setup();
    net.replies.set(
      'https://a.example.com/',
      html(
        '<link rel="icon" sizes="16x16" href="/16.png"><link rel="icon" sizes="96x96" href="/96.png">' +
          '<link rel="icon" href="/fav.svg"><link rel="apple-touch-icon" sizes="152x152" href="/t152.png">' +
          '<link rel="manifest" href="/m.json">',
      ),
    );
    net.replies.set('https://a.example.com/m.json', {
      status: 200,
      body: new TextEncoder().encode(JSON.stringify({ icons: [{ src: '/192.png', sizes: '192x192' }] })),
    });
    for (const path of ['t152.png', 'apple-touch-icon.png', '192.png', '96.png', 'favicon.ico'])
      net.replies.set(`https://a.example.com/${path}`, { status: 200, body: pngOfSide(128) });
    const asked = () => net.requests.map((q) => q.url.pathname);

    expect((await fetchDomainFavicon(get, 'a.example.com')).kind).toBe('image');
    expect(asked()).toEqual(['/', '/t152.png']);

    for (const path of ['t152.png', 'apple-touch-icon.png'])
      net.replies.set(`https://a.example.com/${path}`, { status: 404 });
    net.requests.length = 0;
    expect((await fetchDomainFavicon(get, 'a.example.com')).kind).toBe('image');
    // The manifest's 192 px beats the page's 96 px; 16 px and SVG are never asked.
    expect(asked()).toEqual(['/', '/t152.png', '/apple-touch-icon.png', '/m.json', '/192.png']);

    for (const path of ['192.png', '96.png'])
      net.replies.set(`https://a.example.com/${path}`, { status: 404 });
    net.requests.length = 0;
    expect((await fetchDomainFavicon(get, 'a.example.com')).kind).toBe('image');
    expect(asked()).toEqual([
      '/',
      '/t152.png',
      '/apple-touch-icon.png',
      '/m.json',
      '/192.png',
      '/96.png',
      '/favicon.ico',
    ]);
  });

  it('refuses an icon smaller than 64 px, or of no readable size, whatever its sizes say', async () => {
    const { net, get } = setup();
    net.replies.set('https://a.example.com/', html('<link rel="icon" sizes="128x128" href="/liar.png">'));
    net.replies.set('https://a.example.com/liar.png', { status: 200, body: pngOfSide(32) });
    net.replies.set('https://a.example.com/apple-touch-icon.png', { status: 200, body: TINY_HEADER });
    net.replies.set('https://a.example.com/favicon.ico', { status: 200, body: icoOf(16) });
    net.replies.set('https://www.a.example.com/', { status: 404 });
    net.replies.set('https://www.a.example.com/apple-touch-icon.png', { status: 404 });
    net.replies.set('https://www.a.example.com/favicon.ico', { status: 200, body: pngOfSide(63) });
    expect(await fetchDomainFavicon(get, 'a.example.com')).toEqual({ kind: 'miss', reason: 'not-found' });
    // Nor one whose header announces a canvas no icon has.
    net.replies.set('https://a.example.com/liar.png', { status: 200, body: pngOfSide(60000) });
    expect(await fetchDomainFavicon(get, 'a.example.com')).toEqual({ kind: 'miss', reason: 'not-found' });
    net.replies.set('https://a.example.com/liar.png', { status: 200, body: pngOfSide(FAVICON_MAX_SIDE + 1) });
    expect(await fetchDomainFavicon(get, 'a.example.com')).toEqual({ kind: 'miss', reason: 'not-found' });
    // 64 px is enough, and an ICO is read by its largest entry.
    net.replies.set('https://a.example.com/favicon.ico', { status: 200, body: icoOf(64) });
    expect(await fetchDomainFavicon(get, 'a.example.com')).toMatchObject({
      kind: 'image',
      type: 'image/x-icon',
    });
  });

  it('drops a cached icon smaller than 64 px so it is fetched again', () => {
    const cache = new FaviconCache(() => 0);
    cache.set('old.ch', { kind: 'image', bytes: pngOfSide(16), type: 'image/png' });
    cache.set('new.ch', { kind: 'image', bytes: pngOfSide(64), type: 'image/png' });
    expect(cache.get('old.ch')).toBeNull();
    expect(cache.read('old.ch', 'u1')).toBeNull();
    expect(cache.get('new.ch')?.kind).toBe('image');
  });

  it('does not retry over http a host that answered on https, and still tries www', async () => {
    const { net } = setup();
    const get = (url: string, accept: string) =>
      guardedFetch(net.outbound, url, {
        method: 'GET',
        headers: { Accept: accept },
        headersTimeoutMs: 1000,
        timeoutMs: 1000,
        lenient: true,
      });
    net.replies.set('https://a.example.com/favicon.ico', { status: 404 });
    net.replies.set('https://a.example.com/', { status: 503 });
    net.replies.set('https://a.example.com/apple-touch-icon.png', { status: 404 });
    net.replies.set('https://www.a.example.com/favicon.ico', { status: 200, body: PNG });
    expect((await fetchDomainFavicon(get, 'a.example.com')).kind).toBe('image');
    expect(net.requests.some((q) => q.url.protocol === 'http:')).toBe(false);
  });

  it('asks a URL a redirect already reached only once', async () => {
    const { net, get } = setup();
    for (const path of ['favicon.ico', '', 'apple-touch-icon.png'])
      net.replies.set(`https://a.example.com/${path}`, {
        status: 301,
        headers: { location: `https://www.a.example.com/${path}` },
      });
    for (const path of ['favicon.ico', '', 'apple-touch-icon.png'])
      net.replies.set(`https://www.a.example.com/${path}`, { status: 403 });
    expect(await fetchDomainFavicon(get, 'a.example.com')).toEqual({ kind: 'miss', reason: 'not-found' });
    const www = net.requests.filter((q) => q.url.hostname === 'www.a.example.com');
    expect(www).toHaveLength(3);
  });

  it('reads the provider from the environment: none unless an https:// URL is set', () => {
    expect(faviconProviderFrom({})).toBeUndefined();
    expect(faviconProviderFrom({ PLIMAIL_FAVICON_PROVIDER: '' })).toBeUndefined();
    expect(faviconProviderFrom({ PLIMAIL_FAVICON_PROVIDER: '  ' })).toBeUndefined();
    expect(faviconProviderFrom({ PLIMAIL_FAVICON_PROVIDER: 'OFF' })).toBeUndefined();
    expect(faviconProviderFrom({ PLIMAIL_FAVICON_PROVIDER: 'off' })).toBeUndefined();
    expect(faviconProviderFrom({ PLIMAIL_FAVICON_PROVIDER: 'http://x.test' })).toBeUndefined();
    expect(faviconProviderFrom({ PLIMAIL_FAVICON_PROVIDER: 'https://icons.test' })).toBe(
      'https://icons.test',
    );
    expect(faviconProviderFrom({ PLIMAIL_FAVICON_PROVIDER: ' https://twenty-icons.com ' })).toBe(
      'https://twenty-icons.com',
    );
  });
});
