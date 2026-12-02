// Rule regexes: user patterns run on every new INBOX message, on the event loop, so matching must take a
// bounded time whatever the pattern and whatever the mail. Two ways to run one:
// 1. Linear (almost every pattern): re2js, an RE2 port that never backtracks. A match costs at most the
//    compiled program size times the characters read ("work"). The pattern's size sets how much of a field one
//    match reads (LINEAR_BUDGET / size, at least REGEX_INPUT_MAX), and a pattern too large to read even
//    REGEX_INPUT_MAX characters is refused.
// 2. Fallback (what RE2 cannot express: backreferences, lookaheads, identity escapes such as "\p" or "\A"
//    that RE2 reads differently, counts over 1000): V8 in a worker thread, on the first REGEX_INPUT_MAX
//    characters, waited for at most FALLBACK_DEADLINE_MS. A miss means "no match" for that call only: a
//    pattern is never disabled because of what one mail contained. A fallback pattern shaped for exponential
//    backtracking (a quantified group holding a quantifier or an alternation) is refused, as the old engine did.
// Every match draws on a RegexBudget, one per message: linear work and fallback time are both capped, so a
// message with many recipients or many rules cannot stall the server either. Past the budget a condition
// does not match, and the skip is reported to the caller (which logs it).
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
 * Milliseconds the linear matches (and compilations) of one message may take together. Spent time is measured;
 * before a match, its worst case is estimated at WORK_PER_MS, so the last match cannot overrun it by much.
 */
export const MESSAGE_LINEAR_MS = 150;
/** Linear work RE2 does per millisecond at worst (NFA on input built to defeat its DFA), on modest hardware. */
export const WORK_PER_MS = 25_000;
/** How long one fallback match may run, and every fallback match of one message together. */
export const FALLBACK_DEADLINE_MS = 50;
/** Milliseconds a rules run may spend compiling patterns missing from the cache; the rest wait for a later run. */
export const RUN_COMPILE_MS = 100;
/** Distinct regex patterns one rules run prepares at most: rules past it are skipped (and logged). */
export const MAX_RUN_PATTERNS = 100;

export type UnsafeReason = 'length' | 'invalid' | 'too_large' | 'backtracking';
/** Why a pattern that may run did not this time: it does not match then. */
export type SkipReason = 'budget' | 'timed_out' | 'unavailable';

/** What the regexes of one message may still spend, and what they skipped. */
export type RegexBudget = {
  /** Patterns a rules run compiled beforehand (`prepareRulePatterns`): they cost no compilation. */
  prepared?: RegexSet;
  /** Milliseconds left for linear matches and compilations. */
  linearMs: number;
  fallbackMs: number;
  /** The most one fallback match may take. */
  deadlineMs: number;
  skips: Array<{ pattern: string; reason: SkipReason }>;
};

