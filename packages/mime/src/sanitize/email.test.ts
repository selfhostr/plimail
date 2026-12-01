import { describe, expect, it, vi } from 'vitest';
import { normalizeHref, sanitizeEmail, stripEmailHead } from './email.ts';

const quiet = { onWarning: () => {} };
const clean = (html: string) => sanitizeEmail(html, quiet);

function fastestMs(fn: () => void, runs = 2): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < runs; i += 1) {
    const start = performance.now();
    fn();
    best = Math.min(best, performance.now() - start);
  }
  return best;
}

describe('script never survives', () => {
  it('drops script elements with their text, and every on* handler', () => {
    const out = clean(
      '<p onclick="a()">hi<script>alert(1)</script></p><img src="cid:x" onerror="b()"><body onload=c()>',
    );
    expect(out).not.toMatch(/script|alert|onclick|onerror|onload/i);
    expect(out).toContain('<p>hi</p>');
  });

  it('drops embedding, form and document-level elements', () => {
    const out = clean(
      '<iframe src="https://e.example"></iframe><object data="x"></object><embed src="x"><form action="https://e.example"><input name="p"><button>Go</button></form><meta http-equiv="refresh" content="0;url=https://e.example"><base href="https://e.example/"><link rel="stylesheet" href="https://e.example/a.css"><p>ok</p>',
    );
    expect(out).toBe('Go<p>ok</p>');
  });

  it('drops javascript:, vbscript:, data: and relative hrefs but keeps the link text', () => {
    for (const href of [
      'javascript:alert(1)',
      ' JaVaScRiPt:alert(1)',
      'jav&#x09;ascript:alert(1)',
      'vbscript:x',
      'data:text/html,x',
      '/root',
      './page.html',
      '?q=1',
      '#top',
      '',
    ]) {
      expect(clean(`<a href="${href}">t</a>`), href).toBe('<a rel="noopener noreferrer">t</a>');
    }
  });

  it('keeps <style> text from closing its element early once CSS is removed from it', () => {
    const out = clean(
      '<style>p{color:red}</filter:invert(1);style><a href="javascript:alert(1)">x</a></style><p>after</p>',
    );
    expect(out).toMatch(/^<style>[\s\S]*<\\\/style[\s\S]*<\/style><p>after<\/p>$/);
    expect(out.replace(/<style>[\s\S]*<\/style>/, '')).toBe('<p>after</p>');
  });

  it('renames script-capable CSS, inline and in <style>', () => {
    const out = clean(
      '<div style="width:expression(alert(1));background:url(javascript:alert(2))">a</div><style>.x{behavior:url(a.htc);-moz-binding:url(b.xml)}</style>',
    );
    expect(out).not.toMatch(/expression\(|javascript:|behavior:|-moz-binding/i);
  });
});

describe('links', () => {
  it.each([
    ['https://a.example/x', 'https://a.example/x'],
    ['http://a.example/x', 'https://a.example/x'],
    ['//a.example/x', 'https://a.example/x'],
    ['benchmade.com', 'https://benchmade.com'],
    ['www.example.com/path', 'https://www.example.com/path'],
    ['mailto:a@example.com', 'mailto:a@example.com'],
    ['cid:part1', 'cid:part1'],
    ['tel:+4100', 'tel:+4100'],
    ['/relative', null],
    ['#frag', null],
    ['javascript:alert(1)', null],
    ['localhost', null],
  ])('normalizeHref(%s)', (href, expected) => {
    expect(normalizeHref(href)).toBe(expected);
  });

  it('always sets rel and keeps target as written', () => {
    expect(clean('<a href="https://a.example/" target="_top" rel="opener">x</a>')).toBe(
      '<a href="https://a.example/" target="_top" rel="noopener noreferrer">x</a>',
    );
  });
});

describe('images', () => {
  it('upgrades http, loads remote images lazily and decodes all asynchronously', () => {
    expect(clean('<img src="http://a.example/i.png" srcset="http://a.example/i2.png 2x">')).toBe(
      '<img src="https://a.example/i.png" srcset="https://a.example/i2.png 2x" loading="lazy" decoding="async" />',
    );
    expect(clean('<img src="cid:logo">')).toBe('<img src="cid:logo" decoding="async" />');
    expect(clean('<img src="data:image/png;base64,AAAA">')).toBe(
      '<img src="data:image/png;base64,AAAA" decoding="async" />',
    );
  });

  it('reads an image URL as the browser does, so blocking can see it', () => {
    expect(clean('<img src="ht&#x0A;tps://e.example/a.gif">')).toContain('src="https://e.example/a.gif"');
    expect(clean('<img src=" &#x09;https://e.example/b.gif">')).toContain('src="https://e.example/b.gif"');
  });

  it('unwraps eBay imageser to the image it wraps', () => {
    const out = clean(
      '<img src="https://svcs.ebay.com/imageser/v1?imageUrl=https%3A%2F%2Fi.ebayimg.com%2Fa.jpg&amp;w=1">',
    );
    expect(out).toContain('src="https://i.ebayimg.com/a.jpg"');
  });

  it('keeps a base64 raster background on tables only, and drops any other data: background', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    expect(clean(`<table background="${png}"><tr><td background="${png}">x</td></tr></table>`)).toBe(
      `<table background="${png}"><tbody><tr><td background="${png}">x</td></tr></tbody></table>`,
    );
    for (const value of [
      'data:image/svg+xml;base64,PHN2Zz4=',
      'data:text/html;base64,PA==',
      'data:image/png,<svg onload=alert(1)>',
      'javascript:alert(1)',
    ]) {
      expect(clean(`<table background='${value}'><tr><td>x</td></tr></table>`), value).not.toContain(
        'background=',
      );
    }
    expect(clean(`<div background="${png}">x</div>`)).toBe('<div>x</div>');
    expect(clean('<table><tr><td background="http://a.example/bg.jpg">x</td></tr></table>')).toContain(
      'background="https://a.example/bg.jpg"',
    );
  });
});

