// A linear walk over HTML for the text renderings (AI input, the text part of a sent message, a forwarded
// message without text part). It is not a sanitizer: it only tells text from tags, so the callers can turn
// blocks into lines. Every search moves forward and stops at the first unfinished construct, so the time is
// linear in the input whatever it holds (no backtracking pattern runs over the whole document).

export type HtmlToken =
  | { kind: 'text'; text: string }
  /** `name` is lower case, empty when the tag does not start with a letter; `attrs` is the raw rest. */
  | { kind: 'tag'; name: string; closing: boolean; attrs: string };

const TAG_NAME = /^(\/?)\s*([a-z][a-z0-9]*)?/i;
const closers = new Map<string, RegExp>();

function closer(name: string): RegExp {
  let re = closers.get(name);
  if (!re) {
    re = new RegExp(`</${name}\\s*>`, 'gi');
    closers.set(name, re);
  }
  return re;
}

/**
 * The text and tags of `html` in order. A comment is dropped; an element of `rawText` (style, script...) is
 * dropped with its content up to its end tag. An unclosed comment or raw-text element drops the rest of the
 * document, as a browser does; a `<` without a later `>` is text.
 */
export function* htmlTokens(html: string, rawText: ReadonlySet<string>): Generator<HtmlToken> {
  let pos = 0;
  while (pos < html.length) {
    const lt = html.indexOf('<', pos);
    if (lt < 0) break;
    if (lt > pos) yield { kind: 'text', text: html.slice(pos, lt) };
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      if (end < 0) return;
      pos = end + 3;
      continue;
    }
    const gt = html.indexOf('>', lt + 1);
    if (gt < 0) {
      pos = lt;
      break;
    }
    if (gt === lt + 1) {
      yield { kind: 'text', text: '<>' };
      pos = gt + 1;
      continue;
    }
    const inner = html.slice(lt + 1, gt);
    const m = TAG_NAME.exec(inner);
    const closing = m?.[1] === '/';
    const name = (m?.[2] ?? '').toLowerCase();
    pos = gt + 1;
    if (!closing && name && rawText.has(name)) {
      const re = closer(name);
      re.lastIndex = pos;
      const end = re.exec(html);
      if (!end) return;
      pos = end.index + end[0].length;
      continue;
    }
    yield { kind: 'tag', name, closing, attrs: inner.slice(m?.[0].length ?? 0) };
  }
  if (pos < html.length) yield { kind: 'text', text: html.slice(pos) };
}

/**
 * The text tidied up: blanks (the characters of `blanks`) at the end of each line removed, more than one
 * empty line in a row reduced to one, then trimmed.
 */
export function tidyLines(text: string, blanks: string): string {
  const lines = text.split('\n');
  for (const [i, line] of lines.entries()) {
    let end = line.length;
    while (end > 0 && blanks.includes(line[end - 1] as string)) end--;
    lines[i] = line.slice(0, end);
  }
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
