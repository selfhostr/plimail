// The i18n runtime. A module's strings stay what they were — a typed tree of French text and small functions
// (`t.agenda.more(3)`) — wrapped once with `defineStrings`, so the call sites do not change and a missing key
// is a compile error rather than an empty label. The wrapper answers from the language in force:
// that language's catalogue, then English, then the French tree itself.
import { DEFAULT_LANGUAGE, detectLanguage, isLanguage, LANGUAGES, type Language } from './languages.ts';

/** The shape of a tree with the literal types widened: what a translation of it has to provide. */
export type Shape<T> = T extends string
  ? string
  : T extends (...args: infer A) => string
    ? (...args: A) => string
    : T extends readonly (infer U)[]
      ? readonly Shape<U>[]
      : T extends object
        ? { [K in keyof T]: Shape<T[K]> }
        : T;

type Tree = { [key: string]: unknown };
/** A flat catalogue: `namespace.path.to.key` → text. Only the plain strings; functions live in English and French. */
export type Flat = Record<string, string>;
type Trees = Record<string, Tree>;
type TreeLanguage = 'en' | 'de' | 'it';
type Part = 'first' | 'rest';

const sources = new Map<string, Tree>();
const namespaces = new WeakMap<object, string>();
const materialized = new Map<string, Map<string, Tree>>();
const flats = new Map<Language, Flat>();
/** The trees of the complete languages, as far as they have come (`first`, then `rest`: build/texts.ts). */
const trees = new Map<TreeLanguage, Trees>();
let current: Language = DEFAULT_LANGUAGE;
const listeners = new Set<() => void>();

const isTree = (v: unknown): v is Tree => typeof v === 'object' && v !== null;

/** `layers` are the translations to try after the language's own flat catalogue, best first. */
function merge(fr: unknown, layers: readonly unknown[], flat: Flat | undefined, path: string): unknown {
  if (typeof fr === 'string' || typeof fr === 'function') {
    const own = flat?.[path];
    if (typeof own === 'string' && typeof fr === 'string') return own;
    for (const layer of layers) if (typeof layer === typeof fr && layer !== '') return layer;
    return fr;
  }
  if (Array.isArray(fr)) {
    return fr.map((item, i) =>
      merge(
        item,
        layers.map((l) => (Array.isArray(l) ? l[i] : undefined)),
        flat,
        `${path}.${i}`,
      ),
    );
  }
  if (isTree(fr)) {
    const out: Tree = {};
    for (const key of Object.keys(fr))
      out[key] = merge(
        fr[key],
        layers.map((l) => (isTree(l) ? l[key] : undefined)),
        flat,
        `${path}.${key}`,
      );
    return out;
  }
  return fr;
}

function treeFor(ns: string): Tree {
  const fr = sources.get(ns) as Tree;
  if (current === 'fr') return fr;
  let byNs = materialized.get(current);
  if (!byNs) {
    byNs = new Map();
    materialized.set(current, byNs);
  }
  let tree = byNs.get(ns);
  if (!tree) {
    const own = trees.get(treesOf(current))?.[ns];
    tree = merge(fr, [own], flats.get(current), ns) as Tree;
    byNs.set(ns, tree);
  }
  return tree;
}

/**
 * Registers the French tree of one module and returns it, typed as is, answering in the language in force.
 * Read the result when rendering (inside a function), not into a module-level constant: that would pin one language.
 */
export function defineStrings<T extends Tree>(ns: string, fr: T): T {
  sources.set(ns, fr);
  const view = live(ns, [], fr) as T;
  namespaces.set(view, ns);
  return view;
}

/**
 * A view of one subtree that reads the language in force at each access, so a module may keep `const g = t.general`
 * and still follow a language change. Objects come back as views of their own; strings and functions as they are.
 */
