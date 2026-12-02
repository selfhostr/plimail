// Remote images spelled the way a browser still reads as remote: CSS escapes and comments, a
// url( closed by the end of the text, `\` for `/` in http(s) URLs, mixed-case or slashless
// schemes, character references. Blocked, they must load nothing; proxied, everything goes
// through the proxy. Explicit cases first, then generated ones (fast-check).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { cpuMs } from '../../test/cpuTime.ts';
import { rewriteEscapedCssUrls } from './cssTokens.ts';
import { sanitizeEmail } from './email.ts';
import { blockRemoteImages, hasRemoteImages, proxyRemoteImages, remoteImageRefs } from './remoteImages.ts';
import { remoteUrl } from './remoteUrl.ts';

const HOST = 'evil.example';
const store = (html: string) => sanitizeEmail(html, { onWarning: () => {} });
const PROXY = /\/api\/mail\/messages\/m1\/image\?u=[A-Za-z0-9%._~'()*!-]*/g;
// As apps/api builds it: a lone surrogate becomes U+FFFD first (encodeURIComponent throws on one).
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const toProxy = (raw: string) =>
  `/api/mail/messages/m1/image?u=${encodeURIComponent(raw.replace(LONE_SURROGATE, '\uFFFD'))}`;

// What the reader's browser would fetch from the sender: the stored body, served blocked or
// proxied, must not name the host outside a proxy URL.
function leaks(html: string): string[] {
  const stored = store(html);
  const found: string[] = [];
  if (blockRemoteImages(stored).toLowerCase().includes(HOST)) found.push('blocked');
  if (proxyRemoteImages(stored, toProxy).replace(PROXY, '').toLowerCase().includes(HOST))
    found.push('proxied');
  for (const [raw, url] of remoteImageRefs(stored)) {
    if (new URL(url).hostname !== HOST) found.push(`ref ${raw} -> ${url}`);
  }
  return found;
}

describe('remote images the browser reads through escapes and URL parsing', () => {
  it.each([
    ['hex escape in the scheme', '<style>.a{background:url(\\68ttps://evil.example/p.gif)}</style>'],
    ['escaped colon', '<style>.a{background:url(https\\3a//evil.example/p.gif)}</style>'],
    ['escaped slashes, quoted', '<style>.a{background:url("https:\\2f\\2f evil.example/p.gif")}</style>'],
    ['escaped function name', '<style>.a{background:\\75rl(https://evil.example/p.gif)}</style>'],
    [
      'escaped function name, protocol-relative',
      '<style>.a{background:u\\72l(//evil.example/p.gif)}</style>',
    ],
    ['upper-case function name', '<style>.a{background:URL(\\2f\\2f evil.example/p.gif)}</style>'],
    ['escaped at-keyword', '<style>@\\69mport "https://evil.example/a.css";.b{}</style>'],
    ['comment before the @import target', '<style>@import/**/"https://evil.example/a.css";</style>'],
    [
      'string continued over a line break',
      '<style>.a{background:url("htt\\\nps://evil.example/p.gif")}</style>',
    ],
    ['url( closed by the end of the style', '<style>.a{background:url(https://evil.example/p.gif</style>'],
    ['escaped image-set string', '<style>.a{b:image-set("\\68ttps://evil.example/1.png" 1x)}</style>'],
    ['-webkit-image-set', '<style>.a{b:-webkit-image-set("https\\3a//evil.example/1.png" 1x)}</style>'],
    ['backslash URL in CSS', '<style>.a{background:url("https:\\\\\\\\evil.example\\\\p.gif")}</style>'],
    [
      'character reference in a style attribute',
      '<div style="background:url(&#x5c;68ttps://evil.example/p.gif)">x</div>',
    ],
    ['escaped name in a style attribute', '<div style="background:\\75rl(//evil.example/p.gif)">x</div>'],
    ['backslashes in src', '<img src="https:\\\\evil.example\\p.gif">'],
    ['slash then backslash in src', '<img src="/\\evil.example/p.gif">'],
    ['two backslashes in src', '<img src="\\\\evil.example/p.gif">'],
    ['upper-case scheme without slashes', '<img src="HTTPS:evil.example/p.gif">'],
    ['http scheme without slashes', '<img src="http:evil.example/p.gif">'],
    ['character reference in src', '<img src="https:&#92;&#92;evil.example/p.gif">'],
    ['tab inside the scheme', '<img src="ht&#9;tps://evil.example/p.gif">'],
    ['backslash URL in srcset', '<img src="cid:a" srcset="/\\evil.example/p.gif 1x">'],
    [
      'backslash URL in background',
      '<table background="https:\\\\evil.example\\b.gif"><tr><td>x</td></tr></table>',
    ],
  ])('%s', (_name, html) => {
    expect(leaks(html)).toEqual([]);
    // Either the stored body no longer names the host, or the reader is offered "load images".
    const stored = store(html);
    if (stored.includes(HOST)) expect(hasRemoteImages(stored)).toBe(true);
  });

  it('leaves local references alone', () => {
    for (const html of [
      '<style>.a{background:url(\\2f l.png)}.b{background:url(cid\\3a x)}</style>',
      '<img src="/l.png"><img src="cid:a"><img src="l.png"><img src="data:image/png;base64,AA">',
      '<div style="background:url(&#x2f;l.png)">x</div>',
    ]) {
      const stored = store(html);
      expect(blockRemoteImages(stored)).toBe(stored);
      expect(remoteImageRefs(stored).size).toBe(0);
    }
  });

  it('drops a remote @import without joining the text around it into a new token', () => {
    const out = rewriteEscapedCssUrls(
      'a{b:\\7@import "https://x.example/a.css";5rl(https://x.example/p.gif)}',
      (kind) => (kind === 'import' ? '' : 'url(data:,)'),
    );
    expect(out).toBe('a{b:\\7/**/5rl(https://x.example/p.gif)}');
    expect(rewriteEscapedCssUrls(out, () => 'X')).toBe(out);
  });
});

describe('remoteUrl', () => {
  it.each([
    ['https://h.example/p', 'https://h.example/p'],
    ['//h.example/p', 'https://h.example/p'],
    ['https:\\\\h.example\\p', 'https://h.example/p'],
    ['/\\h.example/p', 'https://h.example/p'],
    ['HTTP:h.example/p', 'http://h.example/p'],
    ['https:h.example/p', 'https://h.example/p'],
    ['\u0001 \t//h.example/p\u0000', 'https://h.example/p'],
    ['h\ntt\tps://h.example/p', 'https://h.example/p'],
  ])('reads %j as %s', (value, url) => {
    expect(remoteUrl(value)).toBe(url);
  });

  it.each([
    '/p.png',
    'p.png',
    '../p.png',
    'cid:a',
    'data:,x',
    'mailto:a@b.example',
    'javascript:x',
    '',
    '?q',
    '#f',
  ])('reads %j as local', (value) => {
    expect(remoteUrl(value)).toBeNull();
  });
});

// --- Generated ---------------------------------------------------------------------------------------

// CSS spellings of what the tokenizer and the URL parser read as `https://evil.example/p.gif` (or
// its protocol-relative form). `\` in these strings is a CSS backslash.
const cssScheme = fc.constantFrom(
  'https://',
  'HtTpS://',
  '//',
  '\\68ttps://',
  '\\000068 ttps://',
  'https\\3a//',
  'https\\3a //',
  'https:\\2f\\2f ',
  '\\2f\\2f ',
  'https:\\\\\\\\',
  'https:/\\\\',
  'ht\\9tps://',
  'http\\:\\/\\/',
);
const urlName = fc.constantFrom('url', 'URL', '\\75rl', 'u\\72l', '\\55 RL', 'u\\000072l', 'ur\\l');
const importName = fc.constantFrom('@import', '@IMPORT', '@\\69mport', '@\\49 MPORT', '@imp\\ort');
const gap = fc.constantFrom('', ' ', '/**/', '/* x */ ', '\n');
const quote = fc.constantFrom('', '"', "'");

const urlWith = (closes: string[]) =>
  fc
    .tuple(urlName, gap, quote, cssScheme, fc.boolean(), fc.constantFrom(...closes))
    .map(([name, g, q, scheme, continued, close]) => {
      // `\` + line break inside a quoted string is a line continuation.
      const s = q && continued ? `${scheme}\\\n` : scheme;
      const end = q ? `${q}${close}` : close === ' )' ? ' )' : close;
      return `${name}(${g.replace(/\/\*.*\*\/|\n/, ' ')}${q}${s}${HOST}/p.gif${end}`;
    });
const cssUrl = urlWith([')', ' )']);
// A url( left open is still a URL when the text ends right after it.
const cssUrlAtEnd = urlWith(['']).map((u) => `.a{background:${u}`);
const cssLoad = fc.oneof(
  cssUrl.map((u) => `.a{background:${u}}`),
  fc
    .tuple(importName, gap, quote, cssScheme)
    .map(([at, g, q, scheme]) => `${at}${g || ' '}${q || '"'}${scheme}${HOST}/a.css${q || '"'};`),
  fc.tuple(importName, gap, cssUrl).map(([at, g, u]) => `${at}${g || ' '}${u.endsWith(')') ? u : `${u})`};`),
  fc
    .tuple(
      fc.constantFrom('image-set', '-webkit-image-set', '\\69mage-set'),
      fc.constantFrom('"', "'"),
      cssScheme,
    )
    .map(([fn, q, scheme]) => `.a{b:${fn}(${q}${scheme}${HOST}/1.png${q} 1x)}`),
);
const filler = fc.constantFrom(
  '',
  '.x{color:red}',
  '/* url(a) */',
  '.y{background:url(/l.png)}',
  '@media print{.z{}}',
);

