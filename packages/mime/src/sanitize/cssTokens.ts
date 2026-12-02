// Remote URLs in CSS found the way the browser's CSS tokenizer finds them (CSS Syntax 3), escapes
// and comments included: `\75rl(`, `@\69mport`, `url(\68ttps://…)`, `"https\3a//…"`, a string
// continued over `\` and a line break, `@import/**/"…"`, a url( closed by the end of the text.
// Each URL is decoded, then classified by remoteUrl (WHATWG parsing). One forward pass, linear in
// the length of the CSS; everything it does not rewrite is copied as written.
import type { CssUrlRewrite, CssUrlToken } from './css.ts';
import { remoteUrl } from './remoteUrl.ts';

const isNewline = (c: string | undefined): boolean => c === '\n' || c === '\r' || c === '\f';
const isSpace = (c: string | undefined): boolean => c === ' ' || c === '\t' || isNewline(c);
const isHex = (c: string | undefined): boolean => c !== undefined && /^[0-9a-f]$/i.test(c);
const isNameStart = (c: string | undefined): boolean =>
  c !== undefined && (/^[a-z_]$/i.test(c) || c.charCodeAt(0) >= 0x80 || c === '\u0000');
const isName = (c: string | undefined): boolean => isNameStart(c) || (c !== undefined && /^[0-9-]$/.test(c));
// Code points that make an unquoted url( a bad url (which loads nothing).
const isNonPrintable = (c: string | undefined): boolean => {
  if (c === undefined) return false;
  const code = c.charCodeAt(0);
  return code <= 0x08 || code === 0x0b || (code >= 0x0e && code <= 0x1f) || code === 0x7f;
};

// Functions whose quoted strings are image URLs.
const IMAGE_SET_FUNCTIONS = new Set(['image-set', '-webkit-image-set', 'image', 'src']);

// What a remote @import becomes when the rewrite drops it: a comment, so the text on either side
// cannot join into a new token (`\7` before it and `5rl(` after it would read as `\75rl(`).
const DROPPED = '/**/';

