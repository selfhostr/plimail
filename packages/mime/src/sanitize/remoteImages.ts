// Serve time, on a stored (sanitized) body: remote images blocked, or routed through the image
// proxy. Never written back: the stored body keeps its images. See ./index.ts for the rules.
import { blockCssUrls, type CssUrlRewrite, REMOTE_URL, rewriteCssUrls } from './css.ts';
import { remoteUrl } from './remoteUrl.ts';
import { type AttrEdit, editTag, type ScannedAttr, type ScannedTag, scanTags } from './tags.ts';
import { decodeAttr, encodeAttr } from './text.ts';

// The gray box a blocked <img> shows instead, sized like the image so the layout holds. The
// frontend recognizes this exact SVG (utils/darkImages.js isBlockedPlaceholder) to draw it dark.
export function blockedImagePlaceholder(width: number, height: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#e8e8e8"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

// What a tracking image becomes: a transparent 1x1 GIF, so the layout stays as sent.
export const TRACKER_REPLACEMENT =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

// Remote: written as an http(s) or protocol-relative URL, or read as one by the browser's URL
// parser (`https:\\host\p.gif`, `/\host/p.gif`, `HTTPS:host`, control characters around it).
const isRemote = (value: string): boolean => REMOTE_URL.test(value) || remoteUrl(value) !== null;
// The URL a remote reference loads: protocol-relative is https, as the frame resolves it. One
// written plainly is passed on as written (as before); any other is the parser's absolute URL.
const loadedUrl = (value: string): string => {
  const url = value.trim();
  if (!REMOTE_URL.test(url)) return remoteUrl(url) ?? url;
  return url.startsWith('//') ? `https:${url}` : url;
};
const hasRemoteCandidate = (srcset: string): boolean => {
  if (/(?:^|[\s,])(?:https?:)?\/\//i.test(srcset)) return true;
  let remote = false;
  mapSrcset(srcset, (url) => {
    remote ||= isRemote(url);
    return url;
  });
  return remote;
};
const attrOf = (tag: ScannedTag, name: string): ScannedAttr | undefined =>
  tag.attrs.find((a) => a.name === name);
const leadingInt = (attr: ScannedAttr | undefined, fallback: number): number => {
  const m = attr && /^\d+/.exec(attr.value);
  return m ? Number(m[0]) : fallback;
};

// The candidates of a srcset, as the browser splits it: a URL runs to whitespace (commas inside
// it belong to it: Cloudinary's w_100,h_50, data: URIs), trailing commas end the candidate,
// otherwise its descriptors run to the next comma. `map` gets each URL; the rest is kept.
export function mapSrcset(value: string, map: (url: string) => string): string {
  const space = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';
  let out = '';
  let i = 0;
  while (i < value.length) {
    let j = i;
    while (j < value.length && (space(value[j]) || value[j] === ',')) j += 1;
    out += value.slice(i, j);
    if (j >= value.length) return out;
    let k = j;
    while (k < value.length && !space(value[k])) k += 1;
    let urlEnd = k;
    while (urlEnd > j && value[urlEnd - 1] === ',') urlEnd -= 1;
    out += (urlEnd > j ? map(value.slice(j, urlEnd)) : '') + value.slice(urlEnd, k);
    i = k;
    if (urlEnd < k) continue; // the commas ended this candidate
    while (i < value.length && value[i] !== ',') i += 1;
    out += value.slice(k, i);
  }
  return out;
}

// Inline CSS rewritten as the browser reads it (decoded) and written back encoded, double quoted;
// left byte for byte when nothing changed.
function editStyleAttr(attr: ScannedAttr, rewrite: (css: string) => string): AttrEdit | null {
  const css = decodeAttr(attr.value);
  const next = rewrite(css);
  return next === css ? null : { attr, raw: ` style="${encodeAttr(next)}"` };
}

// --- Blocking ------------------------------------------------------------------------------------

// Every remote image made inert, so the browser makes no request: <img src> becomes the
// placeholder, a srcset with any remote candidate goes, a remote background attribute is blanked,
// and url()/image-set()/@import in inline styles and <style> are neutralized. cid: and data: stay.
// The frame's CSP also forbids remote loads when a body is served blocked; this is the first line.
export function blockRemoteImages(html: string): string {
  if (!html) return html;
  return scanTags(html, {
    tag(tag) {
      const edits: AttrEdit[] = [];
      for (const attr of tag.attrs) {
        const value = decodeAttr(attr.value);
        if (tag.name === 'img' && attr.name === 'src' && isRemote(value)) {
          const placeholder = blockedImagePlaceholder(
            leadingInt(attrOf(tag, 'width'), 600),
            leadingInt(attrOf(tag, 'height'), 200),
          );
          edits.push({ attr, value: placeholder });
        } else if (tag.name === 'img' && attr.name === 'srcset' && hasRemoteCandidate(value)) {
          edits.push({ attr, raw: null });
        } else if (attr.name === 'background' && isRemote(value)) {
          edits.push({ attr, value: '' });
        } else if (attr.name === 'style') {
          const edit = editStyleAttr(attr, blockCssUrls);
          if (edit) edits.push(edit);
        }
      }
      return edits.length ? editTag(tag, edits) : undefined;
    },
    style: blockCssUrls,
  });
}

// Whether blocking would change anything: exactly when it would, so the two never disagree.
export const hasRemoteImages = (html: string): boolean => Boolean(html) && blockRemoteImages(html) !== html;

// --- Open-tracking images ---------------------------------------------------------------------------

const TINY = 2;
const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp|avif|bmp|svg)$/i;
const OPEN_SEGMENT = /^open(?:ed)?(?:\.(?:gif|png|jpe?g|php|aspx?))?$/i;
const TRACKER_FILE = /^(?:pixel|beacon|track(?:ing)?|open)\.(?:gif|png)$/i;
const TOKEN = /^[\w.=~-]{16,}$/;
const SLUG = /^[a-z]+(?:[-_][a-z]+)+$/i; // hero-banner, spring_sale: a name, not a token

// Whether `url` is a known open-tracking address, from its path (and, for one exception, host).
export function isTrackingUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const segs = parsed.pathname.split('/').filter(Boolean);
  const last = segs.at(-1);
  if (last === undefined) return false;
  if (TRACKER_FILE.test(last)) return true;
  // …/open, …/open.php, …/open/<token> (SendGrid /wf/open, Mailchimp /track/open.php, Salesforce
  // /open.aspx), but not /open/images/logo.png nor /products/open/hero-banner.
  if (OPEN_SEGMENT.test(last)) return true;
  const parent = segs.at(-2);
  if (parent !== undefined && OPEN_SEGMENT.test(parent) && !IMAGE_FILE.test(last) && !SLUG.test(last))
    return true;
  // Mailgun /o/<token>, Customer.io /e/o/<token>, Amazon SES /I0/<token> and /CI0/<token>; but
  // Firebase Storage serves every file, newsletter images included, under /o/<name>.
  if (/(?:^|\.)firebasestorage\.(?:googleapis\.com|app)$/i.test(parsed.hostname)) return false;
  return (
    parent !== undefined && ['o', 'I0', 'CI0'].includes(parent) && TOKEN.test(last) && !IMAGE_FILE.test(last)
  );
}

