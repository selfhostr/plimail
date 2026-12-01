import { describe, expect, it } from 'vitest';
import {
  blockedImagePlaceholder,
  blockRemoteImages,
  hasRemoteImages,
  isTrackingUrl,
  mapSrcset,
  proxyRemoteImages,
  remoteImageRefs,
  TRACKER_REPLACEMENT,
} from './remoteImages.ts';

function fastestMs(fn: () => void): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 3; i += 1) {
    const start = performance.now();
    fn();
    best = Math.min(best, performance.now() - start);
  }
  return best;
}

// Linear code takes about 4x as long on 4x the input; quadratic code about 16x (noise can push
// linear past 9, hence 12). Comparing the
// two sizes keeps the check meaningful on a loaded machine, where absolute times are not.
function growth(build: (n: number) => string, run: (html: string) => unknown): number {
  const small = build(10000);
  const large = build(40000);
  run(small);
  return (
    fastestMs(() => run(large)) /
    Math.max(
      fastestMs(() => run(small)),
      1,
    )
  );
}

describe('blockRemoteImages', () => {
  it('turns a remote <img> into the placeholder the frontend recognizes, sized like the image', () => {
    expect(blockRemoteImages('<img src="https://a.example/i.png" width="300" height="80" />')).toBe(
      `<img src="${blockedImagePlaceholder(300, 80)}" width="300" height="80" />`,
    );
    expect(blockRemoteImages('<img src="//a.example/i.png">')).toBe(
      `<img src="${blockedImagePlaceholder(600, 200)}">`,
    );
    // utils/darkImages.js matches this exact SVG.
    expect(decodeURIComponent(blockedImagePlaceholder(1, 2).slice('data:image/svg+xml,'.length))).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="2"><rect width="100%" height="100%" fill="#e8e8e8"/></svg>',
    );
  });

  it('removes a srcset with any remote candidate, and blanks a remote background', () => {
    expect(blockRemoteImages('<img src="cid:a" srcset="cid:b 1x, https://a.example/c.png 2x" alt="x">')).toBe(
      '<img src="cid:a" alt="x">',
    );
    expect(blockRemoteImages('<img srcset="data:image/png;base64,AA 1x">')).toBe(
      '<img srcset="data:image/png;base64,AA 1x">',
    );
    expect(blockRemoteImages('<td background="https://a.example/bg.png">x</td>')).toBe(
      '<td background="">x</td>',
    );
  });

  it('makes remote CSS inert, inline (read decoded) and in <style>', () => {
    expect(
      blockRemoteImages(
        '<div style="background:url(&quot;https://a.example/q.png&quot;);font-family:&quot;A&lt;B&gt;&quot;">x</div>',
      ),
    ).toBe('<div style="background:url(data:,);font-family:&quot;A&lt;B&gt;&quot;">x</div>');
    expect(blockRemoteImages('<div style=\'background:url("https://a.example/s.png")\'>x</div>')).toBe(
      '<div style="background:url(data:,)">x</div>',
    );
    expect(
      blockRemoteImages(
        '<style>@import url(//f.example/a.css);.h{background:url( "https://a.example/a.png" )}.s{b:image-set("https://a.example/1.png" 1x, url(//a.example/2.png) 2x)}</style>',
      ),
    ).toBe('<style>.h{background:url(data:,)}.s{b:image-set("data:," 1x, url(data:,) 2x)}</style>');
  });

  it('leaves local and relative references, and markup with nothing remote, byte for byte', () => {
    const html =
      '<img src="cid:a"><img src="data:image/png;base64,AA"><div style="background:url(/l.png)">x</div><style>.a{}</style>';
    expect(blockRemoteImages(html)).toBe(html);
    expect(hasRemoteImages(html)).toBe(false);
    expect(hasRemoteImages('<p style="background:url(https://a.example/x.png)">x</p>')).toBe(true);
  });

  it('stays linear on hostile CSS', () => {
    for (const css of [
      'a{background:url(//x',
      'a{background:url("//x',
      'a{b:image-set("//x" ',
      'a{b:image-set(',
      '@import url("//x ',
    ]) {
      expect(
        growth((n) => `<style>${css.repeat(n)}</style>`, blockRemoteImages),
        css,
      ).toBeLessThan(12);
    }
  });
});

