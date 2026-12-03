// Rule regexes: user patterns run on every new INBOX message, on the event loop, so matching must take a
// bounded time whatever the pattern and whatever the mail. Two ways to run one:
// 1. Linear (almost every pattern): re2js, an RE2 port that never backtracks. A match costs at most the
//    compiled program size times the characters read ("work"). The pattern's size sets how much of a field one
//    match reads (LINEAR_BUDGET / size, at least REGEX_INPUT_MAX), and a pattern too large to read even
//    REGEX_INPUT_MAX characters is refused.
// 2. Fallback (what RE2 cannot express: backreferences, lookaheads, identity escapes such as "\p" or "\A"
//    that RE2 reads differently, counts over 1000): V8 in a worker thread, on the first REGEX_INPUT_MAX
//    characters, waited for at most FALLBACK_DEADLINE_MS once the worker listens (its start, 100 to 200 ms on a
//    loaded host, is never counted). A miss means "no match" for that call only: a pattern is never disabled
//    because of what one mail contained, and the worker replacing the one stopped serves the next mail. A
//    fallback pattern shaped for exponential backtracking (a quantified group holding a quantifier or an
//    alternation) is refused, as the old engine did.
// Every match draws on a RegexBudget, one per message: linear work and fallback time are both capped, so a
// message with many recipients or many rules cannot stall the server either. Past the budget a condition
// does not match, and the skip is reported to the caller (which logs it). In a prepared run, part of the linear
// work is kept so that every pattern can read REGEX_INPUT_MAX characters: an early rule reading a long body in
// full cannot leave the later ones nothing.
// Semantics follow JavaScript's `new RegExp(pattern, 'i')`: before compiling for RE2, "." and "\s" are
// rewritten to JavaScript's sets, and any escape whose meaning could differ goes to the fallback instead.
// Known differences: RE2 reads code points where JavaScript without the u flag reads UTF-16 units ("^.$"
// matches one emoji on RE2, not in JavaScript), and RE2 folds a few non-ASCII letters JavaScript does not
// ("k" and the Kelvin sign). A field longer than what a match reads is cut, so "$" also matches at the cut.
import { Worker } from 'node:worker_threads';
import { RE2JS } from 're2js';

export const MAX_PATTERN = 200;
/** A match reads at least this much of a field (and the fallback exactly this much). */
export const REGEX_INPUT_MAX = 4096;
/** The most work one linear match may do: it sets how much of a field the match reads. */
export const LINEAR_BUDGET = 2_000_000;
/** The largest RE2 program accepted. */
export const MAX_PROGRAM_SIZE = Math.floor(LINEAR_BUDGET / REGEX_INPUT_MAX);
/**
 * Work the linear matches (and compilations) of one message may do together. Counted, never timed, so a loaded
 * host gets the same plans as an idle one. At RE2's worst speed (about 25,000 units per ms, NFA on input built
 * to defeat its DFA) it is some 600 ms; ordinary rules on ordinary mail run on the DFA, far faster.
 */
export const MESSAGE_LINEAR_WORK = 16_000_000;
/** Compilation work charged per pattern character (about 1 ms for 50). */
export const COMPILE_WORK_PER_CHAR = 500;
/** Compilation work per code point of a class range: RE2 case-folds each one (65,536 take 3 to 5 ms). */
export const FOLD_WORK_PER_CODE_POINT = 2;
/** The most code points a pattern's class ranges may span together. */
export const MAX_FOLD_SPAN = 200_000;
/** How long one fallback match may run, and every fallback match of one message together. */
export const FALLBACK_DEADLINE_MS = 50;
/** How long a fallback worker may take to start before a match needing it gives up (not counted in a deadline). */
export const WORKER_START_MS = 1_000;
/** Compilation work a rules run may do for patterns missing from the cache; the rest wait for a later run. */
export const RUN_COMPILE_WORK = 5_000_000;
/** Distinct regex patterns one rules run prepares at most: rules past it are skipped (and logged). */
export const MAX_RUN_PATTERNS = 100;

