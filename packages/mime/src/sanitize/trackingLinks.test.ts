import { describe, expect, it } from 'vitest';
import { sanitizeEmail } from './email.ts';
import { trackerImageCount } from './remoteImages.ts';
import { stripTrackingLinks, withoutTrackingParams } from './trackingLinks.ts';

const NEWSLETTER = `<html><head><style>.btn{color:#fff}</style></head><body>
<table width="600"><tr><td>
<a href="https://shop.example/sale?utm_source=newsletter&utm_medium=email&utm_campaign=winter&id=42#top"><img src="https://cdn.example/hero.jpg" width="600" height="300" alt="Sale"></a>
<p>Read <a href="https://blog.example/post?mc_cid=abc&amp;mc_eid=def">the post</a> or
<a href="https://blog.example/plain">this one</a>, <a href="mailto:hi@example.test?subject=utm_source">write</a>.</p>
<a class="btn" href="https://shop.example/cart?_hsenc=p2AN&_hsmi=12&fbclid=IwAR0&gclid=Cj0">Cart</a>
<img src="https://list.example/track/open.php?u=1&id=2" alt="">
<img src="https://px.example/o.gif" width="1" height="1" style="display:none">
<img src="https://px.example/o.gif" width="1" height="1">
</td></tr></table></body></html>`;

describe('withoutTrackingParams', () => {
  it('drops tracking parameters and keeps the rest as written', () => {
    expect(withoutTrackingParams('https://a.example/p?utm_source=x&id=1&UTM_Medium=y#f')).toBe(
      'https://a.example/p?id=1#f',
    );
    expect(withoutTrackingParams('https://a.example/p?gclid=1&fbclid=2')).toBe('https://a.example/p');
    expect(withoutTrackingParams('https://a.example/p?q=a%20b&mkt_tok=Z&x=%41')).toBe(
      'https://a.example/p?q=a%20b&x=%41',
    );
    expect(withoutTrackingParams('https://a.example/p?utm%5Fsource=1&k')).toBe('https://a.example/p?k');
  });

  it('leaves links without tracking parameters, and non-http links, alone', () => {
    expect(withoutTrackingParams('https://a.example/p?id=1&utm=2&source=3')).toBeNull();
    expect(withoutTrackingParams('https://a.example/p#utm_source=1')).toBeNull();
    expect(withoutTrackingParams('mailto:a@example.test?utm_source=1')).toBeNull();
    expect(withoutTrackingParams('https://a.example/p')).toBeNull();
  });
});

describe('stripTrackingLinks', () => {
  it('cleans a newsletter and counts the links it changed', () => {
    const stored = sanitizeEmail(NEWSLETTER, { onWarning: () => {} });
    const stats: { links?: number } = {};
    const out = stripTrackingLinks(stored, stats);
    expect(stats.links).toBe(3);
    expect(out).toContain('href="https://shop.example/sale?id=42#top"');
    expect(out).toContain('href="https://blog.example/post"');
    expect(out).toContain('href="https://shop.example/cart"');
    expect(out).toContain('href="https://blog.example/plain"');
    expect(out).toContain('href="mailto:hi@example.test?subject=utm_source"');
    expect(out).not.toMatch(/utm_(?:medium|campaign)|mc_eid|_hsenc|fbclid|gclid/);
    // Images are not links: their URLs stay for the image passes.
    expect(out).toContain('https://list.example/track/open.php?u=1&amp;id=2');
    // Only href values change.
    expect(out.replace(/href="[^"]*"/g, '')).toBe(stored.replace(/href="[^"]*"/g, ''));
    // The same newsletter holds two distinct tracking images (the 1x1 one twice).
    expect(trackerImageCount(out)).toBe(2);
  });

  it('keeps the entities of what it writes and changes nothing else', () => {
    const html =
      '<a title="t" href="https://a.example/?a=1&amp;b=&quot;x&quot;&amp;utm_term=z" rel="noopener">x</a>';
    expect(stripTrackingLinks(html)).toBe(
      '<a title="t" href="https://a.example/?a=1&amp;b=&quot;x&quot;" rel="noopener">x</a>',
    );
    const stats: { links?: number } = {};
    const clean = '<a href="https://a.example/?a=1">x</a><img src="https://a.example/?utm_source=1">';
    expect(stripTrackingLinks(clean, stats)).toBe(clean);
    expect(stats.links).toBe(0);
    expect(stripTrackingLinks('', stats)).toBe('');
  });
});
