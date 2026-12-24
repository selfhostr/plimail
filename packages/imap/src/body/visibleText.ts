// The text of a stored HTML body as its reader sees it: what the page hides from them is left out. For whoever answers
// on the reader's behalf (the assistant), who must not go by what they were never shown. A streaming parser and forward
// scans only, so the cost follows the size whatever a stranger sends, and the reading stops once there is enough.
// Not everything can be told without drawing the page, and in doubt a text is visible: one left out by mistake is a mail
// misread, while text of the colour of its background is read like any other.
import { Parser } from 'htmlparser2';

/** Markup read at most, in characters: far more than any mail someone reads. */
const MAX_HTML = 2_000_000;
// htmlparser2 pays the depth of the tree at each start tag; what a sanitized body holds is half as deep at most.
const MAX_DEPTH = 1_000;
const MAX_CSS = 200_000;
const MAX_RULES = 2_000;
const CHUNK = 16_384;
/** Longest `style` attribute read. */
const MAX_INLINE = 10_000;

/** What the rules of the style sheets may cost for one mail: rules read, rules tried and declarations applied. */
const MAX_WORK = 500_000;
/** After this long a mail is read without its styles, and after that long no further. */
const STYLED_MS = 300;
const READ_MS = 400;
/** Elements and texts between two looks at the clock. */
const LOOK_EVERY = 64;

/**
 * What reading one mail has cost. Its sender chooses the sheets, the classes and how they multiply: whatever they
 * found, it ends here, on the server's only thread. Without its styles, a mail has all its text visible.
 */
class Effort {
  /** The rules of the sheets still apply. */
  sheets = true;
  /** So do the styles of the elements themselves. */
  styles = true;
  over = false;
  private left = MAX_WORK;
  private steps = 0;
  private readonly clock: () => number;
  private readonly start: number;

  constructor(clock: () => number) {
    this.clock = clock;
    this.start = clock();
  }

  spend(work: number): void {
    this.left -= work;
    if (this.left < 0) this.sheets = false;
  }

  step(): void {
    if (++this.steps % LOOK_EVERY === 0) this.look();
  }

  look(): void {
    const spent = this.clock() - this.start;
    if (spent > STYLED_MS) {
      this.sheets = false;
      this.styles = false;
    }
    if (spent > READ_MS) this.over = true;
  }
}

const NOT_TEXT = new Set(['head', 'title', 'script', 'style', 'template', 'noscript']);
const LINES = new Set(
  'address article aside blockquote center dd div dl dt fieldset figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section table tr ul'.split(
    ' ',
  ),
);

