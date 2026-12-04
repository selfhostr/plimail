// Received email HTML, sanitized once before it is stored. See ./index.ts for the rules.
import sanitizeHtml from 'sanitize-html';
import {
  emptyRemoteCssUrls,
  mapStyleBlocks,
  neutralizeScriptCss,
  REMOTE_URL,
  rewriteCssUrls,
  upgradeCssHttp,
} from './css.ts';
import { declaresLightOnly, setDarkSchemeAside } from './darkScheme.ts';
import { toBrowserTree } from './html5.ts';
import { dropLocalCssUrls, keptSrcset, keptUrl } from './localUrls.ts';
import { asBrowserUrl, indexOfCi, replaceElements, upgradeHttp } from './text.ts';

export interface SanitizeEmailOptions {
  // A draft's own body, whose signature block the composer lifts back out: keeps
  // <div data-mailflow-signature> and drops <style>, since the signature lands in the app's DOM
  // rather than the isolated email frame.
  preserveDraftSignature?: boolean;
  // Told when the HTML5 pass is skipped. Defaults to console.warn.
  onWarning?: (message: string) => void;
}

// An anchor href as an absolute URL the frame can follow, or null to drop it. The frame is a
// same-origin srcdoc, so anything relative would resolve against Plimail itself.
export function normalizeHref(href: string): string | null {
  const h = href.trim();
  if (!h) return null;
  if (/^https:\/\//i.test(h)) return h;
  if (/^http:\/\//i.test(h)) return `https://${h.slice(7)}`;
  if (/^(?:mailto|cid|tel|sms):/i.test(h)) return h;
  if (h.startsWith('//')) return `https:${h}`;
  if (/^(?:javascript|data|vbscript):/i.test(h)) return null;
  // A bare domain (example.com/path): no scheme, has a dot.
  if (/^[a-z0-9]/i.test(h) && h.includes('.')) return `https://${h}`;
  return null;
}

// Outlook-only conditional comments (<!--[if mso]>…<![endif]-->) removed; browser-targeted ones
// (<!--[if !mso]>) kept.
const NEGATED = /\s*!/y;
function dropMsoConditionals(html: string): string {
  const END = '<![endif]-->';
  const open = /<!--\[if/gi;
  let out = '';
  let pos = 0;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const after = open.lastIndex;
    NEGATED.lastIndex = after;
    if (NEGATED.test(html)) continue;
    const bracket = html.indexOf(']', after);
    if (bracket === -1) break;
    if (html[bracket + 1] !== '>') continue;
    const end = indexOfCi(html, END, bracket + 2);
    if (end === -1) break;
    out += html.slice(pos, m.index);
    pos = end + END.length;
    open.lastIndex = pos;
  }
  return out + html.slice(pos);
}

// <head> removed with its text (a <title> would otherwise show at the top of the email), keeping
// the <style> elements in it, minus Outlook-only conditional CSS.
export function stripEmailHead(html: string): string {
  return replaceElements(html, 'head', (_open, head) => {
    let styles = '';
    replaceElements(dropMsoConditionals(head), 'style', (open, css, close) => {
      styles += open + css + close;
      return '';
    });
    return styles;
  });
}

// eBay's imageser answers cross-site requests with one byte; the real image is its imageUrl.
function unwrapEbayImage(url: string): string {
  if (!url.includes('svcs.ebay.com/imageser')) return url;
  try {
    const u = new URL(url);
    const direct = u.searchParams.get('imageUrl');
    if (
      u.hostname === 'svcs.ebay.com' &&
      u.pathname.startsWith('/imageser/') &&
      direct?.startsWith('https://')
    ) {
      return direct;
    }
  } catch {
    // not a URL: leave it
  }
  return url;
}

// The background attribute may hold an inline image that body storage embedded from a cid: or
// Content-Location reference, but only as a base64 raster image on a table, row or cell.
const DATA_BACKGROUND_TAGS = ['table', 'tr', 'td', 'th'];
const RASTER_DATA_URI = /^data:image\/(?:png|gif|jpe?g|webp|bmp|avif);base64,[A-Za-z0-9+/=]*$/i;

function backgroundValue(tagName: string, value: string): string | null {
  const url = upgradeHttp(asBrowserUrl(value));
  if (!/^data:/i.test(url)) return url;
  return DATA_BACKGROUND_TAGS.includes(tagName) && RASTER_DATA_URI.test(url) ? url : null;
}

type Attribs = Record<string, string>;

// What every element gets: a checked background and inline CSS with http upgraded and script
// neutralized.
function commonAttribs(tagName: string, attribs: Attribs): Attribs {
  const out = { ...attribs };
  if (out.background !== undefined) {
    const raw = backgroundValue(tagName, out.background);
    const background = raw === null ? null : keptUrl(raw, 'store');
    if (background === null) delete out.background;
    else out.background = background;
  }
  if (out.style) {
    const style = dropLocalCssUrls(neutralizeScriptCss(upgradeCssHttp(out.style)), 'store');
    if (style.trim() === '') delete out.style;
    else out.style = style;
  }
  return out;
}

function anchorAttribs(attribs: Attribs): Attribs {
  const out: Attribs = { ...attribs, rel: 'noopener noreferrer' };
  if (out.href !== undefined) {
    const href = normalizeHref(out.href);
    if (href === null) delete out.href;
    else out.href = href;
  }
  return out;
}

function imageAttribs(attribs: Attribs): Attribs {
  const out = commonAttribs('img', attribs);
  if (out.src) {
    // Relative and other local references would load from Plimail itself (./localUrls.ts).
    const src = keptUrl(unwrapEbayImage(upgradeHttp(asBrowserUrl(out.src))), 'store');
    if (src === null) delete out.src;
    else out.src = src;
  }
  if (out.srcset) {
    // Only the scheme is touched: splitting on commas would cut data: URIs.
    const srcset = keptSrcset(out.srcset.replace(/\bhttp:\/\//g, 'https://'), 'store');
    if (srcset === null) delete out.srcset;
    else out.srcset = srcset;
  }
  // Remote images load lazily; cid: and data: ones are already here.
  if (!/^(?:cid|data):/i.test(out.src ?? '')) out.loading = 'lazy';
  out.decoding = 'async';
  return out;
}

const EMAIL_TAGS = [
  'div',
  'span',
  'p',
  'br',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'caption',
  'colgroup',
  'col',
  'a',
  'img',
  'figure',
  'figcaption',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'del',
  'ins',
  'sub',
  'sup',
  'small',
  'big',
  'blockquote',
  'pre',
  'code',
  'tt',
  'kbd',
  'samp',
  'center',
  'font',
  'strike',
];

const COMMON_ATTRIBUTES = [
  'style',
  'class',
  'id',
  'align',
  'valign',
  'width',
  'height',
  'bgcolor',
  'color',
  'border',
  'cellpadding',
  'cellspacing',
  'colspan',
  'rowspan',
  'nowrap',
  'dir',
  'lang',
  'background',
];

const CELL_ATTRIBUTES = ['abbr', 'axis', 'headers', 'scope'];

function emailOptions(draft: boolean): sanitizeHtml.IOptions {
  return {
    allowVulnerableTags: true, // <style> is allowed on purpose: its text is post-processed below
    allowedTags: draft ? EMAIL_TAGS : [...EMAIL_TAGS, 'style'],
    allowedAttributes: {
      ...(draft ? { div: ['data-mailflow-signature'] } : {}),
      '*': COMMON_ATTRIBUTES,
      a: ['href', 'name', 'target', 'title', 'rel'],
      // srcset is often the real image, with a tracking pixel as the src fallback.
      img: ['src', 'alt', 'width', 'height', 'border', 'srcset', 'sizes', 'loading', 'decoding'],
      table: ['summary'],
      td: CELL_ATTRIBUTES,
      th: CELL_ATTRIBUTES,
    },
    allowedSchemes: ['http', 'https', 'mailto', 'cid'],
    allowedSchemesByTag: {
      img: ['http', 'https', 'cid', 'data'],
      ...Object.fromEntries(
        DATA_BACKGROUND_TAGS.map((tag) => [tag, ['http', 'https', 'mailto', 'cid', 'data']]),
      ),
    },
    transformTags: {
      // Never rendered, but discarding a tag keeps its text.
      title: (tagName) => ({ tagName, attribs: {}, text: '' }),
      a: (tagName, attribs) => ({ tagName, attribs: anchorAttribs(commonAttribs(tagName, attribs)) }),
      img: (tagName, attribs) => ({ tagName, attribs: imageAttribs(attribs) }),
      '*': (tagName, attribs) => ({ tagName, attribs: commonAttribs(tagName, attribs) }),
    },
    disallowedTagsMode: 'discard',
  };
}

const EMAIL_OPTIONS = emailOptions(false);

// <style> text at store time: http(s) url()s emptied and remote @imports dropped, so a stylesheet
// loads nothing from the sender wherever the body is shown, CSP or not. A remote URL written as
// is and protocol-relative stays for serve time, as before; one that is remote only once escapes
// are decoded or the URL is parsed (`\68ttps://`, `https:\\host`) is emptied too.
const storedCss = (css: string): string =>
  neutralizeScriptCss(
    upgradeCssHttp(
      rewriteCssUrls(emptyRemoteCssUrls(css), (kind, _url, token) =>
        kind === 'import' ? '' : REMOTE_URL.test(token.value) ? token.text : token.before + token.after,
      ),
    ),
  );
const DRAFT_OPTIONS = emailOptions(true);

export function sanitizeEmail(received: string, options: SanitizeEmailOptions = {}): string {
  if (!received) return received;
  // NUL goes before anything reads the markup: past the size cap the HTML is sanitized as received,
  // where `</sty\0le>` is no tag, and storage could not drop the NUL afterwards without making one.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: NUL is what is removed
  const html = received.replace(/\u0000/g, '');
  const warn = options.onWarning ?? ((message: string) => console.warn(message));
  const tree = stripEmailHead(toBrowserTree(html, warn));
  const sanitized = sanitizeHtml(tree, options.preserveDraftSignature ? DRAFT_OPTIONS : EMAIL_OPTIONS);
  const styled = mapStyleBlocks(sanitized, (css) => dropLocalCssUrls(storedCss(css), 'store'));
  return setDarkSchemeAside(styled, declaresLightOnly(html));
}
