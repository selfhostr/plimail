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

const shared = (
  tags: string[],
  img: string[],
  extra: Record<string, string[]>,
  imgSchemes: string[] = ['https', 'data'],
): sanitizeHtml.IOptions => ({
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
  allowedSchemesByTag: { img: imgSchemes },
  transformTags: { a: composedAnchor },
  disallowedTagsMode: 'discard',
});

// A body may show a part of its own message by `cid:`: the quoted original of a forward or a reply keeps
// its inline images that way (the send drops a `cid:` no part of the message carries). A signature may not.
const COMPOSE_OPTIONS = shared(
  [...INLINE_AND_BLOCKS, 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'blockquote', 'pre', 'code', ...TABLES],
  ['src', 'alt', 'width', 'height', 'title'],
  { code: ['class'] },
  ['https', 'data', 'cid'],
);

// A signature is shown inside the app's own DOM (settings, the composer): no class (it would pick up the app's
// own styles) and only the style properties that dress text, cells and images, none that place or layer a
// box (position, z-index, transform, margin...), and no value that loads or computes anything.
const STYLE_VALUE = [/^(?!.*(?:url|image-set|expression|var|env|attr|calc)\s*\()[^;{}<>\\]*$/i];
const SIGNATURE_STYLES = Object.fromEntries(
  [
    'color',
    'background-color',
    'font',
    'font-family',
    'font-size',
    'font-style',
    'font-variant',
    'font-weight',
    'letter-spacing',
    'line-height',
    'text-align',
    'text-decoration',
    'text-transform',
    'vertical-align',
    'white-space',
    'width',
    'height',
    'max-width',
    'max-height',
    'min-width',
    'min-height',
    'border',
    'border-collapse',
    'border-color',
    'border-radius',
    'border-spacing',
    'border-style',
    'border-width',
    'border-top',
    'border-right',
    'border-bottom',
    'border-left',
    'padding',
    'padding-top',
    'padding-right',
    'padding-bottom',
    'padding-left',
  ].map((p) => [p, STYLE_VALUE]),
);

const signatureBase = shared(
  [...INLINE_AND_BLOCKS, 'h1', 'h2', 'h3', 'hr', ...TABLES],
  ['src', 'alt', 'width', 'height'],
  {},
);
const SIGNATURE_OPTIONS: sanitizeHtml.IOptions = {
  ...signatureBase,
  allowedAttributes: { ...(signatureBase.allowedAttributes as Record<string, string[]>), '*': ['style'] },
  allowedStyles: { '*': SIGNATURE_STYLES },
};

export const sanitizeComposeBody = (html: string): string =>
  html ? sanitizeHtml(html, COMPOSE_OPTIONS) : html;

export const sanitizeSignature = (html: string): string =>
  html ? sanitizeHtml(html, SIGNATURE_OPTIONS) : html;
