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

describe('signed links', () => {
  const signed = [
    // Laravel signed route
    'https://app.example/unsubscribe/7?expires=1767225600&utm_source=mail&signature=4b1c9e',
    // S3 presigned (SigV4)
    'https://bucket.s3.amazonaws.com/f.pdf?utm_campaign=x&X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AK%2F20261216&X-Amz-Expires=3600&X-Amz-Signature=abc123',
    // S3 presigned (SigV2)
    'https://bucket.s3.amazonaws.com/f.pdf?AWSAccessKeyId=AK&Expires=1767225600&Signature=abc%3D&utm_medium=email',
    // CloudFront signed URL
    'https://d1.cloudfront.net/v.mp4?utm_source=n&Expires=1767225600&Signature=abc~&Key-Pair-Id=K2JCJMDEHXQW5F',
    // CloudFront custom policy
    'https://d1.cloudfront.net/v.mp4?Policy=eyJ9&Signature=abc&Key-Pair-Id=K2&gclid=1',
    // GCS signed URL (V4)
    'https://storage.googleapis.com/b/o?X-Goog-Algorithm=GOOG4-RSA-SHA256&X-Goog-Credential=sa%40p&X-Goog-Signature=0a1b&utm_source=x',
    // Generic sig, token and hmac parameters, any case
    'https://a.example/d?utm_source=x&SIG=1',
    'https://a.example/d?token=t&fbclid=2',
    'https://a.example/d?mc_eid=1&Hmac=f',
    'https://a.example/d?utm_term=1&x%2Damz%2Dsignature=s',
  ];

  it('never strips anything from a link whose query carries a signature parameter', () => {
    for (const href of signed) expect(withoutTrackingParams(href)).toBeNull();
  });

  it('leaves signed links untouched and does not count them', () => {
    const html = signed.map((href) => `<a href="${href.replace(/&/g, '&amp;')}">x</a>`).join('');
    const stats: { links?: number } = {};
    expect(stripTrackingLinks(html, stats)).toBe(html);
    expect(stats.links).toBe(0);
  });

  it('only looks at the query: a fragment or a value named like a signature does not count', () => {
    expect(withoutTrackingParams('https://a.example/p?utm_source=1&id=2#signature=x')).toBe(
      'https://a.example/p?id=2#signature=x',
    );
    expect(withoutTrackingParams('https://a.example/p?utm_source=signature&q=token')).toBe(
      'https://a.example/p?q=token',
    );
    expect(withoutTrackingParams('https://a.example/p?signatures=1&utm_source=x')).toBe(
      'https://a.example/p?signatures=1',
    );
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