export function rewriteEscapedCssUrls(css: string, rewrite: CssUrlRewrite): string {
  const n = css.length;

  const validEscape = (i: number): boolean => css[i] === '\\' && !isNewline(css[i + 1]);

  // The escape at `i` (a valid one): the character it stands for and the index past it.
  const escapeAt = (i: number): [string, number] => {
    const j = i + 1;
    if (j >= n) return ['�', j];
    if (!isHex(css[j])) {
      const cp = css.codePointAt(j) ?? 0xfffd;
      const ch = String.fromCodePoint(cp);
      return [ch, j + ch.length];
    }
    let k = j;
    while (k < n && k - j < 6 && isHex(css[k])) k += 1;
    const cp = Number.parseInt(css.slice(j, k), 16);
    if (css[k] === '\r' && css[k + 1] === '\n') k += 2;
    else if (isSpace(css[k])) k += 1;
    const ok = cp !== 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff);
    return [ok ? String.fromCodePoint(cp) : '�', k];
  };

  const startsIdent = (i: number): boolean => {
    const c = css[i];
    if (c === '-') return isNameStart(css[i + 1]) || css[i + 1] === '-' || validEscape(i + 1);
    return isNameStart(c) || validEscape(i);
  };

  // The ident at `i`, decoded, and the index past it.
  const ident = (i: number): [string, number] => {
    let name = '';
    let k = i;
    while (k < n) {
      if (isName(css[k])) {
        name += css[k];
        k += 1;
      } else if (validEscape(k)) {
        const [ch, next] = escapeAt(k);
        name += ch;
        k = next;
      } else break;
    }
    return [name, k];
  };

  // The string token opening at `i`: its decoded value, where its raw text ends (before the
  // closing quote) and the index past it. An unescaped line break ends it (a bad string).
  const string = (i: number): { value: string; valueEnd: number; end: number } => {
    const quote = css[i];
    let value = '';
    let k = i + 1;
    while (k < n) {
      const c = css[k];
      if (c === quote) return { value, valueEnd: k, end: k + 1 };
      if (isNewline(c)) return { value, valueEnd: k, end: k };
      if (c === '\\') {
        if (k + 1 >= n) k += 1;
        else if (css[k + 1] === '\r' && css[k + 2] === '\n') k += 3;
        else if (isNewline(css[k + 1])) k += 2;
        else {
          const [ch, next] = escapeAt(k);
          value += ch;
          k = next;
        }
      } else {
        value += c;
        k += 1;
      }
    }
    return { value, valueEnd: n, end: n };
  };

  const skipSpace = (i: number): number => {
    let k = i;
    while (k < n && isSpace(css[k])) k += 1;
    return k;
  };

  // The url( whose name starts at `start` and whose `(` ends at `open`: its decoded value and
  // token, `open` when it continues as a function holding a string (no closing `)` right
  // after), or null for a bad url, with `end` past what was consumed either way.
  const urlAt = (
    start: number,
    open: number,
  ): { value: string | null; end: number; token: CssUrlToken; open: boolean } => {
    const j = skipSpace(open);
    const token = (valueStart: number, valueEnd: number, end: number): CssUrlToken => ({
      text: css.slice(start, end),
      before: css.slice(start, valueStart),
      value: css.slice(valueStart, valueEnd),
      after: css.slice(valueEnd, end),
    });
    if (css[j] === '"' || css[j] === "'") {
      const s = string(j);
      const k = skipSpace(s.end);
      const closed = css[k] === ')';
      const end = closed ? k + 1 : s.end;
      return { value: s.value, end, token: token(j + 1, s.valueEnd, end), open: !closed };
    }
    let value = '';
    let k = j;
    for (;;) {
      if (k >= n) return { value, end: n, token: token(j, n, n), open: false };
      const c = css[k];
      if (c === ')') return { value, end: k + 1, token: token(j, k, k + 1), open: false };
      if (isSpace(c)) {
        const m = skipSpace(k);
        if (m >= n) return { value, end: n, token: token(j, k, n), open: false };
        if (css[m] === ')') return { value, end: m + 1, token: token(j, k, m + 1), open: false };
        break;
      }
      if (c === '"' || c === "'" || c === '(' || isNonPrintable(c)) break;
      if (c === '\\') {
        if (!validEscape(k)) break;
        const [ch, next] = escapeAt(k);
        value += ch;
        k = next;
      } else {
        value += c;
        k += 1;
      }
    }
    // A bad url: its remnants run to the next `)` (escapes skipped) and nothing loads.
    while (k < n && css[k] !== ')') k = validEscape(k) ? escapeAt(k)[1] : k + 1;
    const end = Math.min(k + 1, n);
    return { value: null, end, token: token(j, j, end), open: false };
  };

  // `;` searched forward only, so many @imports without one cost no rescans.
  let semiFrom = -1;
  let semiAt = -1;
  const nextSemi = (from: number): number => {
    if (semiFrom === -1 || from < semiFrom || (semiAt !== -1 && semiAt < from)) {
      semiFrom = from;
      semiAt = css.indexOf(';', from);
    }
    return semiAt;
  };

  let out = '';
  let pos = 0;
  const parens: boolean[] = []; // one per open `(`: whether it opened an image-set()
  let inImageSet = 0;
  const open = (imageSet: boolean) => {
    parens.push(imageSet);
    if (imageSet) inImageSet += 1;
  };
  const replace = (start: number, end: number, text: string) => {
    out += css.slice(pos, start) + text;
    pos = end;
  };

  let i = 0;
  while (i < n) {
    const c = css[i];
    if (c === '/' && css[i + 1] === '*') {
      const close = css.indexOf('*/', i + 2);
      i = close === -1 ? n : close + 2;
    } else if (c === '"' || c === "'") {
      const s = string(i);
      const url = inImageSet > 0 ? remoteUrl(s.value) : null;
      if (url !== null) {
        const token = {
          text: css.slice(i, s.end),
          before: c,
          value: css.slice(i + 1, s.valueEnd),
          after: css.slice(s.valueEnd, s.end),
        };
        replace(i, s.end, rewrite('string', url, token));
      }
      i = s.end;
    } else if (c === '@' && startsIdent(i + 1)) {
      const at = i;
      const [name, afterName] = ident(i + 1);
      i = afterName;
      if (name.toLowerCase() !== 'import') continue;
      // The target: the first token after any whitespace and comments.
      let j = afterName;
      for (;;) {
        j = skipSpace(j);
        if (css[j] !== '/' || css[j + 1] !== '*') break;
        const close = css.indexOf('*/', j + 2);
        j = close === -1 ? n : close + 2;
      }
      let target: string | null = null;
      let targetEnd = j;
      if (css[j] === '"' || css[j] === "'") {
        const s = string(j);
        target = s.value;
        targetEnd = s.end;
      } else if (startsIdent(j)) {
        const [fn, paren] = ident(j);
        if (fn.toLowerCase() === 'url' && css[paren] === '(') {
          const u = urlAt(j, paren + 1);
          target = u.value;
          targetEnd = u.end;
        }
      }
      const url = target === null ? null : remoteUrl(target);
      if (url === null) continue;
      const semi = nextSemi(targetEnd);
      const end = semi === -1 ? n : semi + 1;
      const text = css.slice(at, end);
      const replacement = rewrite('import', url, { text, before: text, value: '', after: '' });
      replace(at, end, replacement === '' ? DROPPED : replacement);
      i = end;
    } else if (startsIdent(i)) {
      const [name, afterName] = ident(i);
      if (css[afterName] !== '(') {
        i = afterName;
        continue;
      }
      const fn = name.toLowerCase();
      if (fn === 'url') {
        const u = urlAt(i, afterName + 1);
        const url = u.value === null ? null : remoteUrl(u.value);
        if (url !== null) replace(i, u.end, rewrite('url', url, u.token));
        if (u.open) open(false);
        i = u.end;
      } else {
        open(IMAGE_SET_FUNCTIONS.has(fn));
        i = afterName + 1;
      }
    } else {
      if (c === '(') open(false);
      else if (c === ')' && parens.pop()) inImageSet -= 1;
      i += 1; // a `\` here is a lone delimiter (it comes before a line break)
    }
  }
  return out + css.slice(pos);
}