export type UnsafeReason = 'length' | 'invalid' | 'too_large' | 'backtracking';
/** Why a pattern that may run did not this time: it does not match then. */
export type SkipReason = 'budget' | 'timed_out' | 'unavailable';

/** What the regexes of one message may still spend, and what they skipped. */
export type RegexBudget = {
  /** Patterns a rules run compiled beforehand (`prepareRulePatterns`): they cost no compilation. */
  prepared?: RegexSet;
  /** Work left for linear matches and compilations. */
  linearWork: number;
  /** Prepared linear patterns this message has not run yet, and the work kept for each to read REGEX_INPUT_MAX. */
  reserved: Map<string, number>;
  /** The sum of `reserved`. */
  reservedWork: number;
  fallbackMs: number;
  /** The most one fallback match may take. */
  deadlineMs: number;
  skips: Array<{ pattern: string; reason: SkipReason }>;
};

export function createRegexBudget(
  o: { linearWork?: number; fallbackMs?: number; deadlineMs?: number; prepared?: RegexSet } = {},
): RegexBudget {
  const reserved = new Map<string, number>();
  let reservedWork = 0;
  for (const [pattern, c] of o.prepared?.compiled ?? []) {
    if (c.kind !== 'linear') continue;
    reserved.set(pattern, c.size * REGEX_INPUT_MAX);
    reservedWork += c.size * REGEX_INPUT_MAX;
  }
  return {
    ...(o.prepared ? { prepared: o.prepared } : {}),
    linearWork: o.linearWork ?? MESSAGE_LINEAR_WORK,
    reserved,
    reservedWork,
    fallbackMs: o.fallbackMs ?? FALLBACK_DEADLINE_MS,
    deadlineMs: o.deadlineMs ?? FALLBACK_DEADLINE_MS,
    skips: [],
  };
}

function skip(budget: RegexBudget, pattern: string, reason: SkipReason): false {
  const last = budget.skips[budget.skips.length - 1];
  // A condition run on many recipients repeats the same skip: keep one.
  if (last?.pattern !== pattern || last.reason !== reason) budget.skips.push({ pattern, reason });
  return false;
}

/** `cost`: the compilation work it took (see compileWork). */
type Compiled =
  | { kind: 'linear'; re: RE2JS; size: number; read: number; cost: number }
  | { kind: 'fallback'; source: string; cost: number }
  | { kind: 'unsafe'; reason: UnsafeReason; cost: number };

/** The patterns of one rules run, compiled once for every message of the run. */
export type RegexSet = { readonly compiled: Map<string, Compiled>; compileWorkLeft: number };

// Larger than what a few busy users' runs prepare together; a run never depends on it (it holds its own set).
const CACHE_MAX = 4_000;
/** Least recently used first. */
const cache = new Map<string, Compiled>();

// JavaScript's \s, written with escapes re2js translates.
const JS_SPACE = '\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff';
// The characters of JavaScript's \s, to work out a negated class holding "\S".
const JS_SPACE_CHARS = [...'\t\n\v\f\r \u00a0\u1680\u2028\u2029\u202f\u205f\u3000\ufeff'];
for (let c = 0x2000; c <= 0x200a; c++) JS_SPACE_CHARS.push(String.fromCharCode(c));
const NOTHING = '[^\\x00-\\x{10ffff}]';
const uEscape = (ch: string) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
// JavaScript's "." without the s flag.
const JS_DOT = '[^\\n\\r\\u2028\\u2029]';
const HEX = /^[0-9a-fA-F]$/;
const SAME_CLASS_ESCAPES = new Set(['d', 'D', 'w', 'W', 't', 'n', 'v', 'f', 'r']);
const SAME_ESCAPES = new Set([...SAME_CLASS_ESCAPES, 'b', 'B']);

/**
 * The escape at `i` (pattern[i] is the backslash) with the same meaning in RE2, rewritten if needed, and its
 * length; null when RE2 could read it differently.
 */
