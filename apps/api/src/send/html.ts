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

/** Readable text of compose HTML: blocks and `<br>` become line breaks, links keep their target. */
export function composeHtmlToText(html: string): string {
  const text = html
    .replace(/<(script|style|head|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(
      /<a\b[^>]*\bhref\s*=\s*(["'])(https?:[^"']*)\1[^>]*>([\s\S]*?)<\/a>/gi,
      (_m, _q, href: string, inner: string) => {
        const label = inner.replace(/<[^>]*>/g, '').trim();
        return label && label !== href ? `${inner} (${href})` : inner;
      },
    )
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|pre|ul|ol|table)\s*>/gi, '\n')
    .replace(/<(p|div|h[1-6]|tr|blockquote|pre|ul|ol|table)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '');
  return decodeEntities(text)
    .replace(/[ \t ]+\n/g, '\n')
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
const KEPT_SRC = /^(?:https:|data:image\/|cid:)/i;
// CSS that can load something: url() and the image functions, and any escape (`u\72l(`), which could
// spell either. Comments cannot split a function name, so they need no special case.
const CSS_LOADER = /url\s*\(|image-set\s*\(|\bimage\s*\(|cross-fade\s*\(|element\s*\(|\\/i;
const CSS_URL = /url\s*\(\s*(?:&quot;|&#39;|['"])?\s*([^)'"&\s]*)/gi;

function styleLoadsLocal(style: string): boolean {
  if (!CSS_LOADER.test(style)) return false;
  if (/image-set\s*\(|\bimage\s*\(|cross-fade\s*\(|element\s*\(|\\/i.test(style)) return true;
  for (const m of style.matchAll(CSS_URL)) if (!KEPT_SRC.test(m[1] ?? '')) return true;
  return false;
}

/**
 * Sanitized compose HTML with nothing that would load from this server, for a message leaving it:
 * an `<img>` keeps only an https:, data:image or cid: source (a protocol-relative one becomes https,
 * any other image goes), and a style attribute that could load anything else (a relative url(),
 * image-set(), a CSS escape) is removed. Run it after the sanitizer, never on raw HTML.
 */
export function remoteOnly(sanitized: string): string {
  if (!sanitized) return sanitized;
  return sanitized
    .replace(IMG_TAG, (tag) => {
      const src = SRC.exec(tag)?.[1]?.trim() ?? '';
      if (src.startsWith('//')) return tag.replace(SRC, ` src="https:${src}"`);
      return KEPT_SRC.test(src) ? tag : '';
    })
    .replace(TAG, (tag) => tag.replace(STYLE, (attr, style: string) => (styleLoadsLocal(style) ? '' : attr)));
}

/** The compose body sanitizer of `@plimail/mime`, then `remoteOnly`. */
export const sanitizeOutgoing = (html: string): string => remoteOnly(sanitizeComposeBody(html));

export const htmlTools: HtmlTools = {
  sanitizeCompose: sanitizeOutgoing,
  toText: composeHtmlToText,
};
