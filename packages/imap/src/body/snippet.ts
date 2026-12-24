// The preview line stored with a message: up to 200 characters of what the reader would see first.
// Behaviour follows the old backend's snippetFromBody. The HTML side is a streaming parser (linear by
// construction), and every regex below is written so hostile bodies cannot make it backtrack.
import { c1ToWindows1252 } from '@plimail/mime';
import { Parser } from 'htmlparser2';

const SNIPPET_LENGTH = 200;
const SKIP_TAGS = new Set(['script', 'style', 'head', 'title', 'noscript']);
/** Stop reading after this many visible characters: comfortably more than the snippet needs. */
const VISIBLE_CAP = 260;

// Zero-width and filler characters marketers put in "preheader killers".
const INVISIBLE = new RegExp(
  [
    0x00ad, 0x034f, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x2007, 0x2060, 0x2061, 0x2062, 0x2063, 0x2064,
    0xfeff,
  ]
    .map((n) => String.fromCodePoint(n))
    .join('|'),
  'g',
);

const NAMED_ENTITIES: Record<string, string> = {
  hellip: '…',
  mldr: '…',
  mdash: '—',
  ndash: '–',
  minus: '−',
  lsquo: '‘',
  rsquo: '’',
  sbquo: '‚',
  ldquo: '“',
  rdquo: '”',
  bdquo: '„',
  bull: '•',
  middot: '·',
  laquo: '«',
  raquo: '»',
  lsaquo: '‹',
  rsaquo: '›',
  trade: '™',
  reg: '®',
  copy: '©',
  deg: '°',
  micro: 'µ',
  euro: '€',
  pound: '£',
  yen: '¥',
  cent: '¢',
  times: '×',
  divide: '÷',
  plusmn: '±',
  frac12: '½',
  frac14: '¼',
  frac34: '¾',
  rarr: '→',
  larr: '←',
  uarr: '↑',
  darr: '↓',
  harr: '↔',
  thinsp: ' ',
  ensp: ' ',
  emsp: ' ',
  hairsp: ' ',
  nnbsp: ' ',
  shy: '',
  zwnj: '',
  zwj: '',
  lrm: '',
  rlm: '',
};

/** A named entity, or a space for one we do not know so `&foo;` never litters a preview. */
const namedEntity = (_: string, name: string): string => NAMED_ENTITIES[name.toLowerCase()] ?? ' ';

// Safe against crafted code points (&#99999999;). &#128; to &#159; are windows-1252, as HTML reads them
// (and as htmlparser2 does on the HTML side): &#146; is a right single quote.
const codePoint = (n: number): string =>
  n > 0 && n <= 0x10ffff ? c1ToWindows1252(String.fromCodePoint(n)) : ' ';

// C0 and C1 controls other than the whitespace the previews already collapse: a safety net for a byte
// no decoder should have let through.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
const CONTROLS = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f]/g;

/** The stored preview: no control character, and no half of a surrogate pair left by the length cut. */
function finish(snippet: string): string {
  const clean = snippet.replace(CONTROLS, '');
  const out = clean === snippet ? clean : clean.replace(/\s+/g, ' ').trim();
  return out.replace(/[\uD800-\uDBFF]$/, '');
}

/** A text/plain part that is really an HTML document. Only the head is scanned. */
function looksLikeHtml(text: string): boolean {
  const head = text.slice(0, 2048);
  if (/^\s*<(?:!doctype|html|head|body)[\s>]/i.test(head)) return true;
  if (/<[a-z][a-z0-9]*\s[^>]*=[^>]*>/i.test(head)) return true;
  if (/<(?:style|script)[\s>]/i.test(head)) return true;
  return (head.match(/<\/[a-z][a-z0-9]*\s*>/gi)?.length ?? 0) >= 3;
}

/** Lossy text/plain conversions keep markup while the sibling HTML still has the text. */
const isDegenerateText = (text: string): boolean =>
  /<!--/.test(text) || /<\/[a-z][a-z0-9:-]*\s*>/i.test(text) || /^\s*(?:\(\s*\)|\[\s*\]|<\s*>)/.test(text);

// The raw HTML of a stranger: htmlparser2 pays the depth of the tree at each start tag (../../../mime html5.ts), and a
// preview never needs what comes after this many.
const MAX_TAGS = 5_000;