/** The declarations that can hide a text, by property. */
type Style = Map<string, { value: string; important: boolean }>;
const WATCHED = new Set(
  'background background-clip -webkit-background-clip bottom clip clip-path color content-visibility display filter font font-size height left margin margin-left margin-top max-height max-width opacity overflow overflow-x overflow-y position right text-indent top transform visibility width'.split(
    ' ',
  ),
);
/** A value that is not known: it hides nothing. */
const UNKNOWN = '?';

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
      name = 'font-size';
      value = size ?? UNKNOWN;
    } else if (name === 'background' || name.endsWith('background-clip')) {
      // Only what paints a text with its background matters: its own colour is then transparent, and it is seen.
      if (!/(?:^|[\s,])text(?:$|[\s,])/.test(value.slice(-200))) continue;
      name = 'background-clip';
      value = 'text';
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

/**
 * The rules of a `<style>`. Those for one tag, class or id are applied. The others (several names, an ancestor, a state,
 * a screen size) may or may not be: what they declare is not known for the elements they could be for.
 */
type Rules = { sure: Map<string, Style>; doubts: Map<string, Doubt[]> };
type Doubt = { needs: string[]; style: Style };
const MAX_DOUBTS = 10;

const SIMPLE = /^(?:[a-z][a-z0-9]*|(?:[a-z][a-z0-9]*)?[.#][\w-]+)$/i;

function addDoubt(rules: Rules, selector: string, style: Style): void {
  // The element a selector is for is its last part; a state or an attribute (`:hover`, `[x]`) is left aside.
  const last = selector.split(/[\s>+~]+/).pop() ?? '';
  const [, tag, names = ''] = /^([a-z][\w-]*)?((?:[.#][\w-]+)*)/.exec(last) ?? [];
  const needs = [...(names.match(/[.#][\w-]+/g) ?? []), ...(tag ? [tag] : [])].slice(0, 10);
  const key = needs[0] ?? '*';
  const known = rules.doubts.get(key);
  if (!known) rules.doubts.set(key, [{ needs, style: new Map(style) }]);
  else if (known.length < MAX_DOUBTS) known.push({ needs, style: new Map(style) });
  else {
    // Too many to tell apart: together, they make everything they declare unknown.
    const all = known[MAX_DOUBTS - 1] as Doubt;
    all.needs = [];
    for (const name of style.keys()) all.style.set(name, { value: UNKNOWN, important: false });
  }
}

function readRules(css: string, rules: Rules, effort: Effort): void {
  if (!effort.sheets) return;
  effort.spend(css.length / 16);
  const text = css.slice(0, MAX_CSS).replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ' ');
  /** The blocks around the rule being read: whether each may not apply. */
  const around: boolean[] = [];
  let unsure = 0;
  let at = 0;
  while (at < text.length && effort.sheets && rules.sure.size + rules.doubts.size < MAX_RULES) {
    effort.step();
    const open = text.indexOf('{', at);
    if (open === -1) return;
    while (at < open && /[\s}]/.test(text.charAt(at))) {
      if (text.charAt(at) === '}' && around.pop()) unsure--;
      at++;
    }
    const selector = text.slice(at, open).trim().toLowerCase();
    if (
      /^@(?:media|supports|layer|container)\b/.test(selector) &&
      !/^@media\s+(?:only\s+)?(?:print|speech)\b/.test(selector)
    ) {
      const doubt = !/^@media\s+(?:only\s+)?(?:all|screen)$/.test(selector);
      around.push(doubt);
      if (doubt) unsure++;
      at = open + 1;
      continue;
    }
    if (selector.startsWith('@')) {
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
        effort.spend(1 + style.size);
        const key = part.trim();
        if (!key) continue;
        if (unsure > 0 || !SIMPLE.test(key)) {
          addDoubt(rules, key, style);
          continue;
        }
        const known = rules.sure.get(key);
        if (known) merge(style, known);
        else rules.sure.set(key, new Map(style));
      }
    }
    if (close === -1) return;
    at = close + 1;
  }
}

function styleOf(tag: string, attribs: Record<string, string>, rules: Rules, effort: Effort): Style {
  const style: Style = new Map();
  if (!effort.styles) return style;
  if (effort.sheets && rules.sure.size + rules.doubts.size > 0) {
    const classes = (attribs.class ?? '').slice(0, 1_000).toLowerCase().split(/\s+/).filter(Boolean);
    const id = attribs.id?.slice(0, 200).toLowerCase();
    const names = new Set([...classes.slice(0, 20).map((c) => `.${c}`), ...(id ? [`#${id}`] : [])]);
    for (const name of [tag, ...[...names].flatMap((n) => [n, `${tag}${n}`])]) {
      const rule = rules.sure.get(name);
      effort.spend(1 + (rule?.size ?? 0));
      if (rule) merge(rule, style);
    }
    names.add(tag);
    for (const name of ['*', ...names]) {
      for (const doubt of rules.doubts.get(name) ?? []) {
        effort.spend(doubt.needs.length + doubt.style.size);
        if (!doubt.needs.every((n) => names.has(n))) continue;
        for (const [property, { value }] of doubt.style) {
          if (style.get(property)?.value !== value) style.set(property, { value: UNKNOWN, important: false });
        }
      }
    }
  }
  if (attribs.style) readStyle(attribs.style.slice(0, MAX_INLINE), style);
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
type State = {
  gone: boolean;
  unseen: boolean;
  clear: boolean;
  /** Its text is painted by a background, so a transparent colour hides nothing. */
  painted: boolean;
  size: number;
  pre: boolean;
};

const START: State = { gone: false, unseen: false, clear: false, painted: false, size: 16, pre: false };
/** The size of a text whose own is not understood. */
const NORMAL_PX = 16;
/** Below this a text is a line of dots at best. */
const TINY_PX = 3;
/** Past these an element is out of the page, on one side or the other. */
const FAR_BEFORE_PX = -400;
const FAR_AFTER_PX = 2_000;
const CLEAR =
  /^transparent$|^#(?:[0-9a-f]{3}0|[0-9a-f]{6}0[0-9a-f])$|^(?:rgb|hsl)a?\((?:(?:[^,/]*,){3}|[^/]*\/)(?:0(?:\.0\d*)?|\.0\d*)%?\)$/;

const isFar = (px: number | null) => px !== null && (px <= FAR_BEFORE_PX || px >= FAR_AFTER_PX);
/** A share, `0.05` or `5%`, too small to see. */
const isFaint = (value: string | undefined) => {
  const m = /^(\d*\.?\d+)(%?)$/.exec(value ?? '');
  return m !== null && Number(m[1]) / (m[2] ? 100 : 1) <= 0.1;
};
/** The functions of a value (`translate(1px, 2px) scale(0)`), each with its arguments. */
const functionsOf = (value: string | undefined) =>
  [...(value ?? '').matchAll(/([a-z][a-z0-9-]{0,20})\(([^()]*)\)/g)].map((m) => ({
    name: m[1] ?? '',
    args: (m[2] ?? '').split(/[\s,]+/).filter(Boolean),
  }));

function isClipped(style: Style, size: number, placed: boolean): boolean {
  for (const { name, args } of functionsOf(style.get('clip')?.value)) {
    const [top, right, bottom, left] = args.map((a) => pixels(a, size));
    const thin = (a?: number | null, b?: number | null) =>
      typeof a === 'number' && typeof b === 'number' && b - a <= 1;
    // `clip` does nothing to an element that is not placed.
    if (name === 'rect' && placed && (thin(top, bottom) || thin(left, right))) return true;
  }
  for (const { name, args } of functionsOf(style.get('clip-path')?.value)) {
    if (name === 'circle' && args[0] && pixels(args[0], size) === 0) return true;
    if (name !== 'inset') continue;
    const share = (v: string | undefined) => (v?.endsWith('%') ? (pixels(v, 100) ?? 0) : 0);
    const [top, right = top, bottom = top, left = right] = args;
    if (share(top) + share(bottom) >= 100 || share(left) + share(right) >= 100) return true;
  }
  return false;
}

function isMovedAway(style: Style, size: number, placed: boolean): boolean {
  const px = (name: string) => pixels(style.get(name)?.value, size);
  if (isFar(px('text-indent')) || isFar(px('margin-left')) || isFar(px('margin-top'))) return true;
  const margin = style.get('margin')?.value.split(/\s+/);
  if (margin && [margin[0], margin[3] ?? margin[1] ?? margin[0]].some((v) => isFar(pixels(v, size))))
    return true;
  const position = style.get('position')?.value ?? '';
  if ((placed || position === 'relative') && ['left', 'top', 'right', 'bottom'].some((n) => isFar(px(n))))
    return true;
  return functionsOf(style.get('transform')?.value).some(({ name, args }) =>
    name.startsWith('translate')
      ? args.some((a) => isFar(pixels(a, size)))
      : /^scale(?:x|y|3d)?$/.test(name) && args.some((a) => /^0?(?:0|\.0\d*)?$/.test(a)),
  );
}

function isGone(style: Style, tag: string, attribs: Record<string, string>, size: number): boolean {
  const get = (name: string) => style.get(name)?.value;
  if ('hidden' in attribs && !get('display')) return true;
  if (get('display') === 'none' || get('content-visibility') === 'hidden') return true;
  if (isFaint(get('opacity'))) return true;
  if (functionsOf(get('filter')).some((f) => f.name === 'opacity' && isFaint(f.args[0]))) return true;
  const cut = ['overflow', 'overflow-x', 'overflow-y'].some((n) => /hidden|clip/.test(get(n) ?? ''));
  const small = (name: string) => {
    const value = get(name);
    const px = pixels(value, size);
    // A share of something whose size is not known here: only none of it is small.
    return px !== null && (value?.endsWith('%') ? px <= 0 : px <= 2);
  };
  // A cell of a table grows to what it holds, whatever its size says.
  if (cut && !/^(?:td|th|tr)$/.test(tag) && ['height', 'max-height', 'width', 'max-width'].some(small)) {
    return true;
  }
  const placed = /^(?:absolute|fixed)$/.test(get('position') ?? '');
  return isClipped(style, size, placed) || isMovedAway(style, size, placed);
}

function sizeOf(style: Style, tag: string, attribs: Record<string, string>, parent: number): number {
  const value = style.get('font-size')?.value;
  if (value === undefined) return tag === 'font' && attribs.size ? NORMAL_PX : parent;
  if (/^(?:inherit|unset|revert)$/.test(value)) return parent;
  return pixels(value, parent) ?? NORMAL_PX;
}

function stateOf(
  parent: State,
  tag: string,
  attribs: Record<string, string>,
  rules: Rules,
  effort: Effort,
): State {
  if (parent.gone || NOT_TEXT.has(tag)) return { ...parent, gone: true };
  const pre = parent.pre || tag === 'pre';
  if (
    rules.sure.size + rules.doubts.size === 0 &&
    !attribs.style &&
    !('hidden' in attribs) &&
    tag !== 'font'
  ) {
    return pre === parent.pre ? parent : { ...parent, pre };
  }
  const style = styleOf(tag, attribs, rules, effort);
  const size = sizeOf(style, tag, attribs, parent.size);
  const visibility = style.get('visibility')?.value;
  const color = style.get('color')?.value.replace(/\s+/g, '');
  const painted = parent.painted || style.has('background-clip');
  return {
    gone: isGone(style, tag, attribs, size),
    unseen: visibility ? /^(?:hidden|collapse)$/.test(visibility) : parent.unseen,
    clear: !painted && (color ? CLEAR.test(color) : parent.clear),
    painted,
    size,
    pre,
  };
}

/** Descriptions of images written at most, and the length of one. */
const MAX_IMAGES = 60;
const MAX_ALT = 200;
/** A longer address is a tracker's: only its host is written. */
const MAX_ADDRESS = 500;

/** What stands for an image: the words its sender gave it. Nothing for a dot or a spacer. */
function imageText(attribs: Record<string, string>): string {
  const dot = [attribs.width, attribs.height].some((v) =>
    /^\s*[012](?:px)?\s*$/.test((v ?? '').slice(0, 20)),
  );
  const alt = (attribs.alt ?? '')
    .slice(0, 4 * MAX_ALT)
    .replace(/[\s[\]]+/g, ' ')
    .trim();
  if (dot || !alt) return '';
  return `[image: ${alt.length > MAX_ALT ? `${alt.slice(0, MAX_ALT)}…` : alt}]`;
}

/** The web address of a link as it is written after its text; null for anything else. */
function addressOf(href: string | undefined): string | null {
  const url = (href ?? '').slice(0, 10_000).replace(/\s+/g, '');
  if (!/^https?:\/\/[^/]/i.test(url)) return null;
  if (url.length <= MAX_ADDRESS) return url;
  return `${/^https?:\/\/[^/?#]*/i.exec(url)?.[0].slice(0, MAX_ADDRESS)}/…`;
}

const bare = (url: string) => url.replace(/^https?:\/\//i, '').replace(/\/$/, '');

/**
 * The visible text of `html`, one line a block, cut soon after `max` characters. An image is written as the words that
 * describe it, a link with its address when its text does not say it, once each. `clock`: a monotonic one, in ms.
 */
export function visibleText(html: string, max: number, clock = () => performance.now()): string {
  const effort = new Effort(clock);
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
  const rules: Rules = { sure: new Map(), doubts: new Map() };
  let state = START;
  let images = 0;
  /** The link open now: what it leads to, and where its text starts. One in another ends it, as in a browser. */
  let link: { depth: number; address: string | null; from: number } | null = null;
  const addresses = new Set<string>();
  /** The addresses take a part of the room, never the place of the text. */
  let room = Math.min(6_000, max / 4);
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

  const endLink = () => {
    const ended = link;
    const address = ended?.address;
    link = null;
    if (!ended || !address || parts.length === ended.from) return;
    if (addresses.has(address) || address.length > room) return;
    if (parts.slice(ended.from).join('').includes(bare(address))) return;
    addresses.add(address);
    room -= address.length;
    words(` (${address})`);
  };

  const parser = new Parser(
    {
      onopentag(tag, attribs) {
        effort.step();
        if (effort.over) done = true;
        if (done) return;
        stack.push(state);
        if (stack.length > MAX_DEPTH) {
          done = true;
          return;
        }
        if (tag === 'style') inStyle = true;
        state = stateOf(state, tag, attribs, rules, effort);
        if (state.gone) return;
        if (tag === 'a') {
          if (link) endLink();
          link = { depth: stack.length, address: addressOf(attribs.href), from: parts.length };
        } else if (tag === 'img') {
          const text = state.unseen ? '' : imageText(attribs);
          if (text && images++ < MAX_IMAGES) words(` ${text} `);
        } else if (tag === 'br') line(Math.min(2, breaks + 1));
        else if (LINES.has(tag)) {
          line(1);
          if (tag === 'li') dash = true;
        } else if (tag === 'td' || tag === 'th') space = true;
      },
      onclosetag(tag) {
        if (done) return;
        if (tag === 'style') {
          inStyle = false;
          readRules(css, rules, effort);
          css = '';
        }
        if (link?.depth === stack.length) endLink();
        if (!state.gone && LINES.has(tag)) line(1);
        state = stack.pop() ?? state;
      },
      ontext(text) {
        effort.step();
        if (effort.over) done = true;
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
    for (let i = 0; i < end && !done; i += CHUNK) {
      parser.write(html.slice(i, Math.min(end, i + CHUNK)));
      effort.look();
    }
    if (!done) parser.end();
  } catch {
    // What was read before the parser gave up is the text.
  }
  const text = parts.join('').trim();
  return effort.over ? `${text}\n[...]` : text;
}
