// Compose HTML helpers handed to `@plimail/smtp`: the sanitizers of `@plimail/mime` followed by
// `remoteOnly` (nothing in an outgoing message may load from Plimail), and a text rendering of compose
// HTML (body or signature) for the text part.
import { sanitizeComposeBody } from '@plimail/mime';
import type { HtmlTools } from '@plimail/smtp';
import { htmlTokens, tidyLines } from '../htmlText.ts';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code =
        name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const DROPPED = new Set(['script', 'style', 'head', 'title']);
const BLOCKS = new Set([
  'p',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'tr',
  'blockquote',
  'pre',
  'ul',
  'ol',
  'table',
]);
const HREF = /\bhref\s*=\s*(["'])(https?:[^"']*)\1/i;

/**
 * Readable text of compose HTML: blocks and `<br>` become line breaks, links keep their target. Linear in
 * the input (it also renders the HTML of a received message forwarded without a text part).
 */
export function composeHtmlToText(html: string): string {
  const out: string[] = [];
  // The link being read: its target and where its text starts in `out`.
  let link: { href: string; from: number } | undefined;
  for (const t of htmlTokens(html, DROPPED)) {
    if (t.kind === 'text') {
      out.push(t.text);
      continue;
    }
    if (t.name === 'a') {
      if (!t.closing && !link) {
        const href = HREF.exec(t.attrs)?.[2];
        if (href !== undefined) link = { href, from: out.length };
      } else if (t.closing && link) {
        const label = out.slice(link.from).join('').trim();
        if (label && label !== link.href) out.push(` (${link.href})`);
        link = undefined;
      }
    } else if (t.name === 'br') out.push('\n');
    else if (t.name === 'li') out.push(t.closing ? '\n' : '\n- ');
    else if (BLOCKS.has(t.name)) out.push('\n');
  }
  return tidyLines(decodeEntities(out.join('')), ' \t\u00a0');
}

// On sanitize-html output only: every attribute is double-quoted there, with `"`, `<`, `>` and `&`
// written as entities and every other entity decoded, so a tag ends at the first `>` and a value is what
// the browser would read. The patterns below are not safe on raw HTML.
const IMG_TAG = /<img\b[^>]*>/gi;
const TAG = /<[a-z][^>]*>/gi;
const SRC = /\ssrc="([^"]*)"/i;
const STYLE = /\sstyle="([^"]*)"/gi;
// A source an outgoing message may name: an absolute https URL (no backslash, which a browser reads as
// a slash), an inline data: image or a part of the message itself.
const KEPT_SRC = /^(?:https:\/\/[^\\]*|data:image\/[^\\]*|cid:[^\\]*)$/i;
// CSS that can load something: url() and the image functions.
const CSS_LOADER = /url\s*\(|image-set\s*\(|\bimage\s*\(|cross-fade\s*\(|element\s*\(/i;
const CSS_URL = /url\s*\(\s*['"]?\s*([^)'"\s]*)/gi;

const ATTR_ENTITIES: Record<string, string> = {
  '&quot;': '"',
  '&#39;': "'",
  '&lt;': '<',
  '&gt;': '>',
  '&amp;': '&',
};
const decodeAttr = (v: string) => v.replace(/&(?:quot|#39|lt|gt|amp);/g, (e) => ATTR_ENTITIES[e] ?? e);
const encodeAttr = (v: string) =>
  v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** CSS escapes decoded (`\72` is `r`, `\(` is `(`), as the CSS parser reads them. */
const decodeCss = (v: string) =>
  v
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '�';
    })
    .replace(/\\([^\n])/g, '$1');

/** Whether one declaration could load something that is not an https URL, a data: image or a cid. */
function declarationLoads(decl: string): boolean {
  const css = decodeCss(decl);
  if (!CSS_LOADER.test(css)) return false;
  if (/image-set\s*\(|\bimage\s*\(|cross-fade\s*\(|element\s*\(/i.test(css)) return true;
  for (const m of css.matchAll(CSS_URL)) if (!KEPT_SRC.test(m[1] ?? '')) return true;
  return false;
}

/**
 * The style attribute without the declarations that could load something local; the others (an Outlook
 * font named with CSS escapes, a colour) stay. Splitting on `;` may cut a quoted string, but every
 * piece holding a loader is checked, so nothing that loads survives; the attribute goes when empty.
 */
function cleanStyle(attr: string, value: string): string {
  const decls = decodeAttr(value).split(';');
  const kept = decls.filter((d) => !declarationLoads(d));
  if (kept.length === decls.length) return attr;
  const out = kept.join(';').trim();
  return out ? ` style="${encodeAttr(out)}"` : '';
}

/**
 * Sanitized compose HTML with nothing that would load from this server, for a message leaving it:
 * an `<img>` keeps only an https://, data:image or cid: source without backslash (a protocol-relative
 * one becomes https, any other image goes), and a style declaration that could load anything else (a
 * relative url(), image-set(), the same spelled with CSS escapes) is removed, the others kept. Run it after the sanitizer, never on raw HTML.
 */
export function remoteOnly(sanitized: string): string {
  if (!sanitized) return sanitized;
  return sanitized
    .replace(IMG_TAG, (tag) => {
      const src = SRC.exec(tag)?.[1]?.trim() ?? '';
      if (src.startsWith('//') && KEPT_SRC.test(`https:${src}`))
        return tag.replace(SRC, ` src="https:${src}"`);
      return KEPT_SRC.test(src) ? tag : '';
    })
    .replace(TAG, (tag) => tag.replace(STYLE, cleanStyle));
}

/** The compose body sanitizer of `@plimail/mime`, then `remoteOnly`. */
export const sanitizeOutgoing = (html: string): string => remoteOnly(sanitizeComposeBody(html));

export const htmlTools: HtmlTools = {
  sanitizeCompose: sanitizeOutgoing,
  toText: composeHtmlToText,
};