function visibleHtmlText(html: string): string {
  let out = '';
  let skipDepth = 0;
  let visible = 0;
  let done = false;
  let tags = 0;
  const separate = () => {
    if (out && !/\s$/.test(out)) out += ' ';
  };
  const parser = new Parser(
    {
      onopentag(name) {
        if (++tags >= MAX_TAGS) done = true;
        if (SKIP_TAGS.has(name)) skipDepth++;
        else if (!skipDepth) separate();
      },
      onclosetag(name) {
        if (SKIP_TAGS.has(name)) {
          if (skipDepth) skipDepth--;
        } else if (!skipDepth) separate();
      },
      ontext(text) {
        if (skipDepth || done) return;
        const clean = text.replace(INVISIBLE, '');
        if (!clean) return;
        if (/^\s*$/.test(clean)) {
          separate();
          return;
        }
        out += clean;
        visible += clean.replace(/\s+/g, '').length;
        if (visible >= VISIBLE_CAP) done = true;
      },
    },
    { decodeEntities: true, lowerCaseTags: true },
  );
  try {
    const chunk = 16384;
    for (let i = 0; i < html.length && !done; i += chunk) parser.write(html.slice(i, i + chunk));
    parser.end();
  } catch {
    // keep whatever was read before the parser gave up
  }
  return out;
}

export function snippetFromHtml(html: string): string {
  return visibleHtmlText(html)
    .replace(/##[^#]*##/g, '') // unrendered ##marker## placeholders
    .replace(INVISIBLE, '')
    .replace(/(?<=^|\s)([=_*#~-])\1{3,}(?=\s|$)/g, '') // decorative divider runs
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, SNIPPET_LENGTH);
}

function snippetFromPlain(plain: string): string {
  let cleaned = plain
    // [image: alt] placeholders; the second branch puts an unclosed one back unchanged (stays linear)
    .replace(/\[image:[^\]]*\]|(\[image:[^\]]*)/gi, '$1');
  // CSS blocks (a declaration separator tells them from prose braces); the gate skips brace-free bodies
  if (cleaned.includes('{')) {
    cleaned = cleaned.replace(/(?<=^|[\s{}<>])[^\s{}<>][^{}<>]{0,160}\{(?=[^{}]*[:;])[^{}]*\}/g, ' ');
  }
  cleaned = cleaned
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/<\/[a-z][a-z0-9:-]*\s*>/gi, ' ')
    // Markdown [label](url) keeps the label; a partial link is put back unchanged
    .replace(/\[([^\]\r\n]*)\]\([^)\r\n]*\)|(\[[^\]\r\n]*(?:\](?:\([^)\r\n]*)?)?)/g, '$1$2')
    .replace(/(?:https?:\/\/|mailto:)[^\s<>()[\]]+/gi, '')
    .replace(/(?<![\w@.])www\.[^\s<>()[\]]+/gi, '')
    // entities before the bracket collapse: an unknown one becomes a space and can empty a wrapper
    .replace(/&#x([0-9A-Fa-f]{1,8});/g, (_, h: string) => codePoint(Number.parseInt(h, 16)))
    .replace(/&#([0-9]{1,10});/g, (_, d: string) => codePoint(Number.parseInt(d, 10)))
    .replace(/&([a-z][a-z0-9]*);/gi, namedEntity)
    .replace(INVISIBLE, '')
    .replace(/\(\s*\)|\[\s*\]|<\s*>/g, ' ')
    .replace(/(?<=^|\s)[*_]{2,}(?=\s|$)/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(?<=^|\s)([=_*#~-])\1{3,}(?=\s|$)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  cleaned = cleaned.slice(0, SNIPPET_LENGTH);
  return cleaned;
}

export function snippetFromBody(text: string | null, html: string | null): string {
  return finish(rawSnippet(text, html));
}

function rawSnippet(text: string | null, html: string | null): string {
  let plain = text;
  // HTML shipped in the text/plain part goes through the HTML reader, or the markup becomes the preview
  if (plain && looksLikeHtml(plain)) {
    const stripped = snippetFromHtml(plain);
    if (stripped) return stripped;
    plain = null;
  }
  if (html && plain && isDegenerateText(plain)) {
    const stripped = snippetFromHtml(html);
    if (stripped) return stripped;
  }
  if (plain) {
    const cleaned = snippetFromPlain(plain);
    if (cleaned) return cleaned;
    // the text was only image placeholders: fall through to the HTML
  }
  return html ? snippetFromHtml(html) : '';
}
