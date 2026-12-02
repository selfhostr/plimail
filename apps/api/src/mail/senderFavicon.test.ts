import { describe, expect, it } from 'vitest';
import { fakeOutbound } from './fakeOutbound.ts';
import { guardedFetch } from './outbound.ts';
import { iconLinks, normalizeSenderDomain, registrableDomain } from './senderFavicon.ts';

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

  it('lists raster https icon links, sized near 32 px first, touch icons last, SVG and data: out', () => {
    const page = `<link rel="apple-touch-icon" href="/touch.png">
      <LINK REL="icon" sizes="192x192" href="/big.png"><link rel=icon sizes=32x32 href='//cdn.example.com/32.png'>
      <link rel="icon" href="data:image/png;base64,AAAA"><link rel="icon" href="/v.svg">
      <link rel="icon" type="image/svg+xml" href="/v"><link rel="icon" href="http://plain.example.com/x.png">
      <link rel="stylesheet" href="/s.css">`;
    expect(iconLinks(page, 'https://www.example.com/home')).toEqual([
      'https://cdn.example.com/32.png',
      'https://www.example.com/big.png',
      'https://www.example.com/touch.png',
    ]);
  });

  it('reads a hostile home page of unclosed link tags in linear time', () => {
    const page = '<link'.repeat((128 * 1024) / 5);
    const started = performance.now();
    expect(iconLinks(page, 'https://example.com/')).toEqual([]);
    // Quadratic, this took over a second; linear, a few milliseconds.
    expect(performance.now() - started).toBeLessThan(250);
    expect(
      iconLinks('<link rel="icon" href="/a.png"<link rel="icon" href="/b.png">', 'https://example.com/'),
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