function escapeAt(pattern: string, i: number, inClass: boolean): { text: string; length: number } | null {
  const c = pattern[i + 1];
  if (c === undefined) return null;
  const hex = (n: number) => {
    for (let k = 0; k < n; k++) if (!HEX.test(pattern[i + 2 + k] ?? '')) return false;
    return true;
  };
  if (c === 's') return { text: inClass ? JS_SPACE : `[${JS_SPACE}]`, length: 2 };
  if (c === 'S') return inClass ? null : { text: `[^${JS_SPACE}]`, length: 2 }; // see classAt
  if ((inClass ? SAME_CLASS_ESCAPES : SAME_ESCAPES).has(c)) return { text: `\\${c}`, length: 2 };
  if (c === '0') return /[0-9]/.test(pattern[i + 2] ?? '') ? null : { text: '\\x00', length: 2 };
  if (c === 'x') return hex(2) ? { text: pattern.slice(i, i + 4), length: 4 } : null;
  // A surrogate stands for half a character in JavaScript, never in RE2.
  if (c === 'u') {
    return hex(4) && !/^[dD][89a-fA-F]/.test(pattern.slice(i + 2, i + 4))
      ? { text: pattern.slice(i, i + 6), length: 6 }
      : null;
  }
  if (c === 'c')
    return /[a-zA-Z]/.test(pattern[i + 2] ?? '') ? { text: pattern.slice(i, i + 3), length: 3 } : null;
  // Escaped punctuation is the character itself in both; any other letter or digit may differ.
  return /[0-9a-zA-Z]/.test(c) ? null : { text: `\\${c}`, length: 2 };
}

/**
 * The class starting at `start` (pattern[start] is "["), in RE2 syntax with JavaScript's meaning, and its
 * length; null when that cannot be guaranteed. "\S" in a class is not spelt as ranges: RE2 case-folds every
 * character of a range, which costs milliseconds for large ones. A class holding it becomes an alternation
 * with "[^\s]" instead, or, negated, the few space characters it leaves.
 */
function classAt(pattern: string, start: number): { text: string; length: number } | null {
  let i = start + 1;
  const negated = pattern[i] === '^';
  if (negated) i++;
  let body = '';
  let raw = ''; // the class without "\\S", in JavaScript syntax
  let notSpace = false;
  // JavaScript closes the class at the first "]", even right after "[" or "[^".
  for (; i < pattern.length && pattern[i] !== ']'; i++) {
    const c = pattern[i] as string;
    if (c === '\\') {
      if (pattern[i + 1] === 'S') {
        // Next to a "-", taking it out could join a range ("a-\\Sb" would become "a-b").
        if (pattern[i - 1] === '-' || pattern[i + 2] === '-') return null;
        notSpace = true;
        i++;
        continue;
      }
      const e = escapeAt(pattern, i, true);
      if (!e) return null;
      body += e.text;
      raw += pattern.slice(i, i + e.length);
      i += e.length - 1;
      continue;
    }
    body += c === '[' ? '\\[' : c;
    raw += c;
  }
  if (i >= pattern.length) return null; // unclosed: invalid anyway
  const length = i - start + 1;
  if (!notSpace) return { text: `[${negated ? '^' : ''}${body}]`, length };
  if (!negated) return { text: body ? `(?:[${body}]|[^${JS_SPACE}])` : `[^${JS_SPACE}]`, length };
  // [^…\S]: the space characters the rest of the class does not take, worked out with JavaScript itself.
  let restRe: RegExp | null = null;
  try {
    restRe = raw ? new RegExp(`[${raw}]`, 'i') : null;
  } catch {
    return null;
  }
  const left = JS_SPACE_CHARS.filter((ch) => !restRe?.test(ch));
  return { text: left.length ? `[${left.map(uEscape).join('')}]` : NOTHING, length };
}

