// Rule regexes: user patterns run on every new INBOX message, on the event loop, so each match must take a
// bounded time whatever the pattern. Two ways to run one:
// 1. Linear (almost every pattern): re2js, an RE2 port that never backtracks. A match costs at most the
//    compiled program size times the characters read, so the pattern's size sets how much of the field is read
//    (LINEAR_BUDGET), and a pattern too large to read even REGEX_INPUT_MAX characters is refused.
// 2. Fallback (what RE2 cannot express: backreferences, lookaheads, identity escapes such as "\p" or "\A"
//    that RE2 reads differently, counts over 1000): V8 in a worker thread, waited for at most
//    FALLBACK_DEADLINE_MS. A pattern that misses the deadline is disabled for the life of the process.
//    A fallback pattern shaped for exponential backtracking (a quantified group holding a quantifier or an
//    alternation) is refused outright, as the old engine did.
// Semantics follow JavaScript's `new RegExp(pattern, 'i')`: before compiling for RE2, "." and "\s" are
// rewritten to JavaScript's sets, and any escape whose meaning could differ goes to the fallback instead.
import { Worker } from 'node:worker_threads';
import { RE2JS } from 're2js';

export const MAX_PATTERN = 200;
/** A linear match reads at least this much of a field; a pattern too large for it is refused. */
export const REGEX_INPUT_MAX = 4096;
/** Program size times characters read, for one linear match: a few tens of milliseconds at worst. */
export const LINEAR_BUDGET = 2_000_000;
/** The largest RE2 program accepted. */
export const MAX_PROGRAM_SIZE = Math.floor(LINEAR_BUDGET / REGEX_INPUT_MAX);
/** How long a fallback match may run before the pattern is disabled. */
export const FALLBACK_DEADLINE_MS = 50;
/** How long the fallback worker may take to start. */
const WORKER_START_MS = 5_000;

export type UnsafeReason = 'length' | 'invalid' | 'too_large' | 'backtracking' | 'timed_out';

type Compiled =
  | { kind: 'linear'; re: RE2JS; read: number }
  | { kind: 'fallback'; re: RegExp }
  | { kind: 'unsafe'; reason: UnsafeReason };

const CACHE_MAX = 1_000;
const cache = new Map<string, Compiled>();
/** Fallback patterns that missed the deadline in this process. */
const timedOut = new Set<string>();

// JavaScript's \s, written with escapes re2js translates.
const JS_SPACE = '\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff';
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
  if (c === 'S') return inClass ? null : { text: `[^${JS_SPACE}]`, length: 2 };
  if ((inClass ? SAME_CLASS_ESCAPES : SAME_ESCAPES).has(c)) return { text: `\\${c}`, length: 2 };
  if (c === '0') return /[0-9]/.test(pattern[i + 2] ?? '') ? null : { text: '\\x00', length: 2 };
  if (c === 'x') return hex(2) ? { text: pattern.slice(i, i + 4), length: 4 } : null;
  if (c === 'u') return hex(4) ? { text: pattern.slice(i, i + 6), length: 6 } : null;
  if (c === 'c')
    return /[a-zA-Z]/.test(pattern[i + 2] ?? '') ? { text: pattern.slice(i, i + 3), length: 3 } : null;
  // Escaped punctuation is the character itself in both; any other letter or digit may differ.
  return /[0-9a-zA-Z]/.test(c) ? null : { text: `\\${c}`, length: 2 };
}

