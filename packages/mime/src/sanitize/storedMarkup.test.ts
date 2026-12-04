// What a stored body turns into on the way out: sanitized, stored (NUL, cid marker), then served
// (marker off, local references dropped, remote images blocked or proxied, dark CSS split out).
// Every step after the sanitizer must leave only markup the sanitizer allowed: no step may join
// two pieces of text into a tag the sanitizer never saw.
import fc from 'fast-check';
import { type DefaultTreeAdapterMap, parse } from 'parse5';
import { describe, expect, it } from 'vitest';
import { CIDS_SETTLED, htmlToStore, withoutCidMarker } from '../store/bodyStore.ts';
import { LIGHT_ONLY_MARKER, splitDarkScheme } from './darkScheme.ts';
import { sanitizeEmail } from './email.ts';
import { dropLocalImageRefs } from './localUrls.ts';
import { blockRemoteImages, proxyRemoteImages } from './remoteImages.ts';

type Element = DefaultTreeAdapterMap['element'];
type Node = DefaultTreeAdapterMap['node'];

const TAGS = new Set(
  (
    'html head body style div span p br hr h1 h2 h3 h4 h5 h6 ul ol li dl dt dd table thead tbody tfoot tr th ' +
    'td caption colgroup col a img figure figcaption strong b em i u s del ins sub sup small big blockquote ' +
    'pre code tt kbd samp center font strike'
  ).split(' '),
);
const COMMON = (
  'style class id align valign width height bgcolor color border cellpadding cellspacing colspan rowspan ' +
  'nowrap dir lang background'
).split(' ');
const ATTRS: Record<string, string[]> = {
  a: ['href', 'name', 'target', 'title', 'rel'],
  img: ['src', 'alt', 'width', 'height', 'border', 'srcset', 'sizes', 'loading', 'decoding'],
  table: ['summary'],
  td: ['abbr', 'axis', 'headers', 'scope'],
  th: ['abbr', 'axis', 'headers', 'scope'],
};

function* elements(node: Node): Generator<Element> {
  if ('tagName' in node) yield node;
  for (const child of 'childNodes' in node ? node.childNodes : []) yield* elements(child);
}

// Elements and attributes a browser builds from the served HTML that the sanitizer does not allow.
function unsanitized(html: string): string[] {
  const out: string[] = [];
  for (const el of elements(parse(`<!doctype html><body>${html}`))) {
    if (!TAGS.has(el.tagName)) out.push(`<${el.tagName}>`);
    for (const { name } of el.attrs) {
      if (!COMMON.includes(name) && !ATTRS[el.tagName]?.includes(name))
        out.push(`${name} on <${el.tagName}>`);
    }
  }
  return out;
}

const PROXY = (raw: string) => `/api/mail/messages/m/image?u=${encodeURIComponent(raw)}`;

// Every way the body route can serve a stored body, checked.
function servedProblems(received: string): string[] {
  const stored = htmlToStore(sanitizeEmail(received, { onWarning: () => {} }), true);
  const local = dropLocalImageRefs(withoutCidMarker(stored) ?? '');
  const problems: string[] = [];
  for (const shown of [local, blockRemoteImages(local), proxyRemoteImages(local, PROXY, {})]) {
    const { html, darkCss } = splitDarkScheme(shown);
    problems.push(...unsanitized(html));
    // The page puts darkCss in a <style> of its own: it must not be able to leave it.
    if (darkCss !== null) problems.push(...unsanitized(`<style>${darkCss}</style>`));
  }
  return problems;
}

const SMUGGLED =
  '<img name="addEventListener" src="https://e.example/i.png"><meta http-equiv="refresh" content="0;url=https://e.example">' +
  '<base href="https://e.example/"><link rel="dns-prefetch" href="https://e.example"><a ping="https://e.example" href="/x" target=_blank>x</a>';

