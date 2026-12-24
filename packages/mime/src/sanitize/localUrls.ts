// URLs an email may load, whatever the reader's image setting: an absolute http(s) URL (blocked or
// proxied at serve time), cid: and data:. Anything else is resolved by the browser against the
// page that shows the body, which is Plimail itself (the old frontend's same-origin srcdoc frame,
// the render route's page under /api/mail/messages/<id>/): `image?u=https%3A…` would reach this
// message's image proxy and fetch a remote image with images blocked, `attachments/2` would make a
// same-origin request. So in <img src> and srcset, background attributes, inline styles and <style>
// text, every other URL goes:
// - store time (sanitizeEmail): a relative or otherwise local reference is removed, and a
//   protocol-relative one (`//host/x`) is written as https;
// - serve time (dropLocalImageRefs), for bodies stored before: the same, except that a
//   protocol-relative reference stays for blockRemoteImages or proxyRemoteImages, and so does, with `held`, a
//   reference to an image storage took out of the body (`holdInlineImages`, ../store/inlineImages.ts), the URL of that
//   image once served. Any other `plimail-inline:` was written by the sender and goes like any other scheme.
// The test is an allowlist on the URL as written, so any spelling it does not recognize (entities,
// CSS escapes, control characters) fails closed. CSS whose text still loads such a URL once its
// escapes are decoded and comments skipped is dropped whole.
import { mapSrcset } from './remoteImages.ts';
import { type AttrEdit, editTag, type ScannedAttr, scanTags } from './tags.ts';
import { decodeAttr, encodeAttr, trimChars } from './text.ts';

/** `held`: as `serve`, in a body whose images storage took out: the references that start so stay. */
export type LocalUrlPass = 'store' | 'serve' | { held: string };

const KEPT = /^\s*(?:https?:\/\/|cid:|data:)/i;
const PROTOCOL_RELATIVE = /^\s*\/\//;
// The composer's own signature images (`mail.uploadSignatureImage`): a draft shows them by this
// path until sending inlines them. Loading one sends nothing anywhere.
const SIGNATURE_IMAGE =
  /^\s*\/api\/signature-images\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\s*$/i;

/**
 * What a reference may stay as: itself, its https form (a protocol-relative one at store time), or
 * null when it must go. Blank stays: it loads nothing.
 */
export function keptUrl(value: string, pass: LocalUrlPass): string | null {
  if (value.trim() === '' || KEPT.test(value) || SIGNATURE_IMAGE.test(value)) return value;
  if (typeof pass === 'object' && value.trimStart().startsWith(pass.held)) return value;
  if (PROTOCOL_RELATIVE.test(value)) return pass === 'store' ? `https:${value.trim()}` : value;
  return null;
}

const DROPPED = '\u0000';

/**
 * A srcset without its local candidates (protocol-relative ones rewritten at store time), or null
 * when none is left. A candidate goes with its descriptors, up to the next comma.
 */
export function keptSrcset(value: string, pass: LocalUrlPass): string | null {
  if (value.includes(DROPPED)) return null;
  let dropped = false;
  const marked = mapSrcset(value, (url) => {
    const kept = keptUrl(url, pass);
    if (kept === null) dropped = true;
    return kept ?? DROPPED;
  });
  if (!dropped) return marked;
  const out = trimChars(
    marked.split(new RegExp(`${DROPPED}[^,]*(?:,|$)`)).join(''),
    (c) => c === 0x2c || /\s/.test(String.fromCharCode(c)),
  );
  return out === '' ? null : out;
}

// --- CSS ---------------------------------------------------------------------------------------

