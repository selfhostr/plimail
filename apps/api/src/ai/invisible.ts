// Characters nobody sees, taken out of what goes to a model and of what comes back from it. A mail can carry
// instructions written with them, and an answer could carry away what the assistant read, in a text that looks clean
// to whoever sends it. The joiners that emoji and some scripts need are kept where they mean something, and only there.

/**
 * Soft hyphen, grapheme joiner, Arabic letter mark, fillers, direction marks and overrides, word joiner and invisible
 * operators, byte order mark, interlinear marks, variation selectors (all but the emoji one) and the tag characters.
 */
const HIDDEN =
  '\\u{ad}\\u{34f}\\u{61c}\\u{115f}\\u{1160}\\u{17b4}\\u{17b5}\\u{180b}-\\u{180f}\\u{200b}\\u{200e}\\u{200f}\\u{202a}-\\u{202e}\\u{2060}-\\u{206f}\\u{3164}\\u{fe00}-\\u{fe0e}\\u{feff}\\u{ffa0}\\u{fff0}-\\u{fffb}\\u{1bca0}-\\u{1bca3}\\u{1d173}-\\u{1d17a}\\u{e0000}-\\u{e0fff}';
/** Spaces of another width, which look like a space (not the no-break ones: French is written with them). */
const SPACES = '\\u{1680}\\u{2000}-\\u{200a}\\u{205f}';
const ZWNJ = '\u200c';
const ZWJ = '\u200d';
const EMOJI_STYLE = '\ufe0f';

const FOUND = new RegExp(`[${HIDDEN}${SPACES}\\u{200c}\\u{200d}\\u{fe0f}]`, 'gu');
const SPACE = new RegExp(`[${SPACES}]`, 'u');
/** The scripts whose spelling uses the joiners. */
const JOINING =
  /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Mongolian}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Khmer}]/u;
const PICTURE = /\p{Extended_Pictographic}/u;
const PICTURE_END = /[\p{Extended_Pictographic}\p{Emoji_Modifier}]/u;
const KEYCAP_BASE = /[0-9#*]/;
const KEYCAP = '\u20e3';

const lastChar = (s: string) => [...s.slice(-2)].at(-1) ?? '';
const firstChar = (s: string) => [...s.slice(0, 2)][0] ?? '';

/** `before` and `after`: the characters around the text, when it is a piece of a longer one. */
function clean(text: string, before = '', after = ''): string {
  return text.replace(FOUND, (c, at: number) => {
    if (SPACE.test(c)) return ' ';
    if (c !== ZWNJ && c !== ZWJ && c !== EMOJI_STYLE) return '';
    const prev = at > 0 ? lastChar(text.slice(Math.max(0, at - 2), at)) : before;
    const end = at + c.length;
    const next = end < text.length ? firstChar(text.slice(end, end + 2)) : after;
    if (c === EMOJI_STYLE) return PICTURE.test(prev) || (KEYCAP_BASE.test(prev) && next === KEYCAP) ? c : '';
    if (c === ZWJ && (prev === EMOJI_STYLE || PICTURE_END.test(prev)) && PICTURE.test(next)) return c;
    return JOINING.test(prev) && JOINING.test(next) ? c : '';
  });
}

export const withoutInvisible = (text: string): string => clean(text);

/** The same for a value that is sent or shown as JSON (the arguments of a tool): every text in it. */
export function withoutInvisibleIn<T>(value: T): T {
  if (typeof value === 'string') return withoutInvisible(value) as T;
  if (Array.isArray(value)) return value.map(withoutInvisibleIn) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutInvisibleIn(v)])) as T;
  }
  return value;
}

const isHalf = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isJoiner = (code: number) => code === 0x200c || code === 0x200d || code === 0xfe0f;

/** The same for a text that comes in pieces: what depends on the next character waits for it. */
export class VisibleText {
  private held = '';
  private before = '';

  push(piece: string): string {
    const text = this.held + piece;
    let end = text.length;
    // Two code units at most wait: half a character, and the joiner before it.
    if (isHalf(text.charCodeAt(end - 1))) end--;
    if (isJoiner(text.charCodeAt(end - 1))) end--;
    this.held = text.slice(end);
    return this.take(text.slice(0, end), firstChar(this.held));
  }

  end(): string {
    const rest = this.held;
    this.held = '';
    return this.take(rest, '');
  }

  private take(text: string, after: string): string {
    if (!text) return '';
    const out = clean(text, this.before, after);
    this.before = lastChar(text);
    return out;
  }
}