describe('markup the sanitizer never saw cannot reach a stored or served body', () => {
  it('a storage marker splitting a closing tag stays text', () => {
    for (const marker of [
      CIDS_SETTLED,
      '<!--mf-cids-settled:3-->',
      '<!--mf-cids-settled:2-->',
      '<!--mf-cids-settled-->',
      LIGHT_ONLY_MARKER,
    ]) {
      const received = `<p>hi</p><style>p{}</sty${marker}le>${SMUGGLED}</style>`;
      expect(servedProblems(received), marker).toEqual([]);
      expect(servedProblems(`${received}${marker}`), marker).toEqual([]);
      expect(servedProblems(`${marker}${received}`), marker).toEqual([]);
    }
  });

  it('a NUL splitting a closing tag in a body over the parse cap stays text', () => {
    const padding = `<p>${'a'.repeat(140 * 1024)}</p>`;
    expect(servedProblems(`${padding}<style>p{}</sty\u0000le>${SMUGGLED}</style>`)).toEqual([]);
    expect(servedProblems(`<style>p{}</sty\u0000le>${SMUGGLED}</style>`)).toEqual([]);
  });

  it('removes the cid marker only from the end, and keeps light-only only at the start', () => {
    expect(withoutCidMarker(`a${CIDS_SETTLED}b`)).toBe(`a${CIDS_SETTLED}b`);
    expect(withoutCidMarker(`ab${CIDS_SETTLED}`)).toBe('ab');
    expect(splitDarkScheme(`a${LIGHT_ONLY_MARKER}b`)).toEqual({
      html: `a${LIGHT_ONLY_MARKER}b`,
      darkCss: null,
      lightOnly: false,
    });
  });

  it('never stores a comment inside style text, so no marker can be written by the sender', () => {
    const out = sanitizeEmail(`<style><!-- p{} --></style><style>a{}${CIDS_SETTLED}</style>`, {
      onWarning: () => {},
    });
    expect(out).not.toContain('<!--');
  });

  // Pieces that join into tags when something between them is deleted, in any order.
  const piece = fc.constantFrom(
    '<style>',
    '</style>',
    '</sty',
    'le>',
    '<sty',
    '</',
    'style>',
    'p{}',
    CIDS_SETTLED,
    '<!--mf-cids-settled:3-->',
    '<!--mf-cids-settled:2-->',
    '<!--mf-cids-settled-->',
    LIGHT_ONLY_MARKER,
    '<style data-mf-dark-scheme media="not all">',
    '\u0000',
    '<!--',
    '-->',
    '<!--mf-',
    'light-only-->',
    '@import url(https://e.example/a.css);',
    '@import "https://e.example/b.css";',
    'p{background:url(https://e.example/i.png)}',
    'p{background:url(image?u=x',
    '@media (prefers-color-scheme: dark){.a{color:red}}',
    '<meta name="color-scheme" content="only light">',
    '<img name="addEventListener" src="https://e.example/i.png">',
    '<img src="https://e.example/t.gif" width="1" height="1">',
    '<base href="https://e.example/">',
    '<a ping="https://e.example" href="https://e.example">x</a>',
    '<p>',
    ' ',
    'x',
  );
  // A closing or opening style tag cut anywhere, with something that a later step might delete in the cut.
  const cut = fc.constantFrom(
    CIDS_SETTLED,
    '<!--mf-cids-settled:3-->',
    '<!--mf-cids-settled:2-->',
    '<!--mf-cids-settled-->',
    LIGHT_ONLY_MARKER,
    '\u0000',
    '<!---->',
    '@import url(https://e.example/a.css);',
    '@import "https://e.example/b.css";',
    'url(image?u=x)',
  );
  const cutTag = fc
    .tuple(fc.constantFrom('</style>', '<style>', '</STYLE >'), fc.integer({ min: 1, max: 7 }), cut)
    .map(([tag, at, inside]) => tag.slice(0, at) + inside + tag.slice(at));
  const part = fc.oneof({ arbitrary: piece, weight: 3 }, { arbitrary: cutTag, weight: 2 });
  const runs = Number(process.env.FUZZ_RUNS ?? 300);

  it('holds for generated bodies', () => {
    fc.assert(
      fc.property(fc.array(part, { maxLength: 24 }), (pieces) => {
        expect(servedProblems(pieces.join(''))).toEqual([]);
      }),
      { numRuns: runs },
    );
  });

  it('holds for generated bodies over the parse cap', () => {
    const padding = `<p>${'a'.repeat(130 * 1024)}</p>`;
    fc.assert(
      fc.property(fc.array(part, { maxLength: 16 }), (pieces) => {
        expect(servedProblems(padding + pieces.join(''))).toEqual([]);
      }),
      { numRuns: Math.ceil(runs / 10) },
    );
  });
});