// The same CSS in a style attribute: quotes as references, a backslash sometimes as one too.
const asStyleAttr = (css: string, refBackslash: boolean) =>
  `<div style="${css
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/\\/g, refBackslash ? '&#x5c;' : '\\')
    .replace(/^\.a\{|\}$/g, '')}">x</div>`;

// Attribute spellings of a remote URL (`\` is a literal backslash in the attribute).
const attrScheme = fc.constantFrom(
  'https://',
  'HTTPS://',
  '//',
  ' \t//',
  'https:\\\\',
  'https:/\\',
  '/\\',
  '\\\\',
  '\\/',
  'HTTPS:',
  'http:',
  'https:&#92;&#x5C;',
  'ht&#9;tps://',
  'h&NewLine;ttps://',
  '&#x2f;&#x2F;',
);
const attrLoad = fc
  .tuple(attrScheme, fc.constantFrom('src', 'srcset', 'background'))
  .map(([scheme, attr]) => {
    const url = `${scheme}${HOST}/p.gif`;
    if (attr === 'src') return `<img src="${url}" width="20" height="20">`;
    if (attr === 'srcset') return `<img src="cid:a" srcset="cid:b 1x, ${url} 2x">`;
    return `<table background="${url}"><tr><td>x</td></tr></table>`;
  });

