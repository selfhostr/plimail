import { describe, expect, it } from 'vitest';
import {
  FALLBACK_DEADLINE_MS,
  isUnsafePattern,
  LINEAR_BUDGET,
  patternEngine,
  REGEX_INPUT_MAX,
  regexMatches,
  toRe2Syntax,
  unsafeReason,
} from './regex.ts';

// A generous wall-clock ceiling: the real bound is the work count checked below, this only catches a
// pattern that slipped through to backtracking (these took 1 to 32 s before), without flaking on a slow CI.
const SLOW_MS = 2_000;

const timed = <T>(f: () => T): { value: T; ms: number } => {
  const started = performance.now();
  const value = f();
  return { value, ms: performance.now() - started };
};

describe('slow patterns are bounded or refused', () => {
  const field = 'a'.repeat(REGEX_INPUT_MAX);

  it.each([
    '.*a{0,999}x',
    'a*a?a?a?a?a?a?a?a?a?x',
    '.*a.?.?.?.?.?.?.?.?.?x',
    '.*.*.*.*x',
    '(a+)+x',
    '(a|a)*x',
    '(a|aa)+x',
    '.*(?:a.{0,99}){10}x',
  ])('%s', (pattern) => {
    const engine = patternEngine(pattern);
    if (engine === null) {
      expect(isUnsafePattern(pattern)).toBe(true);
    } else {
      expect(engine).toMatchObject({ engine: 'linear' });
      if (engine.engine === 'linear') expect(engine.work).toBeLessThanOrEqual(LINEAR_BUDGET);
    }
    const { value, ms } = timed(() => regexMatches(pattern, field));
    expect(value).toBe(false);
    expect(ms).toBeLessThan(SLOW_MS);
  });

  it('refuses a pattern too large to read REGEX_INPUT_MAX characters within the budget', () => {
    expect(unsafeReason('.*a{0,999}x')).toBe('too_large');
  });

  it('every accepted linear pattern reads the field within LINEAR_BUDGET', () => {
    for (const pattern of [
      '.*foo.*',
      '[a-z]+@[a-z]+\\.com',
      'a{0,200}b',
      '(?:a|b|c|d){1,50}x',
      '\\w+\\s\\w+',
    ]) {
      const engine = patternEngine(pattern);
      expect(engine?.engine).toBe('linear');
      if (engine?.engine === 'linear') expect(engine.work).toBeLessThanOrEqual(LINEAR_BUDGET);
    }
  });

  it('a backreference runs in the fallback, misses the deadline, and is disabled from then on', () => {
    const pattern = '(.*)\\1x';
    expect(isUnsafePattern(pattern)).toBe(false);
    expect(patternEngine(pattern)).toEqual({ engine: 'fallback' });
    const first = timed(() => regexMatches(pattern, field));
    expect(first.value).toBe(false);
    expect(first.ms).toBeGreaterThanOrEqual(FALLBACK_DEADLINE_MS - 5);
    expect(first.ms).toBeLessThan(SLOW_MS);
    expect(unsafeReason(pattern)).toBe('timed_out');
    const again = timed(() => regexMatches(pattern, 'aax'));
    expect(again.value).toBe(false);
    expect(again.ms).toBeLessThan(FALLBACK_DEADLINE_MS);
  });

  it('the fallback still runs after a worker was stopped', () => {
    expect(regexMatches('(\\w)\\1', 'hello')).toBe(true);
    expect(regexMatches('(\\w)\\1', 'helo')).toBe(false);
  });

  it('refuses a fallback pattern shaped for exponential backtracking', () => {
    expect(unsafeReason('(a+)+\\1')).toBe('backtracking');
    expect(unsafeReason('(a|b)*(?=c)')).toBe('backtracking');
  });
});

