// Just enough of the Sieve grammar (RFC 5228 section 2) to tell code from strings and comments:
// where a script's leading `require` commands end, and which `#` lines are real comments rather
// than text inside a string a user typed. It never rewrites anything.

export type SieveToken =
  | { type: 'comment'; start: number; end: number; lineStart: boolean }
  | { type: 'string'; start: number; end: number; value: string }
  | { type: 'word'; start: number; end: number; value: string }
  | { type: 'punct'; start: number; end: number; value: string };

const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\r' || c === '\n';
const isWordChar = (c: string) => /[A-Za-z0-9_:]/.test(c);

/** Tokens of a script. An unterminated string or comment runs to the end of the text. */
export function lex(src: string): SieveToken[] {
  const out: SieveToken[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i] as string;
    if (isSpace(c)) {
      i++;
      continue;
    }
    const start = i;
    if (c === '#') {
      const nl = src.indexOf('\n', i);
      i = nl === -1 ? n : nl + 1;
      out.push({ type: 'comment', start, end: i, lineStart: start === 0 || src[start - 1] === '\n' });
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const close = src.indexOf('*/', i + 2);
      i = close === -1 ? n : close + 2;
      out.push({ type: 'comment', start, end: i, lineStart: false });
      continue;
    }
    if (c === '"') {
      let value = '';
      i++;
      while (i < n && src[i] !== '"') {
        if (src[i] === '\\' && i + 1 < n) i++;
        value += src[i];
        i++;
      }
      i = Math.min(i + 1, n);
      out.push({ type: 'string', start, end: i, value });
      continue;
    }
    if (isWordChar(c)) {
      while (i < n && isWordChar(src[i] as string)) i++;
      const value = src.slice(start, i);
      if (value.toLowerCase() === 'text:') {
        // multi-line string: rest of the line, then lines up to one that is a lone "."
        let nl = src.indexOf('\n', i);
        let text = '';
        while (nl !== -1) {
          const lineStart = nl + 1;
          const next = src.indexOf('\n', lineStart);
          const line = src.slice(lineStart, next === -1 ? n : next).replace(/\r$/, '');
          if (line === '.') {
            i = next === -1 ? n : next + 1;
            break;
          }
          text += `${line.startsWith('..') ? line.slice(1) : line}\n`;
          nl = next;
        }
        if (nl === -1) i = n;
        out.push({ type: 'string', start, end: i, value: text });
        continue;
      }
      out.push({ type: 'word', start, end: i, value });
      continue;
    }
    i++;
    out.push({ type: 'punct', start, end: i, value: c });
  }
  return out;
}

/**
 * The offset right after the script's leading comments and `require` commands, at a line start:
 * where commands can go without putting a `require` after them. 0 when the script has none.
 */
export function preludeEnd(src: string, tokens: SieveToken[] = lex(src)): number {
  let end = 0;
  let i = 0;
  for (;;) {
    while (tokens[i]?.type === 'comment') i++;
    const t = tokens[i];
    if (t?.type !== 'word' || t.value.toLowerCase() !== 'require') break;
    let j = i + 1;
    for (; j < tokens.length; j++) {
      const k = tokens[j] as SieveToken;
      if (k.type === 'word' || (k.type === 'punct' && !['[', ']', ','].includes(k.value))) break;
    }
    const semi = tokens[j];
    if (semi?.type !== 'punct' || semi.value !== ';') break;
    end = semi.end;
    i = j + 1;
  }
  if (end === 0) return 0;
  // the rest of that line goes with it when it holds only spaces or a comment
  const nl = src.indexOf('\n', end);
  const rest = src.slice(end, nl === -1 ? src.length : nl);
  if (/^[ \t\r]*(#[^\n]*)?$/.test(rest)) return nl === -1 ? src.length : nl + 1;
  return end;
}
