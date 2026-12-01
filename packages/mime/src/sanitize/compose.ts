// HTML the user wrote: a composed body or a signature. Stricter than received mail (no <style>,
// https only), and a signature is stricter still, since it is shown inside the app's own DOM.
import sanitizeHtml from 'sanitize-html';
import { normalizeHref } from './email.ts';

// Links open in a new tab, without an opener or a referrer. The href is normalized before the
// scheme check runs: the composer autolinks a typed bare domain as http://, which would otherwise
// lose its href rather than become https.
const composedAnchor: sanitizeHtml.Transformer = (tagName, attribs) => {
  const out: Record<string, string> = { ...attribs, rel: 'noopener noreferrer', target: '_blank' };
  if (out.href !== undefined) {
    const href = normalizeHref(out.href);
    if (href === null) delete out.href;
    else out.href = href;
  }
  return { tagName, attribs: out };
};

const INLINE_AND_BLOCKS = [
  'a',
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'del',
  'p',
  'br',
  'div',
  'span',
  'img',
  'ul',
  'ol',
  'li',
];
const TABLES = ['table', 'thead', 'tbody', 'tr', 'th', 'td', 'font', 'center'];
const CELL = ['colspan', 'rowspan', 'align', 'valign'];

const shared = (tags: string[], img: string[], extra: Record<string, string[]>): sanitizeHtml.IOptions => ({
  allowedTags: tags,
  allowedAttributes: {
    '*': ['style', 'class'],
    a: ['href', 'target', 'rel'],
    img,
    font: ['color', 'size', 'face'],
    td: [...CELL, 'width', 'height', 'bgcolor'],
    th: CELL,
    table: ['width', 'cellpadding', 'cellspacing', 'border', 'align', 'bgcolor'],
    ...extra,
  },
  // Every scheme normalizeHref can emit, so no link survives without its destination.
  allowedSchemes: ['https', 'mailto', 'tel', 'sms', 'cid'],
  allowedSchemesByTag: { img: ['https', 'data'] },
  transformTags: { a: composedAnchor },
  disallowedTagsMode: 'discard',
});

const COMPOSE_OPTIONS = shared(
  [...INLINE_AND_BLOCKS, 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'blockquote', 'pre', 'code', ...TABLES],
  ['src', 'alt', 'width', 'height', 'title'],
  { code: ['class'] },
);

const SIGNATURE_OPTIONS = shared(
  [...INLINE_AND_BLOCKS, 'h1', 'h2', 'h3', 'hr', ...TABLES],
  ['src', 'alt', 'width', 'height'],
  {},
);

export const sanitizeComposeBody = (html: string): string =>
  html ? sanitizeHtml(html, COMPOSE_OPTIONS) : html;

export const sanitizeSignature = (html: string): string =>
  html ? sanitizeHtml(html, SIGNATURE_OPTIONS) : html;
