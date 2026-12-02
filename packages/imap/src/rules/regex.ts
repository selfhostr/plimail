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
/** Linear work for every regex of one message together: some hundreds of milliseconds at the very worst. */
export const MESSAGE_LINEAR_WORK = 8_000_000;
/** How long one fallback match may run, and every fallback match of one message together. */
export const FALLBACK_DEADLINE_MS = 50;

export type UnsafeReason = 'length' | 'invalid' | 'too_large' | 'backtracking';
/** Why a pattern that may run did not this time: it does not match then. */
export type SkipReason = 'budget' | 'timed_out' | 'unavailable';

/** What the regexes of one message may still spend, and what they skipped. */
export type RegexBudget = {
  linearWork: number;
  fallbackMs: number;
  /** The most one fallback match may take. */
  deadlineMs: number;
  skips: Array<{ pattern: string; reason: SkipReason }>;
};

export function createRegexBudget(
  o: { linearWork?: number; fallbackMs?: number; deadlineMs?: number } = {},
): RegexBudget {
  return {
    linearWork: o.linearWork ?? MESSAGE_LINEAR_WORK,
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

const CACHE_MAX = 1_000;
/** Least recently used first. */
const cache = new Map<string, Compiled>();

// JavaScript's \s, written with escapes re2js translates.
const JS_SPACE = '\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff';
// Its complement, as ranges, for "\S" inside a class (RE2 has no class subtraction).
const JS_NOT_SPACE =
  '\\x00-\\x08\\x0e-\\x1f\\x21-\\x9f\\xa1-\\u167f\\u1681-\\u1fff\\u200b-\\u2027\\u202a-\\u202e\\u2030-\\u205e' +
  '\\u2060-\\u2fff\\u3001-\\ufefe\\uff00-\\x{10ffff}';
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
  if (c === 'S') return { text: inClass ? JS_NOT_SPACE : `[^${JS_SPACE}]`, length: 2 };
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

/** The pattern in RE2 syntax with JavaScript's meaning, or null when that cannot be guaranteed. */
export function toRe2Syntax(pattern: string): string | null {
  // Characters outside the BMP: JavaScript without the u flag sees two units, RE2 one character.
  if (/[\ud800-\udfff]/.test(pattern)) return null;
  let out = '';
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i] as string;
    if (c === '\\') {
      const e = escapeAt(pattern, i, inClass);
      if (!e) return null;
      out += e.text;
      i += e.length - 1;
      continue;
    }
    if (inClass) {
      if (c === ']') inClass = false;
      else if (c === '[') {
        out += '\\[';
        continue;
      }
      out += c;
      continue;
    }
    if (c === '[') {
      inClass = true;
      out += c;
      if (pattern[i + 1] === '^') out += pattern[++i];
      // "[]" and "[^]": JavaScript closes the class at once.
      if (pattern[i + 1] === ']') {
        out += ']';
        i++;
        inClass = false;
      }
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
): { engine: 'linear'; work: number } | { engine: 'fallback' } | null {
  const c = compile(pattern);
  if (c.kind === 'linear') return { engine: 'linear', work: c.size * c.read };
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
  const c = compile(pattern);
  if (c.kind === 'unsafe') return false;
  if (c.kind === 'linear') {
    const text = input.length > c.read ? input.slice(0, c.read) : input;
    const work = c.size * Math.max(text.length, 1);
    if (work > budget.linearWork) return skip(budget, pattern, 'budget');
    budget.linearWork -= work;
    return c.re.test(text);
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
