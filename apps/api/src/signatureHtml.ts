// The signature sanitizer of specs/api/signatures.md#sanitizing: `sanitizeSignature` from @plimail/mime
// (tag and attribute allowlist, https-only links, `rel` and `target`), plus the two image rules that
// belong to this API and not to the mime package: a protocol-relative `src` becomes https, and the only
// relative `src` kept is an uploaded signature image.
import { sanitizeSignature } from '@plimail/mime';

const UPLOADED_IMAGE =
  /^\/api\/signature-images\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// sanitize-html writes every attribute double-quoted, so the output can be rewritten with a pattern.
const IMG_TAG = /<img\b[^>]*>/gi;
const SRC_ATTR = /\s+src="([^"]*)"/i;

function fixImage(tag: string): string {
  return tag.replace(SRC_ATTR, (whole, src: string) => {
    if (/^(https:|data:)/i.test(src)) return whole;
    if (src.startsWith('//')) return ` src="https:${src}"`;
    if (UPLOADED_IMAGE.test(src)) return whole;
    return '';
  });
}

export function sanitizeSignatureHtml(html: string): string {
  const clean = sanitizeSignature(html);
  return clean ? clean.replace(IMG_TAG, fixImage) : clean;
}