// A size the email gives an <img>, in px: the attribute, else its inline style.
function pixelSize(tag: ScannedTag, name: 'width' | 'height'): number | null {
  const attr = attrOf(tag, name);
  const fromAttr = attr && /^\s*(\d+(?:\.\d+)?)(?:px)?(?:$|[\s"'/>])/i.exec(decodeAttr(attr.value));
  if (fromAttr?.[1]) return Number(fromAttr[1]);
  const style = attrOf(tag, 'style');
  if (!style) return null;
  const decl = new RegExp(`(?:^|[;\\s])${name}\\s*:\\s*(\\d+(?:\\.\\d+)?)px`, 'i').exec(
    decodeAttr(style.value),
  );
  return decl?.[1] ? Number(decl[1]) : null;
}

interface ImageFacts {
  tiny: Set<string>; // src values (as written) of images sized 2x2 px or less
  widths: Map<string, number>; // src (as written) -> widest width the email shows it at
}

function imageFacts(html: string): ImageFacts {
  const facts: ImageFacts = { tiny: new Set(), widths: new Map() };
  scanTags(html, {
    tag(tag) {
      const src = tag.name === 'img' ? attrOf(tag, 'src') : undefined;
      if (!src) return undefined;
      const w = pixelSize(tag, 'width');
      const h = pixelSize(tag, 'height');
      if (w !== null && h !== null && w <= TINY && h <= TINY) facts.tiny.add(src.value);
      if (w !== null && w > 0) facts.widths.set(src.value, Math.max(facts.widths.get(src.value) ?? 0, w));
      return undefined;
    },
  });
  return facts;
}

// --- Every remote reference -----------------------------------------------------------------------

// Every remote image reference in the HTML passed to `replace(raw, url)`: `raw` as written in the
// HTML (entities and all), `url` what it loads. The result takes the place of `raw` and nothing
// around it changes. Covers what blocking blocks, except remote @imports: stylesheets, which the
// frame's CSP never loads.
function rewriteRemoteRefs(html: string, replace: (raw: string, url: string) => string): string {
  const cssRewrite =
    (encode: boolean): CssUrlRewrite =>
    (kind, url, token) =>
      kind === 'import'
        ? token.text
        : `${token.before}${replace(encode ? encodeAttr(token.value) : token.value, loadedUrl(url))}${token.after}`;
  const viaRaw = (raw: string) => replace(raw, loadedUrl(decodeAttr(raw)));
  return scanTags(html, {
    tag(tag) {
      const edits: AttrEdit[] = [];
      for (const attr of tag.attrs) {
        const remote = isRemote(decodeAttr(attr.value));
        if (remote && (attr.name === 'background' || (tag.name === 'img' && attr.name === 'src'))) {
          edits.push({ attr, value: viaRaw(attr.value) });
        } else if (tag.name === 'img' && attr.name === 'srcset') {
          const next = mapSrcset(attr.value, (raw) => (isRemote(decodeAttr(raw)) ? viaRaw(raw) : raw));
          if (next !== attr.value) edits.push({ attr, value: next });
        } else if (attr.name === 'style') {
          const edit = editStyleAttr(attr, (css) => rewriteCssUrls(css, cssRewrite(true)));
          if (edit) edits.push(edit);
        }
      }
      return edits.length ? editTag(tag, edits) : undefined;
    },
    style: (css) => rewriteCssUrls(css, cssRewrite(false)),
  });
}

const trackerCheck =
  (html: string, facts = imageFacts(html)) =>
  (raw: string, url: string) =>
    facts.tiny.has(raw) || isTrackingUrl(url);

// Remote images routed through Plimail's image proxy: each reference becomes `toProxy(raw, width)`
// (`raw` as written, so the original can be restored exactly; `width` the widest the email shows
// that <img> at, or null). Open-tracking images are not loaded at all: they become
// TRACKER_REPLACEMENT, and `stats.trackers` counts the distinct ones.
export function proxyRemoteImages(
  html: string,
  toProxy: (raw: string, width: number | null) => string,
  stats: { trackers?: number } = {},
): string {
  if (!html) return html;
  const facts = imageFacts(html);
  const isTracker = trackerCheck(html, facts);
  const trackers = new Set<string>();
  const out = rewriteRemoteRefs(html, (raw, url) => {
    if (!isTracker(raw, url)) return toProxy(raw, facts.widths.get(raw) ?? null);
    trackers.add(url);
    return TRACKER_REPLACEMENT;
  });
  stats.trackers = trackers.size;
  return out;
}

// The distinct open-tracking images in the HTML, counted as proxyRemoteImages counts them: blocking
// keeps them from loading too, so the reader reports them either way.
export function trackerImageCount(html: string): number {
  if (!html) return 0;
  const isTracker = trackerCheck(html);
  const trackers = new Set<string>();
  rewriteRemoteRefs(html, (raw, url) => {
    if (isTracker(raw, url)) trackers.add(url);
    return raw;
  });
  return trackers.size;
}

// The remote image references in the HTML, as written, with what each loads: the only URLs the
// image proxy will fetch for this message. Trackers are left out.
export function remoteImageRefs(html: string): Map<string, string> {
  const refs = new Map<string, string>();
  if (!html) return refs;
  const isTracker = trackerCheck(html);
  rewriteRemoteRefs(html, (raw, url) => {
    if (!refs.has(raw) && !isTracker(raw, url)) refs.set(raw, url);
    return raw;
  });
  return refs;
}