function live(ns: string, path: readonly string[], target: object): object {
  const resolve = (): object | undefined => {
    let node: unknown = treeFor(ns);
    for (const key of path) node = isTree(node) ? node[key] : undefined;
    return isTree(node) ? node : undefined;
  };
  const children = new Map<string, object>();
  return new Proxy(target, {
    get: (_, key) => {
      const value = Reflect.get(resolve() ?? target, key);
      if (typeof key === 'symbol' || !isTree(value) || typeof value === 'function') return value;
      let child = children.get(key);
      if (!child) {
        child = live(ns, [...path, key], Reflect.get(target, key) as object);
        children.set(key, child);
      }
      return child;
    },
    has: (_, key) => Reflect.has(resolve() ?? target, key),
    ownKeys: () => Reflect.ownKeys(resolve() ?? target),
    getOwnPropertyDescriptor: (_, key) => {
      const d = Reflect.getOwnPropertyDescriptor(resolve() ?? target, key);
      if (!d) return undefined;
      // A proxy may not report a property as configurable that the target holds fixed (an array's length).
      return Reflect.getOwnPropertyDescriptor(target, key)?.configurable === false
        ? Reflect.getOwnPropertyDescriptor(target, key)
        : { ...d, configurable: true };
    },
  });
}

/** Makes `alias` (a view that hands some keys to another module) answer to the namespace of `view`. */
export function shareNamespace(alias: object, view: object): void {
  const ns = namespaces.get(view);
  if (ns) namespaces.set(alias, ns);
}

/** The namespace a `defineStrings` result was registered under. */
export function namespaceOf(view: object): string | undefined {
  return namespaces.get(view);
}

/** Every registered namespace with its French tree: what the completeness test walks. */
export function registeredStrings(): ReadonlyMap<string, Tree> {
  return sources;
}

export function currentLanguage(): Language {
  return current;
}

/** The BCP 47 tag for `Intl` in the language in force. */
export function locale(): string {
  return LANGUAGES.find((l) => l.code === current)?.tag ?? 'fr';
}

export function subscribeLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The files of texts, each fetched when it is first asked for. */
const files: Record<TreeLanguage, Record<Part, () => Promise<{ default: object }>>> = {
  en: { first: () => import('virtual:texts/en-first'), rest: () => import('virtual:texts/en-rest') },
  de: { first: () => import('virtual:texts/de-first'), rest: () => import('virtual:texts/de-rest') },
  it: { first: () => import('virtual:texts/it-first'), rest: () => import('virtual:texts/it-rest') },
};
const asked = new Map<string, Promise<void>>();

/** Whose trees a language is read from: its own when it is complete, else the English ones, for what it lacks. */
const treesOf = (code: Language): TreeLanguage => (code === 'de' || code === 'it' ? code : 'en');

/** Runs `load` once for `key`; again only if it failed. */
function once(key: string, load: () => Promise<void>): Promise<void> {
  let job = asked.get(key);
  if (!job) {
    job = load().catch((err: unknown) => {
      asked.delete(key);
      throw err;
    });
    asked.set(key, job);
  }
  return job;
}

function loadPart(code: Language, part: Part): Promise<void> {
  if (code === 'fr') return Promise.resolve();
  const from = treesOf(code);
  return once(`${from}-${part}`, async () => {
    const more = (await files[from][part]()).default as Trees;
    trees.set(from, { ...trees.get(from), ...more });
    // What was read before its translation came was answered in French, and kept.
    for (const byNs of materialized.values()) for (const ns of Object.keys(more)) byNs.delete(ns);
  });
}

function loadFlat(code: Language): Promise<void> {
  if (code === 'fr' || treesOf(code) === code) return Promise.resolve();
  return once(code, async () => {
    flats.set(code, ((await import(`./catalogues/${code}.json`)) as { default: Flat }).default);
  });
}

/** Loads all of a language; resolves once `setLanguage` can switch to it without waiting. */
export async function loadLanguage(code: Language): Promise<void> {
  await Promise.all([loadPart(code, 'first'), loadPart(code, 'rest'), loadFlat(code)]);
}

/** `module`, once the texts of the screens fetched later are there too: the build puts it around their imports. */
export async function withTexts<T>(module: Promise<T>): Promise<T> {
  const [loaded] = await Promise.all([module, loadPart(current, 'rest')]);
  return loaded;
}

