// The text of a stored HTML body as its reader sees it: what the page hides from them is left out. For whoever answers
// on the reader's behalf (the assistant), who must not go by what they were never shown. A streaming parser and forward
// scans only, so the cost follows the size whatever a stranger sends, and the reading stops once there is enough.
// Not everything can be told without drawing the page: text of the colour of its background is read like any other.
import { Parser } from 'htmlparser2';

/** Markup read at most, in characters: far more than any mail someone reads. */
const MAX_HTML = 2_000_000;
// htmlparser2 pays the depth of the tree at each start tag; what a sanitized body holds is half as deep at most.
const MAX_DEPTH = 1_000;
const MAX_CSS = 200_000;
const MAX_RULES = 2_000;
const CHUNK = 16_384;

const NOT_TEXT = new Set(['head', 'title', 'script', 'style', 'template', 'noscript']);
const LINES = new Set(
  'address article aside blockquote center dd div dl dt fieldset figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section table tr ul'.split(
    ' ',
  ),
);

/** The declarations that can hide a text, by property. */
type Style = Map<string, { value: string; important: boolean }>;
const WATCHED = new Set(
  'clip clip-path color display font font-size height left max-height max-width opacity overflow overflow-x overflow-y position right text-indent top transform visibility width'.split(
    ' ',
  ),
);

function readStyle(css: string, into: Style = new Map()): Style {
  for (const declaration of css.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon === -1) continue;
    let name = declaration.slice(0, colon).trim().toLowerCase();
    if (!WATCHED.has(name)) continue;
    let value = declaration
      .slice(colon + 1)
      .trim()
      .toLowerCase();
    const bang = value.lastIndexOf('!');
    const important = bang !== -1 && value.slice(bang + 1).trim() === 'important';
    if (important) value = value.slice(0, bang).trim();
    if (name === 'font') {
      const size = /(?:^|\s)(0|[\d.]+(?:px|pt|em|rem|%))(?=[/\s])/.exec(value.slice(0, 200))?.[1];
      if (size === undefined) continue;
      name = 'font-size';
      value = size;
    }
    put(into, name, { value: value.slice(0, 200), important });
  }
  return into;
}

function put(into: Style, name: string, d: { value: string; important: boolean }): void {
  if (!into.get(name)?.important || d.important) into.set(name, d);
}

function merge(from: Style, into: Style): void {
  for (const [name, d] of from) put(into, name, d);
}

/** The rules of a `<style>` for one tag, class or id. The others, and those of a screen size, are not applied. */
type Rules = Map<string, Style>;

const SIMPLE = /^(?:[a-z][a-z0-9]*|(?:[a-z][a-z0-9]*)?[.#][\w-]+)$/i;

function readRules(css: string, rules: Rules): void {
  const text = css.slice(0, MAX_CSS).replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ' ');
  let at = 0;
  while (at < text.length && rules.size < MAX_RULES) {
    const open = text.indexOf('{', at);
    if (open === -1) return;
    const selector = text
      .slice(at, open)
      .replace(/^[\s}]+/, '')
      .trim();
    if (selector.startsWith('@')) {
      if (/^@media\s+(?:only\s+)?(?:all|screen)$/i.test(selector)) {
        at = open + 1;
        continue;
      }
      let depth = 1;
      at = open + 1;
      while (at < text.length && depth > 0) {
        const c = text.charCodeAt(at++);
        if (c === 0x7b) depth++;
        else if (c === 0x7d) depth--;
      }
      continue;
    }
    const close = text.indexOf('}', open);
    const style = readStyle(text.slice(open + 1, close === -1 ? text.length : close));
    if (style.size > 0 && selector.length < 2_000) {
      for (const part of selector.split(',')) {
        const s = part.trim();
        if (!SIMPLE.test(s)) continue;
        const key = s.toLowerCase();
        const known = rules.get(key);
        if (known) merge(style, known);
        else rules.set(key, new Map(style));
      }
    }
    if (close === -1) return;
    at = close + 1;
  }
}

function styleOf(tag: string, attribs: Record<string, string>, rules: Rules): Style {
  const style: Style = new Map();
  if (rules.size > 0) {
    const classes = (attribs.class ?? '').slice(0, 1_000).toLowerCase().split(/\s+/).filter(Boolean);
    const id = attribs.id?.slice(0, 200).toLowerCase();
    const names = [...classes.slice(0, 20).map((c) => `.${c}`), ...(id ? [`#${id}`] : [])];
    for (const name of [tag, ...names.flatMap((n) => [n, `${tag}${n}`])]) {
      const rule = rules.get(name);
      if (rule) merge(rule, style);
    }
  }
  if (attribs.style) readStyle(attribs.style, style);
  return style;
}

/** A length in pixels, `whole` being what 1em or 100 % is; null for anything else. */
function pixels(value: string | undefined, whole: number): number | null {
  const m = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(px|pt|em|rem|ex|ch|%|vw|vh|cm|mm|in)?$/.exec(
    (value ?? '').slice(0, 30),
  );
  if (!m) return null;
  const n = Number(m[1]);
  switch (m[2]) {
    case undefined:
    case 'px':
      return n;
    case 'pt':
      return n * 1.33;
    case 'em':
      return n * whole;
    case '%':
      return (n / 100) * whole;
    case 'ex':
    case 'ch':
      return (n * whole) / 2;
    case 'rem':
      return n * 16;
    default:
      return n * 10;
  }
}

/** What an element passes on to its text and to the elements inside it. */
type State = { gone: boolean; unseen: boolean; clear: boolean; size: number; pre: boolean };