export function createRegexBudget(
  o: { linearMs?: number; fallbackMs?: number; deadlineMs?: number; prepared?: RegexSet } = {},
): RegexBudget {
  return {
    ...(o.prepared ? { prepared: o.prepared } : {}),
    linearMs: o.linearMs ?? MESSAGE_LINEAR_MS,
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

type Compiled =
  | { kind: 'linear'; re: RE2JS; size: number; read: number }
  | { kind: 'fallback'; source: string }
  | { kind: 'unsafe'; reason: UnsafeReason };

/** The patterns of one rules run, compiled once for every message of the run. */
export type RegexSet = {
  readonly compiled: Map<string, Compiled>;
  compileMsLeft: number;
  /** Linear milliseconds each message of the run gets (MESSAGE_LINEAR_MS by default). */
  readonly messageLinearMs?: number;
};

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

function compileUncached(pattern: string): Compiled {
  if (pattern.length === 0 || pattern.length > MAX_PATTERN) return { kind: 'unsafe', reason: 'length' };
  try {
    new RegExp(pattern, 'i');
  } catch {
    return { kind: 'unsafe', reason: 'invalid' };
  }
  const re2 = toRe2Syntax(pattern);
  if (re2 !== null) {
    try {
      const re = RE2JS.compile(re2, RE2JS.CASE_INSENSITIVE | RE2JS.LOOKBEHINDS);
      const size = Math.max(re.programSize(), 1);
      if (size > MAX_PROGRAM_SIZE) return { kind: 'unsafe', reason: 'too_large' };
      return { kind: 'linear', re, size, read: Math.max(REGEX_INPUT_MAX, Math.floor(LINEAR_BUDGET / size)) };
    } catch {
      // RE2 cannot express it (a lookahead, a count over 1000…): the fallback runs it.
    }
  }
  if (hasNestedQuantifier(pattern)) return { kind: 'unsafe', reason: 'backtracking' };
  startWorker(); // warm it up before the first match needs it
  return { kind: 'fallback', source: pattern };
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

export function createRegexSet(compileMs = RUN_COMPILE_MS, messageLinearMs?: number): RegexSet {
  return {
    compiled: new Map(),
    compileMsLeft: compileMs,
    ...(messageLinearMs === undefined ? {} : { messageLinearMs }),
  };
}

/** Compiles through the cache; `ms` is the time spent compiling (0 on a cache hit). */
function compileTimed(pattern: string): { c: Compiled; ms: number } {
  if (cache.has(pattern)) return { c: compile(pattern), ms: 0 };
  const started = performance.now();
  const c = compile(pattern);
  return { c, ms: performance.now() - started };
}

/**
 * Compiles the regex patterns of one rule into a run's set, all or none: null when the rule may run, or the
 * first pattern that keeps it from running: unsafe, past MAX_RUN_PATTERNS distinct patterns in the run, or
 * ('budget') not in the cache once the run spent RUN_COMPILE_MS compiling. What a run compiled stays in the
 * cache, so a later run gets further.
 */
export function prepareRulePatterns(
  set: RegexSet,
  patterns: readonly string[],
): { pattern: string; reason: UnsafeReason | 'too_many' | 'budget' } | null {
  const fresh = new Map<string, Compiled>();
  for (const pattern of patterns) {
    if (set.compiled.has(pattern) || fresh.has(pattern)) continue;
    if (set.compileMsLeft <= 0 && !cache.has(pattern)) return { pattern, reason: 'budget' };
    const { c, ms } = compileTimed(pattern);
    set.compileMsLeft -= ms;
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
// [2] 1 once the worker listens.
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
`;

let workerSource = WORKER_SOURCE;
let fallback: { worker: Worker; state: Int32Array } | null = null;
let lastId = 0;

/** Starts the fallback worker if none is running; never waits for it. */
function startWorker(): { worker: Worker; state: Int32Array } | null {
  if (fallback) return fallback;
  try {
    const state = new Int32Array(new SharedArrayBuffer(12));
    const worker = new Worker(workerSource, { eval: true, workerData: state.buffer });
    worker.unref();
    const self = { worker, state };
    const drop = () => {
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

/** Tests only: replace the worker's source (null restores it), to simulate a worker that never starts. */
export function setFallbackWorkerSourceForTests(source: string | null): void {
  stopFallbackWorker();
  workerSource = source ?? WORKER_SOURCE;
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

/** Runs a fallback pattern in the worker within `deadline`. */
function runFallback(source: string, input: string, deadline: number): boolean | 'timed_out' | 'unavailable' {
  const w = startWorker();
  if (!w) return 'unavailable';
  // Normally warm already (started when the pattern was compiled); its start counts against the deadline.
  if (!waitWhile(w.state, 2, 0, deadline)) return 'unavailable';
  lastId = (lastId % 0x7fffffff) + 1;
  const id = lastId;
  // One match at a time, and a worker answers only its own: the next change of [0] is this answer.
  const before = Atomics.load(w.state, 0);
  w.worker.postMessage({ id, source, input });
  if (waitWhile(w.state, 0, before, deadline) && Atomics.load(w.state, 0) === id) {
    return Atomics.load(w.state, 1) === 1;
  }
  // Still running: stop it (V8 interrupts the regex) and warm a new one for the next match.
  stopFallbackWorker();
  startWorker();
  return 'timed_out';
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
    if (budget.linearMs <= 0) return skip(budget, pattern, 'budget');
    const timed = compileTimed(pattern);
    budget.linearMs -= timed.ms;
    c = timed.c;
  }
  if (c.kind === 'unsafe') return false;
  if (c.kind === 'linear') {
    // Read what the pattern's size and, at worst-case speed, the time left allow, but at least
    // REGEX_INPUT_MAX characters (or the whole field): past that, skip rather than read less.
    const affordable = Math.min(c.read, Math.floor((budget.linearMs * WORK_PER_MS) / c.size));
    if (affordable < Math.min(input.length, REGEX_INPUT_MAX)) return skip(budget, pattern, 'budget');
    const text = input.length > affordable ? input.slice(0, affordable) : input;
    const started = performance.now();
    const found = c.re.test(text);
    budget.linearMs -= performance.now() - started;
    return found;
  }
  if (budget.fallbackMs <= 0) return skip(budget, pattern, 'budget');
  const started = performance.now();
  const result = runFallback(
    c.source,
    input.length > REGEX_INPUT_MAX ? input.slice(0, REGEX_INPUT_MAX) : input,
    started + Math.min(budget.deadlineMs, budget.fallbackMs),
  );
  budget.fallbackMs -= performance.now() - started;
  return typeof result === 'boolean' ? result : skip(budget, pattern, result);
}