/** Switches the language (loading it first), updates `<html lang>` and tells the subscribers. */
export async function setLanguage(code: Language): Promise<void> {
  if (code === current) return;
  await loadLanguage(code);
  switchTo(code);
}

function switchTo(code: Language): void {
  if (code === current) return;
  current = code;
  if (typeof document !== 'undefined') document.documentElement.lang = locale();
  for (const l of listeners) l();
}

const STORAGE_KEY = 'plimail.language';

export function storedLanguage(): Language | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return isLanguage(v) ? v : null;
  } catch {
    return null;
  }
}

export function rememberLanguage(code: Language): void {
  try {
    localStorage.setItem(STORAGE_KEY, code);
  } catch {
    // Private mode: the choice is kept by the server preference instead.
  }
}

/**
 * The language and the clock of the first screen, before any preference is known: the one chosen earlier in this browser,
 * else the browser's own, else French. Called once at startup, never on import, so a test run stays in French.
 */
export async function initLanguage(): Promise<Language> {
  const preferred =
    typeof navigator === 'undefined'
      ? []
      : navigator.languages?.length
        ? navigator.languages
        : [navigator.language];
  const code = storedLanguage() ?? detectLanguage(preferred);
  timeFormat = storedClock();
  // The rest of its texts comes with the first screen that needs it (`withTexts`).
  await Promise.all([loadPart(code, 'first'), loadFlat(code)]);
  switchTo(code);
  return code;
}

/** Plural form picker: `plural(n, { one: 'mail', other: 'mails' })`, by the language's own rules (`zero` is exact 0 when given). */
export function plural(
  n: number,
  forms: Partial<Record<Intl.LDMLPluralRule, string>> & { other: string },
): string {
  if (n === 0 && forms.zero !== undefined) return forms.zero;
  const rule = new Intl.PluralRules(locale()).select(n);
  return forms[rule] ?? forms.other;
}

/** A number in the language in force. */
export function formatNumber(n: number, options?: Intl.NumberFormatOptions): string {
  return n.toLocaleString(locale(), options);
}

export type TimeFormat = 'auto' | '24' | '12';
let timeFormat: TimeFormat = 'auto';
/** The clock last in force here: a page that starts with another one draws the whole app twice (`LanguageRoot`). */
const CLOCK_KEY = 'plimail.clock';

function storedClock(): TimeFormat {
  try {
    const v = localStorage.getItem(CLOCK_KEY);
    return v === '24' || v === '12' ? v : 'auto';
  } catch {
    return 'auto';
  }
}
const timeListeners = new Set<() => void>();

export function currentTimeFormat(): TimeFormat {
  return timeFormat;
}

export function setTimeFormat(next: TimeFormat): void {
  if (next === timeFormat) return;
  timeFormat = next;
  try {
    if (next === 'auto') localStorage.removeItem(CLOCK_KEY);
    else localStorage.setItem(CLOCK_KEY, next);
  } catch {
    // Private mode: it comes with the preferences, as the first time.
  }
  for (const l of timeListeners) l();
}

export function subscribeTimeFormat(listener: () => void): () => void {
  timeListeners.add(listener);
  return () => timeListeners.delete(listener);
}

/** What the clock setting adds to the options of an `Intl.DateTimeFormat` that prints a time: nothing on Automatique. */
export function timeOptions(): { hourCycle?: 'h23' | 'h12' } {
  return timeFormat === 'auto' ? {} : { hourCycle: timeFormat === '24' ? 'h23' : 'h12' };
}

/** The formatters, made once: a new one costs up to half a millisecond, and a conversation prints hundreds of times. */
const formatters = new Map<string, Intl.DateTimeFormat>();

/** A date or time in the language in force, with the 12 h / 24 h clock the user chose. */
export function formatDate(date: Date | number | string, options: Intl.DateTimeFormatOptions): string {
  const key = `${locale()} ${timeFormat} ${JSON.stringify(options)}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale(), { ...options, ...timeOptions() });
    formatters.set(key, formatter);
  }
  return formatter.format(typeof date === 'string' ? new Date(date) : date);
}
