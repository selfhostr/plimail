// Compose HTML helpers handed to `@plimail/smtp`: the sanitizers of `@plimail/mime`, and a text
// rendering of compose HTML (body or signature) for the text part.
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

export const htmlTools: HtmlTools = {
  sanitizeCompose: sanitizeComposeBody,
  toText: composeHtmlToText,
};
