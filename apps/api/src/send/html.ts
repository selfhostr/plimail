// Compose HTML helpers handed to `@plimail/smtp`: the sanitizers of `@plimail/mime` followed by
// `remoteOnly` (nothing in an outgoing message may load from Plimail), and a text rendering of compose
// HTML (body or signature) for the text part.
import { sanitizeComposeBody } from '@plimail/mime';
import type { HtmlTools } from '@plimail/smtp';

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

/**
 * Replaces the tags `tag` finds. Such an expression looks for the next ">" from each "<": what follows the last one
 * holds no tag and is kept from it, or a text full of "<" would be read again from each of them.
 */
function replaceTags(html: string, tag: RegExp, by: string): string {
  const last = html.lastIndexOf('>') + 1;
  return html.slice(0, last).replace(tag, by) + html.slice(last);
}

/** Drops `<name ...>...</name>`, content included, for each of `names`; one that is never closed stays. In one pass. */
function dropElements(html: string, names: readonly string[]): string {
  // Where the next closing tag of each name is; null once there is none left, so that it is looked for only once.
  const close = new Map<string, { at: number; end: number } | null>();
  let out = '';
  let from = 0;
  for (const m of html.matchAll(new RegExp(`<(${names.join('|')})\\b`, 'gi'))) {
    if (m.index < from) continue;
    const name = (m[1] as string).toLowerCase();
    let next = close.get(name);
    if (next !== null && (next === undefined || next.at <= m.index)) {
      const closing = new RegExp(`</${name}\\s*>`, 'gi');
      closing.lastIndex = m.index;
      const found = closing.exec(html);
      next = found ? { at: found.index, end: closing.lastIndex } : null;
      close.set(name, next);
    }
    if (!next) continue;
    out += html.slice(from, m.index);
    from = next.end;
  }
  return out + html.slice(from);
}

/** Writes the address of each link after its text, unless the text is the address. In one pass. */
function spellLinks(html: string): string {
  // ASCII only: lower-casing other letters can change the length, and the places would no longer match.
  const lower = html.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
  let out = '';
  let from = 0;
  let close = 0;
  while (from < html.length) {
    const open = lower.indexOf('<a', from);
    const end = open === -1 ? -1 : html.indexOf('>', open);
    // Looked for again only once passed: many links before one far closing tag must not each read up to it.
    if (end !== -1 && close < end) close = lower.indexOf('</a>', end);
    if (end === -1 || close === -1) break;
    const href = /^<a\s(?:[^>]*\s)?href\s*=\s*(["'])(https?:[^"']*)\1/i.exec(
      html.slice(open, Math.min(end, open + 8_192)),
    );
    if (!href) {
      out += html.slice(from, end + 1);
      from = end + 1;
      continue;
    }
    const inner = html.slice(end + 1, close);
    const label = replaceTags(inner, /<[^>]*>/g, '').trim();
    out += html.slice(from, open) + (label && label !== href[2] ? `${inner} (${href[2]})` : inner);
    from = close + 4;
  }
  return out + html.slice(from);
}

/**
 * Readable text of a mail's HTML: blocks and `<br>` become line breaks, links keep their target. A stranger's own HTML
 * comes here too (a forward, a quote), so every step reads it once.
 */
export function composeHtmlToText(html: string): string {
  let text = dropElements(html, ['script', 'style', 'head', 'title']).replace(/<br\s*\/?>/gi, '\n');
  text = spellLinks(text);
  text = replaceTags(text, /<li\b[^>]*>/gi, '\n- ');
  text = text.replace(/<\/(p|div|h[1-6]|li|tr|blockquote|pre|ul|ol|table)\s*>/gi, '\n');
  text = replaceTags(text, /<(p|div|h[1-6]|tr|blockquote|pre|ul|ol|table)\b[^>]*>/gi, '\n');
  text = replaceTags(text, /<[^>]*>/g, '');
  return decodeEntities(text)
    .replace(/[ \t\u00a0]+/g, (run, at: number, all: string) => (all[at + run.length] === '\n' ? '' : run))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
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