/** The pattern in RE2 syntax with JavaScript's meaning, or null when that cannot be guaranteed. */
export function toRe2Syntax(pattern: string): string | null {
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
  let js: RegExp;
  try {
    js = new RegExp(pattern, 'i');
  } catch {
    return { kind: 'unsafe', reason: 'invalid' };
  }
  const re2 = toRe2Syntax(pattern);
  if (re2 !== null) {
    try {
      const re = RE2JS.compile(re2, RE2JS.CASE_INSENSITIVE | RE2JS.LOOKBEHINDS);
      const size = re.programSize();
      if (size > MAX_PROGRAM_SIZE) return { kind: 'unsafe', reason: 'too_large' };
      return {
        kind: 'linear',
        re,
        read: Math.max(REGEX_INPUT_MAX, Math.floor(LINEAR_BUDGET / Math.max(size, 1))),
      };
    } catch {
      // RE2 cannot express it (a lookahead, a count over 1000…): the fallback runs it.
    }
  }
  if (hasNestedQuantifier(pattern)) return { kind: 'unsafe', reason: 'backtracking' };
  return { kind: 'fallback', re: js };
}

function compile(pattern: string): Compiled {
  if (timedOut.has(pattern)) return { kind: 'unsafe', reason: 'timed_out' };
  let c = cache.get(pattern);
  if (!c) {
    c = compileUncached(pattern);
    if (cache.size >= CACHE_MAX) cache.clear();
    cache.set(pattern, c);
  }
  return c;
}

/**
 * Why a pattern must not run, or null when it may: too long or empty, invalid, too large for the linear
 * engine, shaped for exponential backtracking, or disabled after missing the fallback deadline.
 */
export function unsafeReason(pattern: string): UnsafeReason | null {
  const c = compile(pattern);
  return c.kind === 'unsafe' ? c.reason : null;
}

/** How a pattern runs: linear (with its worst-case work, program size times characters read), fallback, or not. */
export function patternEngine(
  pattern: string,
): { engine: 'linear'; work: number } | { engine: 'fallback' } | null {
  const c = compile(pattern);
  if (c.kind === 'linear') return { engine: 'linear', work: c.re.programSize() * c.read };
  return c.kind === 'fallback' ? { engine: 'fallback' } : null;
}

/** True for a pattern that must not run (see `unsafeReason`). */
export function isUnsafePattern(pattern: string): boolean {
  return unsafeReason(pattern) !== null;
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

let fallback: { worker: Worker; state: Int32Array } | null = null;
let lastId = 0;

function fallbackWorker(): { worker: Worker; state: Int32Array } | null {
  if (fallback) return fallback;
  const state = new Int32Array(new SharedArrayBuffer(12));
  const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: state.buffer });
  worker.unref();
  worker.on('error', () => {
    if (fallback?.worker === worker) fallback = null;
  });
  if (Atomics.wait(state, 2, 0, WORKER_START_MS) === 'timed-out') {
    void worker.terminate();
    return null;
  }
  fallback = { worker, state };
  return fallback;
}

/** Runs a fallback pattern in the worker; null when it missed the deadline (or the worker is unavailable). */
function runFallback(re: RegExp, input: string): boolean | null {
  const w = fallbackWorker();
  if (!w) return null;
  lastId = (lastId % 0x7fffffff) + 1;
  const id = lastId;
  w.worker.postMessage({ id, source: re.source, input });
  const deadline = performance.now() + FALLBACK_DEADLINE_MS;
  for (;;) {
    const seen = Atomics.load(w.state, 0);
    if (seen === id) return Atomics.load(w.state, 1) === 1;
    const left = deadline - performance.now();
    if (left <= 0) break;
    Atomics.wait(w.state, 0, seen, left);
  }
  // Still running: stop it (V8 interrupts the regex) and start afresh next time.
  fallback = null;
  void w.worker.terminate();
  return null;
}

/**
 * Whether a rule pattern matches `input`, case-insensitive, in bounded time. An unsafe pattern never matches;
 * a fallback pattern that misses the deadline never matches and is unsafe from then on.
 */
export function regexMatches(pattern: string, input: string): boolean {
  const c = compile(pattern);
  if (c.kind === 'unsafe') return false;
  if (c.kind === 'linear') return c.re.test(input.length > c.read ? input.slice(0, c.read) : input);
  const result = runFallback(c.re, input);
  if (result !== null) return result;
  if (timedOut.size >= CACHE_MAX) timedOut.clear();
  timedOut.add(pattern);
  return false;
}