describe('generated remote references', () => {
  it('load nothing once blocked and only through the proxy otherwise', () => {
    fc.assert(
      fc.property(
        fc.array(fc.oneof(cssLoad, filler), { minLength: 1, maxLength: 4 }),
        fc.option(cssUrlAtEnd),
        fc.boolean(),
        fc.boolean(),
        (parts, last, inAttr, refBackslash) => {
          const css = parts.join('') + (last ?? '');
          const html =
            inAttr && !css.includes('@') ? asStyleAttr(css, refBackslash) : `<style>${css}</style>`;
          expect(leaks(html)).toEqual([]);
        },
      ),
      { numRuns: 2000 },
    );
    fc.assert(
      fc.property(attrLoad, (html) => {
        expect(leaks(html)).toEqual([]);
      }),
      { numRuns: 500 },
    );
  });

  it('blocking is idempotent and never throws on arbitrary CSS', () => {
    const piece = fc.constantFrom(
      'url(',
      'URL(',
      '\\75rl(',
      '@import ',
      '@\\69mport',
      'image-set(',
      '"',
      "'",
      ')',
      '(',
      '\\',
      '\\\n',
      '\n',
      ' ',
      '/*',
      '*/',
      ';',
      '{',
      '}',
      'https:',
      '//',
      '\\2f',
      '\\3a',
      'x.example/p',
      '\u0000',
      '\uD800',
    );
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 40 }), (pieces) => {
        const html = `<style>${pieces.join('')}</style>`;
        const blocked = blockRemoteImages(html);
        expect(blockRemoteImages(blocked)).toBe(blocked);
        const proxied = proxyRemoteImages(html, toProxy);
        expect(proxyRemoteImages(proxied, toProxy)).toBe(proxied);
      }),
      { numRuns: 3000 },
    );
  });
});

// Each hostile shape is run at 200 KB and at 2 MB, and the bound is on the ratio of the two CPU
// times: linear grows about 10x, quadratic about 100x. An absolute wall-clock limit only measured
// the CI runner, which is what made this test flaky.
describe('cost', () => {
  const MAX_RATIO = 35;
  // Below this the small run is mostly noise (timer, GC), so the ratio is taken against the floor.
  const BASELINE_FLOOR_MS = 10;
  const SMALL = 200_000;
  const BIG = 2_000_000;
  const hostile = (css: string, size: number) => `<style>${css.repeat(Math.ceil(size / css.length))}</style>`;

  it.each([
    '\\75rl(\\68ttps://x',
    'url("\\',
    '@\\69mport "',
    '@import/*',
    '@import url(',
    'image-set(image-set("',
    '\\\\\\',
    'a{b:url(x y',
    '\\0000000000',
  ])('stays linear on hostile CSS %s', (css) => {
    const small = hostile(css, SMALL);
    const big = hostile(css, BIG);
    // The lowest of three small runs: the first pays for compiling.
    const base = cpuMs(() => blockRemoteImages(small), 3);
    expect(cpuMs(() => blockRemoteImages(big), 1)).toBeLessThan(
      Math.max(base, BASELINE_FLOOR_MS) * MAX_RATIO,
    );
  });
});