describe('proxyRemoteImages', () => {
  const toProxy = (raw: string, width: number | null) =>
    `/api/mail/messages/m1/image?u=${encodeURIComponent(raw)}${width ? `&w=${width}` : ''}`;
  const restore = (html: string) =>
    html.replace(
      /\/api\/mail\/messages\/m1\/image\?u=([A-Za-z0-9%._~'()*!-]*)(?:&(?:amp;)?w=\d+)?/g,
      (_m, u: string) => decodeURIComponent(u),
    );

  it.each([
    '<img src="https://img.example/a.png?x=1&amp;y=2" width="10">',
    '<img src=" //img.example/p.gif">',
    '<img srcset="https://img.example/c/w_100,h_50/a.png 1x,https://img.example/c/w_200,h_100/a.png 2x">',
    '<table background="https://img.example/bg.png"><tr><td>x</td></tr></table>',
    '<div style="background-image:url(&quot;https://img.example/h.png?a=1&amp;b=2&quot;);color:#222">x</div>',
    '<div style="background-image:image-set(&quot;https://img.example/1.png&quot; 1x, url(https://img.example/2.png) 2x)">x</div>',
    '<style>.h{background:url( "https://img.example/st.png" )}.k{background:url(//img.example/k.png)}</style>',
  ])('routes %s through the proxy, restorably', (html) => {
    const proxied = proxyRemoteImages(html, toProxy);
    expect(proxied).not.toMatch(/(?:https?:)?\/\/img\.example/);
    expect(restore(proxied)).toBe(html);
    expect(blockRemoteImages(proxied)).toBe(proxied);
  });

  it('passes the widest width the email shows an image at', () => {
    const seen: [string, number | null][] = [];
    proxyRemoteImages(
      '<img src="https://a.example/i.png" width="100"><img src="https://a.example/i.png" style="width:250px"><td background="https://a.example/b.png"></td>',
      (raw, width) => {
        seen.push([raw, width]);
        return 'p';
      },
    );
    expect(seen).toEqual([
      ['https://a.example/i.png', 250],
      ['https://a.example/i.png', 250],
      ['https://a.example/b.png', null],
    ]);
  });

  it('never loads open-tracking images, and counts them once each', () => {
    const stats: { trackers?: number } = {};
    const out = proxyRemoteImages(
      '<img src="https://t.example/o.gif" width="1" height="1" alt=""><img src="https://t.example/x.png" style="width:1px;height:1px"><img src="https://l.example/track/open.php?u=1"><td background="https://l.example/track/open.php?u=1"></td><img src="https://a.example/logo.png" width="1" style="max-width:600px">',
      () => 'P',
      stats,
    );
    expect(out).toBe(
      `<img src="${TRACKER_REPLACEMENT}" width="1" height="1" alt=""><img src="${TRACKER_REPLACEMENT}" style="width:1px;height:1px"><img src="${TRACKER_REPLACEMENT}"><td background="${TRACKER_REPLACEMENT}"></td><img src="P" width="1" style="max-width:600px">`,
    );
    expect(stats.trackers).toBe(3);
  });

  it('leaves remote @imports to the frame CSP and stays linear on hostile CSS', () => {
    const html = '<style>@import url(https://fonts.example/a.css); p{}</style>';
    expect(proxyRemoteImages(html, toProxy)).toBe(html);
    expect(
      growth(
        (n) => `<style>${'a{b:image-set("//x" '.repeat(n)}</style>`,
        (html) => proxyRemoteImages(html, toProxy),
      ),
    ).toBeLessThan(12);
  });
});

describe('remoteImageRefs', () => {
  it('maps each reference as written to what it loads, leaving out local images and trackers', () => {
    const refs = remoteImageRefs(
      '<img src="https://a.example/x.png?a=1&amp;b=2"><img src="//a.example/p.png"><img src="cid:c"><img src="/rel.png"><img src="https://t.example/pixel.gif">',
    );
    expect([...refs]).toEqual([
      ['https://a.example/x.png?a=1&amp;b=2', 'https://a.example/x.png?a=1&b=2'],
      ['//a.example/p.png', 'https://a.example/p.png'],
    ]);
  });
});

describe('mapSrcset', () => {
  it('splits candidates as the browser does: commas inside a URL belong to it', () => {
    const urls: string[] = [];
    const out = mapSrcset('a,b.png 1x, data:image/png;base64,A,B 2x,c.png,, d.png 100w', (u) => {
      urls.push(u);
      return u.toUpperCase();
    });
    expect(urls).toEqual(['a,b.png', 'data:image/png;base64,A,B', 'c.png', 'd.png']);
    expect(out).toBe('A,B.PNG 1x, DATA:IMAGE/PNG;BASE64,A,B 2x,C.PNG,, D.PNG 100w');
  });
});

describe('isTrackingUrl', () => {
  it.each([
    'https://u1.ct.sendgrid.net/wf/open?upn=u001.abc',
    'https://x.us1.list-manage.com/track/open.php?u=a',
    'https://cl.s7.exct.net/open.aspx?ffcb10',
    'https://starlink.com/api/notifications/v1/open/DF8D8553B0A567BDE3C5',
    'https://mail.example.com/e/opened/abc',
    'https://track.example.com/pixel.gif?id=1',
    'https://news.example.com/beacon.png',
    'https://email.example.com/o/eJwtjEEOgjAQRe_SNQtaKC0rL2IIGWBATEunNBQBBLlZv',
    'https://abc.r.us-east-1.awstrack.me/I0/0100018f3b2a1c4d-6b9d8e7f-1234',
    'https://click.redditmail.com/CI0/010001a13672dde1-525efc1a-afc7-4069',
    'https://x.example/open/open.gif',
  ])('recognizes %s', (url) => {
    expect(isTrackingUrl(url)).toBe(true);
  });

  it.each([
    'https://cdn.example.com/open/images/logo.png',
    'https://cdn.example.com/opendata/chart.png',
    'https://cdn.example.com/o/logo.png',
    'https://cdn.example.com/e/o/short',
    'https://cdn.shop.example/products/open/hero-banner',
    'https://firebasestorage.googleapis.com/v0/b/app.appspot.com/o/newsletterHeader2024?alt=media',
    'not a url',
  ])('leaves %s alone', (url) => {
    expect(isTrackingUrl(url)).toBe(false);
  });
});
