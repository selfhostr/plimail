// The corpus (fixtures/corpus.json: hostile markup and ordinary mail) run through this sanitizer
// and compared with what the old backend produced for it (fixtures/expected.json, written by
// scripts/gen-sanitize-fixtures.mjs). Every output must hold the security properties below; it
// must also equal the old output, except where DIFFERENCES says why not.
import { readFileSync } from 'node:fs';
import { type DefaultTreeAdapterMap, parse } from 'parse5';
import { describe, expect, it } from 'vitest';
import {
  blockRemoteImages,
  hasRemoteImages,
  proxyRemoteImages,
  remoteImageRefs,
  sanitizeComposeBody,
  sanitizeEmail,
  sanitizeSignature,
  splitDarkScheme,
} from './index.ts';

type Element = DefaultTreeAdapterMap['element'];
type Node = DefaultTreeAdapterMap['node'];

interface Case {
  name: string;
  html: string;
  draft?: boolean;
  compose?: boolean;
}
interface Outputs {
  sanitized: string;
  blocked: string;
  hasRemoteImages: boolean;
  proxied: string;
  trackers: number | undefined;
  refs: [string, string][];
  split: { html: string; darkCss: string | null; lightOnly: boolean };
  composeBody?: string;
  signature?: string;
}

const read = (file: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8'));
const corpus: Case[] = read('corpus.json');
const expected: Record<string, Outputs> = read('expected.json');

const PROXY_PREFIX = '/api/mail/messages/00000000-0000-0000-0000-000000000000/image?u=';
const toProxy = (raw: string, width: number | null) =>
  `${PROXY_PREFIX}${encodeURIComponent(raw)}${width ? `&w=${width}` : ''}`;

function run(c: Case): Outputs {
  const sanitized = sanitizeEmail(c.html, { preserveDraftSignature: Boolean(c.draft), onWarning: () => {} });
  const stats: { trackers?: number } = {};
  const out: Outputs = {
    sanitized,
    blocked: blockRemoteImages(sanitized),
    hasRemoteImages: hasRemoteImages(sanitized),
    proxied: proxyRemoteImages(sanitized, toProxy, stats),
    trackers: stats.trackers,
    refs: [...remoteImageRefs(sanitized)].sort(),
    split: splitDarkScheme(sanitized),
  };
  if (c.compose) {
    out.composeBody = sanitizeComposeBody(c.html);
    out.signature = sanitizeSignature(c.html);
  }
  return out;
}

// Where this sanitizer deliberately differs from the old one: case -> output -> why.
const SCRIPT_CSS_NEUTRALIZED =
  'expression(), behavior, -moz-binding and javascript:/vbscript: in CSS are renamed (defence in depth; the old sanitizer kept them)';
const STYLE_IN_FOREIGN_CONTENT =
  'sanitize-html 2.18.2 (the old backend locks 2.18.1) writes `<` in <style> text met inside svg/math as the CSS escape \\3c (GHSA-6wrv-5cp6-h3c5)';
const IMPORTS_DROPPED_AT_STORE =
  'remote @import rules are dropped when the body is stored, so they no longer wait for serve-time blocking (or the frame CSP) to stop them; there is then nothing left to block';
const PLACEHOLDER_SIZE =
  'the blocked-image placeholder takes the width/height of the <img> wherever they are written; the old one read only those written before src and fell back to 600x200';
const LOCAL_URLS_DROPPED =
  'relative image URLs (`src="x"`, `x.png`) are removed when the body is stored: the page showing the body is Plimail itself, so `image?u=…` would reach the image proxy with images blocked (./localUrls.ts); the old sanitizer kept them';
const PROTOCOL_RELATIVE_HTTPS =
  'protocol-relative image and CSS URLs are written as https when the body is stored (./localUrls.ts); the old sanitizer kept `//` for serve time';
const CDO_IN_STYLE =
  '`<!--` in <style> text (a CDO token, which CSS skips like white space) becomes a space when the body is stored, so a stored body holds no comment that could pass for a storage marker';
const STYLE_URLS_PARKED =
  'remote url() and image-set() URLs in <style> text are parked when the body is stored (an inert data: URL holding the URL) instead of emptied, so serve time blocks them, and reports them for the banner, or proxies them like remote <img>; the old sanitizer emptied them for good';
const all = (reason: string) => ({ sanitized: reason, blocked: reason, proxied: reason, split: reason });

const DIFFERENCES: Record<string, Partial<Record<keyof Outputs, string>>> = {
  'math-mxss': all(STYLE_IN_FOREIGN_CONTENT),
  'css-expression': all(SCRIPT_CSS_NEUTRALIZED),
  'style-close-early': {
    ...all(`${SCRIPT_CSS_NEUTRALIZED}; ${STYLE_URLS_PARKED}`),
    hasRemoteImages: STYLE_URLS_PARKED,
    refs: STYLE_URLS_PARKED,
  },
  'style-block-attacks': {
    ...all(`${SCRIPT_CSS_NEUTRALIZED}; ${IMPORTS_DROPPED_AT_STORE}; ${STYLE_URLS_PARKED}`),
    refs: STYLE_URLS_PARKED,
  },
  'entity-and-unicode': {
    ...all(STYLE_URLS_PARKED),
    hasRemoteImages: STYLE_URLS_PARKED,
    refs: STYLE_URLS_PARKED,
  },
  'image-set-css': {
    sanitized: STYLE_URLS_PARKED,
    proxied: STYLE_URLS_PARKED,
    refs: STYLE_URLS_PARKED,
    split: STYLE_URLS_PARKED,
  },
  'svg-vectors': all(LOCAL_URLS_DROPPED),
  'svg-style-mxss': all(LOCAL_URLS_DROPPED),
  'noscript-mxss': all(LOCAL_URLS_DROPPED),
  'raw-text-tags': all(LOCAL_URLS_DROPPED),
  'nested-comments': all(LOCAL_URLS_DROPPED),
  'srcset-vectors': all(LOCAL_URLS_DROPPED),
  'unterminated-tags': all(LOCAL_URLS_DROPPED),
  'newsletter-full': {
    ...all(STYLE_URLS_PARKED),
    blocked: `${PLACEHOLDER_SIZE}; ${STYLE_URLS_PARKED}`,
    refs: STYLE_URLS_PARKED,
  },
  'tracking-pixels': { blocked: PLACEHOLDER_SIZE },
  'protocol-relative': {
    ...all(PROTOCOL_RELATIVE_HTTPS),
    blocked: `${PLACEHOLDER_SIZE}; ${PROTOCOL_RELATIVE_HTTPS}`,
    refs: PROTOCOL_RELATIVE_HTTPS,
  },
  'ebay-imageser': { blocked: PLACEHOLDER_SIZE },
  'outlook-html': all(CDO_IN_STYLE),
};

// --- Security properties ----------------------------------------------------------------------------

const EMAIL_TAGS = new Set(
  (
    'html head body div span p br hr h1 h2 h3 h4 h5 h6 ul ol li dl dt dd table thead tbody tfoot tr th td ' +
    'caption colgroup col a img figure figcaption strong b em i u s del ins sub sup small big blockquote pre code ' +
    'tt kbd samp center font strike style'
  ).split(' '),
);
const URL_ATTRS = new Set([
  'href',
  'src',
  'background',
  'action',
  'formaction',
  'xlink:href',
  'poster',
  'data',
  'ping',
]);
const SCRIPT_CSS = /expression\s*\(|javascript:|vbscript:|-moz-binding|behavior\s*:/i;
const RASTER = /^data:image\/(?:png|gif|jpe?g|webp|bmp|avif);base64,[A-Za-z0-9+/=]*$/i;

const browserUrl = (v: string) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: what the URL standard trims
  v.replace(/[\t\n\r]/g, '').replace(/^[\u0000- ]+|[\u0000- ]+$/g, '');
const schemeOf = (v: string) => /^([a-z][a-z0-9+.-]*):/i.exec(browserUrl(v))?.[1]?.toLowerCase() ?? null;

function* elements(node: Node): Generator<Element> {
  if ('tagName' in node) yield node;
  const children = 'childNodes' in node ? node.childNodes : [];
  for (const child of children) yield* elements(child);
  if ('content' in node && node.content) yield* elements(node.content as Node);
}

// What a browser would build from `html`, checked for anything that could run script or leave
// the allowed surface.
function securityProblems(html: string, schemes: string[]): string[] {
  const problems: string[] = [];
  for (const el of elements(parse(html))) {
    const tag = el.tagName;
    if (!EMAIL_TAGS.has(tag)) problems.push(`<${tag}> element`);
    for (const { name, value } of el.attrs) {
      if (/^on/i.test(name)) problems.push(`${name} on <${tag}>`);
      if (name === 'style' && SCRIPT_CSS.test(value)) problems.push(`script in style of <${tag}>`);
      const urls = name === 'srcset' ? value.split(/\s*,\s*/).map((c) => c.split(/\s+/)[0] ?? '') : [];
      if (URL_ATTRS.has(name)) urls.push(value);
      for (const url of urls) {
        const scheme = schemeOf(url);
        if (scheme === null) continue;
        const dataOk =
          scheme === 'data' &&
          ((tag === 'img' && (name === 'src' || name === 'srcset')) ||
            (['table', 'tr', 'td', 'th'].includes(tag) &&
              name === 'background' &&
              RASTER.test(browserUrl(url))));
        if (!schemes.includes(scheme) && !dataOk) problems.push(`${scheme}: in ${name} of <${tag}>`);
      }
    }
    if (tag === 'style') {
      const text = el.childNodes.map((n) => ('value' in n ? n.value : '')).join('');
      if (SCRIPT_CSS.test(text)) problems.push('script in a <style>');
    }
  }
  return problems;
}

// A remote url() a browser would load (an unquoted one holding a `(` is a bad-url token, which
// loads nothing), or a remote quoted URL inside image-set().
const REMOTE_CSS =
  /url\(\s*(['"])\s*(?:https?:)?\/\/|url\(\s*(?:https?:)?\/\/[^()'"\s]*\s*\)|image-set\([^)]*["']\s*(?:https?:)?\/\//i;

// Remote loads left in served HTML: any http(s) or protocol-relative URL in an image attribute or
// CSS.
function remoteLoads(html: string): string[] {
  const found: string[] = [];
  for (const el of elements(parse(html))) {
    for (const { name, value } of el.attrs) {
      const isRemote = (v: string) => /^\s*(?:https?:)?\/\//i.test(browserUrl(v));
      if ((name === 'src' || name === 'background') && isRemote(value)) found.push(`${name}=${value}`);
      if (name === 'srcset' && /(?:^|[\s,])(?:https?:)?\/\//i.test(value)) found.push(`srcset=${value}`);
      if (name === 'style' && REMOTE_CSS.test(value)) {
        found.push(`style=${value}`);
      }
    }
    if (el.tagName === 'style') {
      const text = el.childNodes.map((n) => ('value' in n ? n.value : '')).join('');
      if (REMOTE_CSS.test(text) || /@import\s+['"]\s*(?:https?:)?\/\//i.test(text)) found.push(text);
    }
  }
  return found;
}

const EMAIL_SCHEMES = ['http', 'https', 'mailto', 'cid'];

describe.each(corpus.map((c) => [c.name, c] as const))('%s', (name, c) => {
  const mine = run(c);
  const old = expected[name];

  it('runs no script and stays inside the allowed tags, attributes and schemes', () => {
    for (const html of [mine.sanitized, mine.blocked, mine.proxied, mine.split.html]) {
      expect(securityProblems(html, EMAIL_SCHEMES)).toEqual([]);
    }
    if (mine.split.darkCss) expect(mine.split.darkCss).not.toMatch(SCRIPT_CSS);
    for (const html of [mine.composeBody, mine.signature]) {
      if (html !== undefined)
        expect(securityProblems(html, ['https', 'mailto', 'tel', 'sms', 'cid'])).toEqual([]);
    }
  });

  it('loads nothing remote once blocked, and only through the proxy otherwise', () => {
    expect(remoteLoads(mine.blocked)).toEqual([]);
    expect(remoteLoads(mine.proxied)).toEqual([]);
    expect(mine.hasRemoteImages).toBe(mine.blocked !== mine.sanitized);
  });

  it('matches the old backend, or differs only where documented', () => {
    expect(old, 'expected.json is missing this case: rerun scripts/gen-sanitize-fixtures.mjs').toBeDefined();
    if (!old) return;
    const documented = DIFFERENCES[name] ?? {};
    old.refs.sort(); // a set: the old backend listed it in another order
    for (const key of Object.keys(old) as (keyof Outputs)[]) {
      if (documented[key])
        expect(mine[key], `${key}: documented difference no longer differs`).not.toEqual(old[key]);
      else expect(mine[key], key).toEqual(old[key]);
    }
  });
});

it('the corpus and the expected outputs cover the same cases', () => {
  expect(Object.keys(expected).sort()).toEqual(corpus.map((c) => c.name).sort());
  expect(Object.keys(DIFFERENCES).filter((n) => !(n in expected))).toEqual([]);
});