describe('usual patterns are accepted and correct', () => {
  it.each([
    ['.*foo.*', 'a FOO b', 'a fo b'],
    ['foo.*bar.*baz', 'foo, bar and baz', 'foo, baz and bar'],
    ['[a-z]+@[a-z]+\\.com', 'Write to BOB@EXAMPLE.COM today', 'bob@example.org'],
    ['\\w+\\s\\w+', 'two words', 'one'],
    ['^invoice\\s+#\\d{4,}$', 'Invoice #20261', 'Invoice #123'],
    ['\\bnews(letter)?\\b', 'Weekly Newsletter', 'newsletters'],
    ['(?:foo|bar)', 'a bar', 'baz'],
    ['invoice.*?paid', 'invoice 12 paid', 'paid invoice'],
    ['(a+)+$', 'aaaa', 'aaab'],
  ])('%s', (pattern, yes, no) => {
    expect(isUnsafePattern(pattern)).toBe(false);
    expect(patternEngine(pattern)?.engine).toBe('linear');
    expect(regexMatches(pattern, yes)).toBe(true);
    expect(regexMatches(pattern, no)).toBe(false);
  });

  it('lookaheads and backreferences, which RE2 cannot express, still work through the fallback', () => {
    expect(patternEngine('@(?!example\\.com)')).toEqual({ engine: 'fallback' });
    expect(regexMatches('@(?!example\\.com)', 'x@other.org')).toBe(true);
    expect(regexMatches('@(?!example\\.com)', 'x@Example.com')).toBe(false);
    expect(regexMatches('^(\\w+) \\1$', 'bye BYE')).toBe(true);
  });

  it('reads past REGEX_INPUT_MAX when the pattern is small', () => {
    expect(regexMatches('needle', `${'x'.repeat(50_000)}needle`)).toBe(true);
  });

  it('refuses what cannot run', () => {
    expect(unsafeReason('')).toBe('length');
    expect(unsafeReason('x'.repeat(201))).toBe('length');
    expect(unsafeReason('(unclosed')).toBe('invalid');
    expect(unsafeReason('[')).toBe('invalid');
  });
});

describe('JavaScript semantics on the linear engine', () => {
  // Each pattern is compared with `new RegExp(pattern, 'i')` on every input.
  const inputs = [
    '',
    'a',
    'A b',
    'a\nb',
    'a\rb',
    'a b',
    'tab\there',
    'nbsp here',
    'vt\u000bhere',
    'p{L}',
    'Ab1_',
    'x{,3}',
    ']',
    'étÉ',
    'café',
    'line one\nline two',
    'a[b]c',
    'A\u0000B',
  ];
  it.each([
    '.',
    'a.b',
    '^a.b$',
    '\\s',
    '\\S+',
    '[\\s]',
    '[^\\s]',
    '[\\d\\s]',
    '\\w\\b',
    '\\W',
    '[\\w-]',
    'p\\{L\\}',
    '\\u00e9',
    '[\\u00c0-\\u00ff]',
    '\\x41',
    '\\cA',
    'x{,3}',
    '\\]',
    '[\\]]',
    '\\[b\\]',
    '[[]',
    '[^]',
    '\\0',
    '^$',
    'line$',
    '^line',
    '(?<n>b)',
    '(?<=a)b',
    '(?<!a)b',
    '\\t',
    '\\v',
    '[^a-z]',
    'É',
    'b|',
  ])('%s', (pattern) => {
    const js = new RegExp(pattern, 'i');
    for (const input of inputs)
      expect([pattern, input, regexMatches(pattern, input)]).toEqual([pattern, input, js.test(input)]);
  });

  it('sends escapes RE2 reads differently to the fallback', () => {
    for (const pattern of [
      '\\p{L}',
      '\\A',
      '\\z',
      '\\Q',
      '\\1',
      '\\u{41}',
      '\\x4',
      '\\c1',
      '[\\S]',
      '[\\b]',
      '\\k<n>',
    ]) {
      expect(toRe2Syntax(pattern)).toBeNull();
    }
    // In JavaScript without the u flag, "\p{L}" is the text "p{L}".
    expect(regexMatches('\\p{L}', 'p{L}')).toBe(true);
    expect(regexMatches('\\p{L}', 'é')).toBe(false);
  });
});