/** The pattern in RE2 syntax with JavaScript's meaning, or null when that cannot be guaranteed. */
export function toRe2Syntax(pattern: string): string | null {
  // Characters outside the BMP: JavaScript without the u flag sees two units, RE2 one character.
  if (/[\ud800-\udfff]/.test(pattern)) return null;
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i] as string;
    const part = c === '\\' ? escapeAt(pattern, i, false) : c === '[' ? classAt(pattern, i) : null;
    if (c === '\\' || c === '[') {
      if (!part) return null;
      out += part.text;
      i += part.length - 1;
      continue;
    }
    out += c === '.' ? JS_DOT : c;
  }
  try {
    return RE2JS.translateRegExp(out);
  } catch {
    return null;
  }
}

/** The quantifier starting at `i`, if any. */
function isQuantifierAt(pattern: string, i: number): boolean {
  const c = pattern[i];
  return c === '*' || c === '+' || c === '?' || (c === '{' && /^\{\d+(,\d*)?\}/.test(pattern.slice(i)));
}

/** A quantified group that itself holds a quantifier or an alternation: exponential on a backtracking engine. */
export function hasNestedQuantifier(pattern: string): boolean {
  const groups: Array<{ quantified: boolean; alternation: boolean }> = [];
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '[') {
      for (i++; i < pattern.length && pattern[i] !== ']'; i++) if (pattern[i] === '\\') i++;
      continue;
    }
    const top = groups[groups.length - 1];
    if (c === '(') {
      groups.push({ quantified: false, alternation: false });
      if (pattern[i + 1] === '?') i++; // (?: (?= (?<name> … : not a quantifier
      continue;
    }
    if (c === '|') {
      if (top) top.alternation = true;
      continue;
    }
    if (isQuantifierAt(pattern, i)) {
      if (top) top.quantified = true;
      continue;
    }
    if (c === ')') {
      const inner = groups.pop();
      if (!inner) continue;
      if (isQuantifierAt(pattern, i + 1) && (inner.quantified || inner.alternation)) return true;
      const outer = groups[groups.length - 1];
      if (outer && inner.quantified) outer.quantified = true;
    }
  }
  return false;
}

/** The code point of the class item at `i`, if it can end a range, and the item's length. */
function classItemAt(pattern: string, i: number): { cp: number | null; length: number } {
  if (pattern[i] !== '\\') return { cp: pattern.charCodeAt(i), length: 1 };
  const c = pattern[i + 1] ?? '';
  const hex = (n: number) => {
    const h = pattern.slice(i + 2, i + 2 + n);
    return h.length === n && /^[0-9a-fA-F]+$/.test(h) ? Number.parseInt(h, 16) : null;
  };
  const named: Record<string, number> = { t: 9, n: 10, v: 11, f: 12, r: 13, '0': 0 };
  if (c === 'x' && hex(2) !== null) return { cp: hex(2), length: 4 };
  if (c === 'u' && hex(4) !== null) return { cp: hex(4), length: 6 };
  if (c === 'c' && /[a-zA-Z]/.test(pattern[i + 2] ?? ''))
    return { cp: pattern.charCodeAt(i + 2) % 32, length: 3 };
  if (c in named) return { cp: named[c] ?? null, length: 2 };
  return { cp: /[0-9a-zA-Z]/.test(c) ? null : c.charCodeAt(0), length: 2 };
}

/** How many code points the pattern's class ranges span together: RE2 case-folds each one when compiling. */
export function foldSpan(pattern: string): number {
  let span = 0;
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '\\') {
      i++;
      continue;
    }
    if (pattern[i] !== '[') continue;
    i++;
    if (pattern[i] === '^') i++;
    while (i < pattern.length && pattern[i] !== ']') {
      const lo = classItemAt(pattern, i);
      i += lo.length;
      if (pattern[i] === '-' && i + 1 < pattern.length && pattern[i + 1] !== ']') {
        const hi = classItemAt(pattern, i + 1);
        i += 1 + hi.length;
        if (lo.cp !== null && hi.cp !== null) span += Math.max(0, hi.cp - lo.cp + 1);
      }
    }
  }
  return span;
}

/** What compiling a pattern costs, counted from the pattern alone. */
function compileWork(pattern: string, span: number): number {
  return COMPILE_WORK_PER_CHAR * pattern.length + FOLD_WORK_PER_CODE_POINT * span;
}