// Each run of white space has one place to go: with `\s*` on both sides of a part that may be empty, a long run was split
// in every way, for minutes.
const URL_TOKEN = /url\(\s*(?:"([^"]*)"\s*|'([^']*)'\s*|([^\s"'()]+)\s*)?\)/gi;
const IMPORT_RULE =
  /@import\s*(?:url\(\s*(?:"([^"]*)"\s*|'([^']*)'\s*|([^\s"'()]+)\s*)?\)|"([^"]*)"|'([^']*)')[^;]*;?/gi;
// Functions whose quoted strings are image URLs.
const IMAGE_FUNCTION = /(?:-webkit-)?image-set\(|\bimage\(|\bsrc\(|cross-fade\(/gi;

// The quoted strings inside each image function, up to its matching `)`, mapped by `edit`.
function editImageFunctionStrings(css: string, edit: (value: string, quote: string) => string): string {
  let out = '';
  let pos = 0;
  IMAGE_FUNCTION.lastIndex = 0;
  for (let m = IMAGE_FUNCTION.exec(css); m; m = IMAGE_FUNCTION.exec(css)) {
    let k = IMAGE_FUNCTION.lastIndex;
    let depth = 1;
    out += css.slice(pos, k);
    while (k < css.length && depth > 0) {
      const c = css[k] ?? '';
      if (c === '"' || c === "'") {
        const close = css.indexOf(c, k + 1);
        const end = close === -1 ? css.length : close;
        out += edit(css.slice(k + 1, end), c);
        k = close === -1 ? css.length : close + 1;
        continue;
      }
      if (c === '(') depth += 1;
      else if (c === ')') depth -= 1;
      out += c;
      k += 1;
    }
    pos = k;
    IMAGE_FUNCTION.lastIndex = k;
  }
  return out + css.slice(pos);
}

// One pass over CSS as written: local url() emptied, local @imports dropped, local image-set()
// strings blanked, protocol-relative ones rewritten at store time.
function rewriteLocalCss(css: string, pass: LocalUrlPass): string {
  const withImports = css.replace(IMPORT_RULE, (rule, ...g: Array<string | undefined>) => {
    const target = g.slice(0, 5).find((v) => v !== undefined) ?? '';
    return keptUrl(target, pass) === null ? '' : rule;
  });
  const withUrls = withImports.replace(URL_TOKEN, (token, dq?: string, sq?: string, bare?: string) => {
    const value = dq ?? sq ?? bare ?? '';
    const kept = keptUrl(value, pass);
    if (kept === null) return 'url()';
    if (kept === value) return token;
    const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : '';
    return `url(${quote}${kept}${quote})`;
  });
  return editImageFunctionStrings(withUrls, (value, quote) => {
    const kept = keptUrl(value, pass);
    return `${quote}${kept ?? ''}${quote}`;
  });
}

// CSS as the browser's tokenizer sees it, for checking only: comments skipped, escapes decoded.
const decodedCss = (css: string): string => unescapedCss(css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ''));

/** CSS text with its escapes decoded. */
export function unescapedCss(css: string): string {
  return css
    .replace(/\\([0-9a-f]{1,6})[ \t\n\r\f]?/gi, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? String.fromCodePoint(cp) : '�';
    })
    .replace(/\\([^\n\r\f])/g, '$1');
}

// The end of CSS text closes whatever is open, as a browser reads it: `url(x` and `@import "x` load x.
const CLOSINGS = [')', '")', "')", '";', "';"];

/**
 * CSS (a <style> text or an inline style) without a local URL. '' when, once decoded, it would still
 * load one: a spelling the written-text pass cannot see, or a url() or string the end of the text
 * closes, so the whole of it goes.
 */
export function dropLocalCssUrls(css: string, pass: LocalUrlPass): string {
  if (!css) return css;
  const out = rewriteLocalCss(css, pass);
  const decoded = decodedCss(out);
  const check = pass === 'store' ? 'serve' : pass;
  return CLOSINGS.every((close) => rewriteLocalCss(decoded + close, check) === decoded + close) ? out : '';
}

// --- Serve time ----------------------------------------------------------------------------------

const URL_ATTRS = new Set(['src', 'background', 'poster']);

function styleEdit(attr: ScannedAttr, pass: LocalUrlPass): AttrEdit | null {
  const css = decodeAttr(attr.value);
  const next = dropLocalCssUrls(css, pass);
  if (next === css) return null;
  return next.trim() === '' ? { attr, raw: null } : { attr, raw: ` style="${encodeAttr(next)}"` };
}

/** A stored body with every local image or CSS reference removed (see the top of this file). */
export function dropLocalImageRefs(html: string, held?: string): string {
  if (!html) return html;
  const pass: LocalUrlPass = held ? { held } : 'serve';
  return scanTags(html, {
    tag(tag) {
      const edits: AttrEdit[] = [];
      for (const attr of tag.attrs) {
        if (URL_ATTRS.has(attr.name)) {
          if (keptUrl(decodeAttr(attr.value), pass) === null) edits.push({ attr, raw: null });
        } else if (attr.name === 'srcset') {
          if (keptSrcset(decodeAttr(attr.value), pass) === null) edits.push({ attr, raw: null });
        } else if (attr.name === 'style') {
          const edit = styleEdit(attr, pass);
          if (edit) edits.push(edit);
        }
      }
      return edits.length ? editTag(tag, edits) : undefined;
    },
    style: (css) => dropLocalCssUrls(css, pass),
  });
}
