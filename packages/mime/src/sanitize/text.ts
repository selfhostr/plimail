// Small string helpers shared by the sanitizer passes. Every search here moves forward only, so
// hostile input (thousands of unclosed openers) costs time in proportion to its length.

const needlePatterns = new Map<string, RegExp>();

// Case-insensitive indexOf for an ASCII needle, searched in the text itself. A lowercased copy
// would put positions in the wrong place once the text holds a character whose lowercase is
// longer (İ becomes two characters).
export function indexOfCi(text: string, needle: string, from = 0): number {
  let pattern = needlePatterns.get(needle);
  if (!pattern) {
    pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    needlePatterns.set(needle, pattern);
  }
  pattern.lastIndex = from;
  return pattern.exec(text)?.index ?? -1;
}

// Every `<name …>content</name>` span replaced by `replace(open, content, close)`. The opening
// tag ends at its first `>`, the content at the nearest closing tag. Once either is missing it is
// missing for every later opener too, so the scan stops there.
export function replaceElements(
  html: string,
  name: string,
  replace: (open: string, content: string, close: string) => string,
): string {
  const opener = new RegExp(`<${name}\\b`, 'gi');
  const closeTag = `</${name}>`;
  let out = '';
  let pos = 0;
  for (let m = opener.exec(html); m; m = opener.exec(html)) {
    const gt = html.indexOf('>', m.index);
    if (gt === -1) break;
    const close = indexOfCi(html, closeTag, gt + 1);
    if (close === -1) break;
    const end = close + closeTag.length;
    out +=
      html.slice(pos, m.index) +
      replace(html.slice(m.index, gt + 1), html.slice(gt + 1, close), html.slice(close, end));
    pos = end;
    opener.lastIndex = end;
  }
  return out + html.slice(pos);
}

// A URL attribute as the browser reads it: the URL standard drops every tab and line break inside
// it and trims C0 controls and spaces from both ends.
export function asBrowserUrl(value: string): string {
  return trimChars(value.replace(/[\t\n\r]/g, ''), (c) => c <= 0x20);
}

/**
 * `value` without the characters `drop` names (by code) at both ends. A loop, not a `[...]+$` pattern: that one starts
 * again at each character of a long run in the middle, and a stranger chooses the value.
 */
export function trimChars(value: string, drop: (code: number) => boolean): string {
  let start = 0;
  let end = value.length;
  while (start < end && drop(value.charCodeAt(start))) start++;
  while (end > start && drop(value.charCodeAt(end - 1))) end--;
  return value.slice(start, end);
}

export const upgradeHttp = (url: string): string =>
  url.startsWith('http://') ? `https://${url.slice(7)}` : url;

// The named references sanitize-html writes, and those a URL can be spelled with.
const NAMED: Record<string, string> = {
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
  amp: '&',
  tab: '\t',
  newline: '\n',
  bsol: '\\',
  sol: '/',
  colon: ':',
};

// Attribute text as sanitize-html writes it (double quotes, `"` `&` `<` `>` escaped), and back.
// Decoding reads every numeric reference too, as the HTML parser does (`&#x5c;` is a `\` to the
// browser, the `;` is optional), in one pass so `&amp;quot;` stays `&quot;`.
export function decodeAttr(value: string): string {
  return value.replace(
    /&(?:#(?:x0*([0-9a-f]{1,6})|0*([0-9]{1,7}));?|(quot|apos|lt|gt|amp|tab|newline|bsol|sol|colon);)/gi,
    (m, hex: string | undefined, dec: string | undefined, name: string | undefined) => {
      if (name !== undefined) return NAMED[name.toLowerCase()] ?? m;
      const cp = hex === undefined ? Number(dec) : Number.parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? String.fromCodePoint(cp) : '\uFFFD';
    },
  );
}

export function encodeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