function compileUncached(pattern: string): Compiled {
  if (pattern.length === 0 || pattern.length > MAX_PATTERN)
    return { kind: 'unsafe', reason: 'length', cost: 0 };
  try {
    new RegExp(pattern, 'i');
  } catch {
    return { kind: 'unsafe', reason: 'invalid', cost: 0 };
  }
  const span = foldSpan(pattern);
  if (span > MAX_FOLD_SPAN) return { kind: 'unsafe', reason: 'too_large', cost: 0 };
  const cost = compileWork(pattern, span);
  const re2 = toRe2Syntax(pattern);
  if (re2 !== null) {
    try {
      const re = RE2JS.compile(re2, RE2JS.CASE_INSENSITIVE | RE2JS.LOOKBEHINDS);
      const size = Math.max(re.programSize(), 1);
      if (size > MAX_PROGRAM_SIZE) return { kind: 'unsafe', reason: 'too_large', cost };
      const read = Math.max(REGEX_INPUT_MAX, Math.floor(LINEAR_BUDGET / size));
      return { kind: 'linear', re, size, read, cost };
    } catch {
      // RE2 cannot express it (a lookahead, a count over 1000…): the fallback runs it.
    }
  }
  if (hasNestedQuantifier(pattern)) return { kind: 'unsafe', reason: 'backtracking', cost };
  startWorker(); // warm it up before the first match needs it
  return { kind: 'fallback', source: pattern, cost };
}