describe('CSS', () => {
  it('upgrades http in inline url()', () => {
    expect(clean('<div style="background:url(\'http://a.example/b.png\')">x</div>')).toContain(
      "url('https://a.example/b.png')",
    );
  });

  it('empties http(s) url() and drops remote @import in <style>, keeping data:, cid: and relative ones', () => {
    const out = clean(
      '<style>@import "https://e.example/a.css";@import url(//e.example/b.css);.a{background:url( "https://e.example/a.png" )}.b{background:url(cid:x)}.c{background:url(data:image/png;base64,AA)}</style>',
    );
    expect(out).toBe(
      '<style>.a{background:url()}.b{background:url(cid:x)}.c{background:url(data:image/png;base64,AA)}</style>',
    );
  });

  it('stays linear on <style> text crafted against each pass', () => {
    const n = 20000;
    for (const css of [
      'a{background:url(https://x'.repeat(n),
      'a{background:url("https://x)'.repeat(n),
      '@media (prefers-color-scheme: dark){'.repeat(n),
      '[data-ogsc'.repeat(n),
      'a{filter:invert('.repeat(n),
      '@import "'.repeat(n),
    ]) {
      expect(fastestMs(() => clean(`<style>${css}</style>`))).toBeLessThan(6000);
    }
  });
});

describe('the HTML5 rebuild', () => {
  it('does not let a stray </td> close a cell of the outer table', () => {
    const out = clean(
      '<table><tr><td>outer<table><tr><td>inner</td></tr></table></td></td><td>second</td></tr></table>',
    );
    expect(out).toContain('<td>second</td></tr></tbody></table>');
    expect(out.indexOf('second')).toBeGreaterThan(out.lastIndexOf('inner'));
  });

  it('keeps the body when </head> comes after </body>', () => {
    expect(clean('<html><head><title>T</title></head><body><p>kept</p></body></head></html>')).toBe(
      '<p>kept</p>',
    );
  });

  it('never shows a <title>, even one inside the body', () => {
    expect(
      clean('<p>FYI</p><html><head><title>Inner</title></head><body><p>b</p></body></html>'),
    ).not.toContain('Inner');
  });

  it('still sanitizes markup nested past the depth cap, and says so', () => {
    const onWarning = vi.fn();
    const out = sanitizeEmail(`${'<div>'.repeat(600)}<img src=x onerror=alert(1)>${'</div>'.repeat(600)}`, {
      onWarning,
    });
    expect(onWarning).toHaveBeenCalledOnce();
    expect(out).not.toContain('onerror');
  });

  it('gives up within budget on markup that re-creates formatting elements without end', () => {
    const onWarning = vi.fn();
    const html = Array.from({ length: 1000 }, (_, i) => `<b c=${i}>`).join('') + '<p>x'.repeat(5000);
    expect(fastestMs(() => sanitizeEmail(html, { onWarning }), 1)).toBeLessThan(12000);
    expect(onWarning).toHaveBeenCalled();
  });

  it('stays fast on a tag with tens of thousands of attributes', () => {
    const html = `<p ${Array.from({ length: 20000 }, (_, i) => `a${i}`).join(' ')}>x</p>`;
    expect(fastestMs(() => clean(html))).toBeLessThan(6000);
  });
});

describe('stripEmailHead', () => {
  it('drops the head and its text, keeps its styles, minus Outlook-only ones', () => {
    const out = stripEmailHead(
      '<html><head><title>İİİ Doc</title><!--[if gte mso 9]><style>.mso{}</style><![endif]--><!--[if !mso]><!--><style>.web{}</style><!--<![endif]--><style>.k{}</style></head><body>x</body></html>',
    );
    expect(out).toBe('<html><style>.web{}</style><style>.k{}</style><body>x</body></html>');
  });

  it('leaves HTML without a head as it is', () => {
    expect(stripEmailHead('<p>x</p>')).toBe('<p>x</p>');
  });
});

describe('draft mode', () => {
  it('keeps only the signature marker on a div, and no <style>', () => {
    const html =
      '<div data-mailflow-signature="1" onclick="x()"><p>Thanks</p><style>body button{display:none}</style></div><span data-mailflow-signature="1">q</span>';
    expect(sanitizeEmail(html, { ...quiet, preserveDraftSignature: true })).toBe(
      '<div data-mailflow-signature="1"><p>Thanks</p></div><span>q</span>',
    );
    expect(clean(html)).not.toContain('data-mailflow-signature');
    expect(clean(html)).toContain('<style>body button{display:none}</style>');
  });
});
