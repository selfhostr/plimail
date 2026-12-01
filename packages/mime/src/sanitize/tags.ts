// A scanner for HTML that sanitizeEmail produced (or the old backend stored): start tags with their
// attributes located, comments and end tags passed over, <style> text handed to its own callback.
// It is not an HTML parser and does not need to be: that markup is well formed, with every value
// quoted and escaped. It tolerates single-quoted and unquoted values too. One pass, linear.
import { sealStyleText } from './css.ts';
import { indexOfCi } from './text.ts';

export interface ScannedAttr {
  name: string; // lowercased
  value: string; // as written, entities and all
  quote: '"' | "'" | '';
  start: number; // index in the tag text of the whitespace before the name
  valueStart: number; // index in the tag text where `value` begins (-1 when there is no value)
  end: number; // index in the tag text past the value and its closing quote
}

export interface ScannedTag {
  name: string; // lowercased
  text: string; // the whole start tag
  attrs: ScannedAttr[];
}

export interface TagVisitor {
  // The replacement for a start tag, or undefined to keep it.
  tag?: (tag: ScannedTag) => string | undefined;
  // The replacement for the text of a <style> element; the result is sealed.
  style?: (css: string) => string;
}

const isSpace = (c: string | undefined): boolean =>
  c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';
const isAlpha = (c: string | undefined): boolean => c !== undefined && /[a-z]/i.test(c);

// The start tag at `at` (which holds `<` and a letter): its parsed form and the index past it.
function readTag(html: string, at: number): { tag: ScannedTag; end: number } {
  let i = at + 1;
  while (i < html.length && !isSpace(html[i]) && html[i] !== '>' && html[i] !== '/') i += 1;
  const name = html.slice(at + 1, i).toLowerCase();
  const attrs: ScannedAttr[] = [];
  for (;;) {
    const start = i;
    while (i < html.length && (isSpace(html[i]) || html[i] === '/')) i += 1;
    if (i >= html.length || html[i] === '>') break;
    const nameStart = i;
    while (i < html.length && !isSpace(html[i]) && html[i] !== '>' && html[i] !== '=' && html[i] !== '/')
      i += 1;
    if (i === nameStart) i += 1; // a stray `=`: skip it
    const attrName = html.slice(nameStart, i).toLowerCase();
    let j = i;
    while (j < html.length && isSpace(html[j])) j += 1;
    if (html[j] !== '=') {
      attrs.push({ name: attrName, value: '', quote: '', start: start - at, valueStart: -1, end: i - at });
      continue;
    }
    j += 1;
    while (j < html.length && isSpace(html[j])) j += 1;
    const q = html[j];
    if (q === '"' || q === "'") {
      const close = html.indexOf(q, j + 1);
      const valueEnd = close === -1 ? html.length : close;
      attrs.push({
        name: attrName,
        value: html.slice(j + 1, valueEnd),
        quote: q,
        start: start - at,
        valueStart: j + 1 - at,
        end: Math.min(valueEnd + 1, html.length) - at,
      });
      i = Math.min(valueEnd + 1, html.length);
    } else {
      let k = j;
      while (k < html.length && !isSpace(html[k]) && html[k] !== '>') k += 1;
      attrs.push({
        name: attrName,
        value: html.slice(j, k),
        quote: '',
        start: start - at,
        valueStart: j - at,
        end: k - at,
      });
      i = k;
    }
  }
  const end = Math.min(i + 1, html.length);
  return { tag: { name, text: html.slice(at, end), attrs }, end };
}

export function scanTags(html: string, visitor: TagVisitor): string {
  let out = '';
  let pos = 0; // copied up to here
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    if (html.startsWith('<!--', lt)) {
      const close = html.indexOf('-->', lt + 4);
      i = close === -1 ? html.length : close + 3;
      continue;
    }
    if (html[lt + 1] === '/' || html[lt + 1] === '!' || html[lt + 1] === '?') {
      const close = html.indexOf('>', lt + 1);
      i = close === -1 ? html.length : close + 1;
      continue;
    }
    if (!isAlpha(html[lt + 1])) {
      i = lt + 1;
      continue;
    }
    const { tag, end } = readTag(html, lt);
    const replaced = visitor.tag?.(tag);
    if (replaced !== undefined && replaced !== tag.text) {
      out += html.slice(pos, lt) + replaced;
      pos = end;
    }
    i = end;
    if (tag.name === 'style') {
      const close = indexOfCi(html, '</style', end);
      const cssEnd = close === -1 ? html.length : close;
      if (visitor.style) {
        const css = html.slice(end, cssEnd);
        const rewritten = visitor.style(css);
        if (rewritten !== css) {
          out += html.slice(pos, end) + sealStyleText(rewritten);
          pos = cssEnd;
        }
      }
      i = cssEnd;
    }
  }
  return out + html.slice(pos);
}

export interface AttrEdit {
  attr: ScannedAttr;
  // The new value, written as given (already encoded), keeping the attribute's quote; or the whole
  // new attribute text (`raw`) including its leading space; or null to remove the attribute.
  value?: string;
  raw?: string | null;
}

// The tag text with the edits applied, the rest of it byte for byte as it was.
export function editTag(tag: ScannedTag, edits: AttrEdit[]): string {
  const sorted = [...edits].sort((a, b) => a.attr.start - b.attr.start);
  let out = '';
  let pos = 0;
  for (const edit of sorted) {
    const { attr } = edit;
    if (edit.value !== undefined && attr.valueStart !== -1) {
      const q = attr.quote || '"';
      const from = attr.quote ? attr.valueStart - 1 : attr.valueStart;
      out += `${tag.text.slice(pos, from)}${q}${edit.value}${q}`;
    } else {
      out += tag.text.slice(pos, attr.start) + (edit.raw ?? '');
    }
    pos = attr.end;
  }
  return out + tag.text.slice(pos);
}