function compile(pattern: string): Compiled {
  let c = cache.get(pattern);
  if (c) {
    cache.delete(pattern);
  } else {
    c = compileUncached(pattern);
    if (cache.size >= CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }
  cache.set(pattern, c);
  return c;
}

export function createRegexSet(compileWork = RUN_COMPILE_WORK): RegexSet {
  return { compiled: new Map(), compileWorkLeft: compileWork };
}

/** Compiles through the cache; `cost` is the compilation work it took (0 on a cache hit). */
function compileCounted(pattern: string): { c: Compiled; cost: number } {
  const hit = cache.has(pattern);
  const c = compile(pattern);
  return { c, cost: hit ? 0 : c.cost };
}

/**
 * Compiles the regex patterns of one rule into a run's set, all or none: null when the rule may run, or the
 * first pattern that keeps it from running: unsafe, past MAX_RUN_PATTERNS distinct patterns in the run, or
 * ('budget') not in the cache once the run did RUN_COMPILE_WORK of compiling. What a run compiled stays in the
 * cache, so a later run gets further.
 */
export function prepareRulePatterns(
  set: RegexSet,
  patterns: readonly string[],
): { pattern: string; reason: UnsafeReason | 'too_many' | 'budget' } | null {
  const fresh = new Map<string, Compiled>();
  for (const pattern of patterns) {
    if (set.compiled.has(pattern) || fresh.has(pattern)) continue;
    if (set.compileWorkLeft <= 0 && !cache.has(pattern)) return { pattern, reason: 'budget' };
    const { c, cost } = compileCounted(pattern);
    set.compileWorkLeft -= cost;
    if (c.kind === 'unsafe') return { pattern, reason: c.reason };
    fresh.set(pattern, c);
  }
  const first = fresh.keys().next().value;
  if (first !== undefined && set.compiled.size + fresh.size > MAX_RUN_PATTERNS) {
    return { pattern: first, reason: 'too_many' };
  }
  for (const [pattern, c] of fresh) set.compiled.set(pattern, c);
  return null;
}

/** Frees what the run's matches cached (RE2's lazy DFA states, up to megabytes per pattern). */
export function releaseRegexSet(set: RegexSet): void {
  for (const c of set.compiled.values()) if (c.kind === 'linear') c.re.reset();
}

/**
 * Why a pattern must not run, or null when it may: empty or too long, invalid, too large for the linear
 * engine, or shaped for exponential backtracking. It depends on the pattern alone.
 */
export function unsafeReason(pattern: string): UnsafeReason | null {
  const c = compile(pattern);
  return c.kind === 'unsafe' ? c.reason : null;
}

/** True for a pattern that must not run (see `unsafeReason`). */
export function isUnsafePattern(pattern: string): boolean {
  return unsafeReason(pattern) !== null;
}

/** How a pattern runs: linear (with its worst-case work for one match), fallback, or not at all. */
export function patternEngine(
  pattern: string,
): { engine: 'linear'; work: number; size: number } | { engine: 'fallback' } | null {
  const c = compile(pattern);
  if (c.kind === 'linear') return { engine: 'linear', work: c.size * c.read, size: c.size };
  return c.kind === 'fallback' ? { engine: 'fallback' } : null;
}

// The fallback worker. Shared state: [0] id of the last answer, [1] its result (0 no, 1 yes, 2 error),
// [2] 1 once the worker listens. It also posts one message then, for a caller waiting without blocking.
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const state = new Int32Array(workerData);
parentPort.on('message', ({ id, source, input }) => {
  let result = 2;
  try { result = new RegExp(source, 'i').test(input) ? 1 : 0; } catch {}
  Atomics.store(state, 1, result);
  Atomics.store(state, 0, id);
  Atomics.notify(state, 0);
});
Atomics.store(state, 2, 1);
Atomics.notify(state, 2);
parentPort.postMessage('ready');
`;

/** `readyBy`: when a match stops waiting for it to listen (performance.now()). */
type FallbackWorker = { worker: Worker; state: Int32Array; readyBy: number; ready: Promise<void> };

let workerSource = WORKER_SOURCE;
/** How long a match waits for a starting worker to listen; WORKER_START_MS except in tests. */
let workerStartMs = WORKER_START_MS;
let fallback: FallbackWorker | null = null;
let lastId = 0;

/** Starts the fallback worker if none is running; never waits for it. */
function startWorker(): FallbackWorker | null {
  if (fallback) return fallback;
  try {
    const state = new Int32Array(new SharedArrayBuffer(12));
    const worker = new Worker(workerSource, { eval: true, workerData: state.buffer });
    worker.unref();
    let settle = () => {};
    const ready = new Promise<void>((resolve) => {
      settle = resolve;
    });
    worker.once('message', () => settle());
    const self = { worker, state, readyBy: performance.now() + workerStartMs, ready };
    const drop = () => {
      settle();
      if (fallback === self) fallback = null;
    };
    worker.on('error', drop);
    worker.on('exit', drop);
    fallback = self;
    return self;
  } catch {
    return null;
  }
}

/** Stops the fallback worker; the next fallback match starts another. */
export function stopFallbackWorker(): void {
  const w = fallback;
  fallback = null;
  if (w) void w.worker.terminate();
}

/**
 * Waits, without blocking the event loop, until the set's fallback patterns have a worker listening (or it is
 * past WORKER_START_MS). A run calls it before each message, so a worker started to replace one stopped at a
 * deadline is ready before the next message needs it.
 */
export async function regexSetReady(set: RegexSet): Promise<void> {
  if (![...set.compiled.values()].some((c) => c.kind === 'fallback')) return;
  const w = startWorker();
  if (!w || Atomics.load(w.state, 2) !== 0) return;
  const left = w.readyBy - performance.now();
  if (left <= 0) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([w.ready, new Promise((resolve) => (timer = setTimeout(resolve, left)))]);
  clearTimeout(timer);
}

/**
 * Tests only: replace the worker's source (null restores it), to simulate a worker that never starts; a
 * function gets the real source.
 */
export function setFallbackWorkerSourceForTests(source: string | null | ((real: string) => string)): void {
  stopFallbackWorker();
  workerSource = typeof source === 'function' ? source(WORKER_SOURCE) : (source ?? WORKER_SOURCE);
}

/**
 * Tests only: how long a match waits for a starting worker to listen (null restores WORKER_START_MS). Applies to
 * the next worker started. Lets a test that needs a working fallback not depend on how fast a loaded host
 * starts a thread.
 */
export function setWorkerStartMsForTests(ms: number | null): void {
  workerStartMs = ms ?? WORKER_START_MS;
}

/** Waits until `state[index]` leaves `from` or `deadline` (performance.now()) passes. */
function waitWhile(state: Int32Array, index: number, from: number, deadline: number): boolean {
  for (;;) {
    if (Atomics.load(state, index) !== from) return true;
    const left = deadline - performance.now();
    if (left <= 0) return false;
    Atomics.wait(state, index, from, left);
  }
}

/** Runs a fallback pattern in the worker for at most `ms`; `spent`: how long the match itself took. */
function runFallback(
  source: string,
  input: string,
  ms: number,
): { result: boolean | 'timed_out' | 'unavailable'; spent: number } {
  const w = startWorker();
  if (!w) return { result: 'unavailable', spent: 0 };
  // Normally listening already (a run awaits regexSetReady). Its start is not the pattern's time: the deadline
  // runs from when it listens.
  if (!waitWhile(w.state, 2, 0, w.readyBy)) {
    stopFallbackWorker(); // the next message tries a new one
    return { result: 'unavailable', spent: 0 };
  }
  const started = performance.now();
  const deadline = started + ms;
  lastId = (lastId % 0x7fffffff) + 1;
  const id = lastId;
  // One match at a time, and a worker answers only its own: the next change of [0] is this answer.
  const before = Atomics.load(w.state, 0);
  w.worker.postMessage({ id, source, input });
  if (waitWhile(w.state, 0, before, deadline) && Atomics.load(w.state, 0) === id) {
    return { result: Atomics.load(w.state, 1) === 1, spent: performance.now() - started };
  }
  // Still running: stop it (V8 interrupts the regex) and warm a new one for the next match.
  stopFallbackWorker();
  startWorker();
  return { result: 'timed_out', spent: performance.now() - started };
}

/**
 * Whether a rule pattern matches `input`, case-insensitive, drawing on `budget`. An unsafe pattern never
 * matches; a match the budget, the deadline or an unavailable worker cut short does not match and is listed in
 * `budget.skips`.
 */
export function regexMatches(
  pattern: string,
  input: string,
  budget: RegexBudget = createRegexBudget(),
): boolean {
  let c = budget.prepared?.compiled.get(pattern) ?? cache.get(pattern);
  if (!c) {
    // Compiling costs too (milliseconds for a large class): it draws on the message's budget.
    if (budget.linearWork <= 0) return skip(budget, pattern, 'budget');
    const counted = compileCounted(pattern);
    budget.linearWork -= counted.cost;
    c = counted.c;
  }
  if (c.kind === 'unsafe') return false;
  if (c.kind === 'linear') {
    const own = budget.reserved.get(pattern);
    if (own !== undefined) {
      budget.reserved.delete(pattern);
      budget.reservedWork -= own;
    }
    // Read what the pattern's size and the work left allow, but at least REGEX_INPUT_MAX characters (or the
    // whole field): past that, skip rather than read less. Beyond that minimum, only the work not kept for the
    // prepared patterns still to run.
    const least = Math.min(input.length, REGEX_INPUT_MAX);
    const spare = Math.floor((budget.linearWork - budget.reservedWork) / c.size);
    const affordable = Math.min(c.read, Math.floor(budget.linearWork / c.size), Math.max(least, spare));
    if (affordable < least) return skip(budget, pattern, 'budget');
    const text = input.length > affordable ? input.slice(0, affordable) : input;
    budget.linearWork -= c.size * Math.max(text.length, 1);
    return c.re.test(text);
  }
  if (budget.fallbackMs <= 0) return skip(budget, pattern, 'budget');
  const { result, spent } = runFallback(
    c.source,
    input.length > REGEX_INPUT_MAX ? input.slice(0, REGEX_INPUT_MAX) : input,
    Math.min(budget.deadlineMs, budget.fallbackMs),
  );
  // A worker that did not start is not waited for again in this message.
  budget.fallbackMs = result === 'unavailable' ? 0 : budget.fallbackMs - spent;
  return typeof result === 'boolean' ? result : skip(budget, pattern, result);
}