/** Below this a text is a line of dots at best. */
const TINY_PX = 3;
const FAR_PX = -400;
const CLEAR =
  /^transparent$|^#(?:[0-9a-f]{3}0|[0-9a-f]{6}0[0-9a-f])$|^(?:rgb|hsl)a?\((?:(?:[^,/]*,){3}|[^/]*\/)(?:0(?:\.0\d*)?|\.0\d*)%?\)$/;

function isGone(style: Style, attribs: Record<string, string>, size: number): boolean {
  const get = (name: string) => style.get(name)?.value;
  if ('hidden' in attribs && !get('display')) return true;
  if (get('display') === 'none') return true;
  const opacity = Number.parseFloat(get('opacity') ?? '1');
  if ((get('opacity')?.endsWith('%') ? opacity / 100 : opacity) <= 0.1) return true;
  const cut = ['overflow', 'overflow-x', 'overflow-y'].some((n) => /hidden|clip/.test(get(n) ?? ''));
  const small = (name: string) => {
    const value = get(name);
    const px = pixels(value, size);
    // A share of something whose size is not known here: only none of it is small.
    return px !== null && (value?.endsWith('%') ? px <= 0 : px <= 2);
  };
  if (cut && ['height', 'max-height', 'width', 'max-width'].some(small)) return true;
  const far = (name: string) => (pixels(get(name), size) ?? 0) <= FAR_PX;
  if (far('text-indent')) return true;
  if (/absolute|fixed|relative/.test(get('position') ?? '') && ['left', 'top', 'right'].some(far))
    return true;
  if (/^rect\(\s*(?:0|1px)/.test(get('clip') ?? '')) return true;
  if (/^(?:inset\(\s*(?:[5-9]\d|100)%|circle\(\s*0)/.test(get('clip-path') ?? '')) return true;
  return /scale(?:x|y)?\(\s*0?(?:\.0\d*)?\s*[,)]/.test(get('transform') ?? '');
}

function stateOf(parent: State, tag: string, attribs: Record<string, string>, rules: Rules): State {
  if (parent.gone || NOT_TEXT.has(tag)) return { ...parent, gone: true };
  const pre = parent.pre || tag === 'pre';
  if (rules.size === 0 && !attribs.style && !('hidden' in attribs)) {
    return pre === parent.pre ? parent : { ...parent, pre };
  }
  const style = styleOf(tag, attribs, rules);
  const size = pixels(style.get('font-size')?.value, parent.size) ?? parent.size;
  const visibility = style.get('visibility')?.value;
  const color = style.get('color')?.value.replace(/\s+/g, '');
  return {
    gone: isGone(style, attribs, size),
    unseen: visibility ? /hidden|collapse/.test(visibility) : parent.unseen,
    clear: color ? CLEAR.test(color) : parent.clear,
    size,
    pre,
  };
}

/** The visible text of `html`, one line a block, cut soon after `max` characters. */
export function visibleText(html: string, max: number): string {
  const parts: string[] = [];
  let length = 0;
  let done = false;
  /** Line breaks at the end of what is written, and a space that waits for a word. */
  let breaks = 2;
  let space = false;
  /** The dash of a list item that waits for its first word. */
  let dash = false;
  let css = '';
  let inStyle = false;
  const rules: Rules = new Map();
  let state: State = { gone: false, unseen: false, clear: false, size: 16, pre: false };
  const stack: State[] = [];

  const write = (text: string) => {
    parts.push(text);
    length += text.length;
    if (length > max) done = true;
  };
  const line = (wanted: number) => {
    space = false;
    while (breaks < wanted) {
      write('\n');
      breaks++;
    }
  };
  const words = (text: string) => {
    // The no-break space reads like any other here; the parser gives text of any size, in one piece or several.
    const flat = text.replace(/[ \t\r\n\f\u00a0]+/g, ' ');
    if (flat === ' ' || flat === '') {
      if (flat) space = true;
      return;
    }
    if ((space || flat.startsWith(' ')) && breaks === 0) write(' ');
    if (dash) write('- ');
    dash = false;
    write(flat.startsWith(' ') || flat.endsWith(' ') ? flat.trim() : flat);
    space = flat.endsWith(' ');
    breaks = 0;
  };

  const parser = new Parser(
    {
      onopentag(tag, attribs) {
        if (done) return;
        stack.push(state);
        if (stack.length > MAX_DEPTH) {
          done = true;
          return;
        }
        if (tag === 'style') inStyle = true;
        state = stateOf(state, tag, attribs, rules);
        if (state.gone) return;
        if (tag === 'br') line(Math.min(2, breaks + 1));
        else if (LINES.has(tag)) {
          line(1);
          if (tag === 'li') dash = true;
        } else if (tag === 'td' || tag === 'th') space = true;
      },
      onclosetag(tag) {
        if (done) return;
        if (tag === 'style') {
          inStyle = false;
          readRules(css, rules);
          css = '';
        }
        if (!state.gone && LINES.has(tag)) line(1);
        state = stack.pop() ?? state;
      },
      ontext(text) {
        if (done) return;
        if (inStyle) {
          if (css.length < MAX_CSS) css += text;
          return;
        }
        if (state.gone || state.unseen || state.clear || state.size < TINY_PX) return;
        if (!state.pre) return words(text);
        text.split('\n').forEach((l, i) => {
          if (i > 0) line(Math.min(2, breaks + 1));
          words(l);
        });
      },
    },
    { decodeEntities: true, lowerCaseTags: true },
  );
  try {
    const end = Math.min(html.length, MAX_HTML);
    for (let i = 0; i < end && !done; i += CHUNK) parser.write(html.slice(i, Math.min(end, i + CHUNK)));
    if (!done) parser.end();
  } catch {
    // What was read before the parser gave up is the text.
  }
  return parts.join('').trim();
}
