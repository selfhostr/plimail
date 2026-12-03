import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { planMessage, type RuleMessage } from './evaluate.ts';
import {
  createRegexBudget,
  createRegexSet,
  FALLBACK_DEADLINE_MS,
  foldSpan,
  isUnsafePattern,
  LINEAR_BUDGET,
  MAX_RUN_PATTERNS,
  MESSAGE_LINEAR_WORK,
  patternEngine,
  prepareRulePatterns,
  REGEX_INPUT_MAX,
  regexMatches,
  regexSetReady,
  setFallbackWorkerSourceForTests,
  setWorkerStartMsForTests,
  stopFallbackWorker,
  toRe2Syntax,
  unsafeReason,
  WORKER_START_MS,
} from './regex.ts';

// A generous wall-clock ceiling: the real bounds are the work and time budgets checked below; this only catches
// a pattern that slipped through to backtracking (these took 1 to 32 s before), without flaking on a slow CI.
const SLOW_MS = 2_000;
// Correctness checks of the fallback get room, so a loaded CI cannot turn them into deadline misses.
const roomy = () => createRegexBudget({ fallbackMs: 60_000, deadlineMs: 60_000 });

const timed = <T>(f: () => T): { value: T; ms: number } => {
  const started = performance.now();
  const value = f();
  return { value, ms: performance.now() - started };
};

// How long a match waits for a starting worker to listen, in these tests. In production that wait is capped at
// WORKER_START_MS; a loaded CI runner has taken longer than that to start a thread, which turned the warm-up
// below (and every test that needs a working fallback) into a miss. The cap itself is tested on its own (a worker
// that never listens), with its real value; elsewhere the start is not what is under test, so it gets room.
const START_ROOM_MS = 60_000;
setWorkerStartMsForTests(START_ROOM_MS);
afterAll(() => setWorkerStartMsForTests(null));

afterEach(() => {
  setFallbackWorkerSourceForTests(null);
  setWorkerStartMsForTests(START_ROOM_MS);
});
// The worker is warm in production (started when a pattern is compiled, before the rows are read); here a cold
// start would be counted by tests that time a match, so each test starts with a warm worker. No wall-clock cap
// applies to this setup but the hook timeout.
beforeEach(() => {
  expect(regexMatches('(w)\\1', 'ww', roomy())).toBe(true);
}, START_ROOM_MS + 10_000);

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

  it('a fallback match that misses the deadline does not match, and is reported', () => {
    const pattern = '(.*)\\1x';
    expect(isUnsafePattern(pattern)).toBe(false);
    expect(patternEngine(pattern)).toEqual({ engine: 'fallback' });
    const budget = createRegexBudget();
    const { value, ms } = timed(() => regexMatches(pattern, field, budget));
    expect(value).toBe(false);
    expect(ms).toBeLessThan(SLOW_MS);
    expect(budget.skips).toEqual([{ pattern, reason: 'timed_out' }]);
  });

  it('a mail that makes a pattern miss its deadline does not disable it for other mail', () => {
    const pattern = '(.*)\\1x';
    expect(regexMatches(pattern, 'a'.repeat(33_000))).toBe(false);
    expect(isUnsafePattern(pattern)).toBe(false);
    expect(regexMatches(pattern, 'abcabcx', roomy())).toBe(true);
  });

  it('refuses a fallback pattern shaped for exponential backtracking', () => {
    expect(unsafeReason('(a+)+\\1')).toBe('backtracking');
    expect(unsafeReason('(a|b)*(?=c)')).toBe('backtracking');
  });
});

describe('the budget of one message', () => {
  const msg = (o: Partial<RuleMessage>): RuleMessage => ({
    fromEmail: 'sender@example.com',
    fromName: 'Sender',
    to: [],
    subject: '',
    hasAttachments: false,
    isRead: false,
    bodyText: '',
    headers: {},
    ...o,
  });
  const toRule = (pattern: string) => ({
    id: 'r1',
    conditionLogic: 'AND',
    conditions: [{ field: 'to', operator: 'regex', value: pattern }],
    actions: [{ type: 'star', value: '' }],
    stopProcessing: false,
  });
  // 500 recipients whose names a sender chose to be expensive: each one is read twice (address and name).
  const recipients = Array.from({ length: 500 }, (_, i) => ({
    email: `r${i}@example.com`,
    name: 'foo'.repeat(4_000),
  }));

  it('crafted recipients stay cheap on the linear engine', () => {
    const pattern = 'foo[\\s\\S]*bar';
    expect(patternEngine(pattern)?.engine).toBe('linear');
    const { value: plan, ms } = timed(() =>
      planMessage(msg({ to: recipients }), [toRule(pattern)], new Set()),
    );
    expect(plan.matched).toEqual([]);
    expect(ms).toBeLessThan(SLOW_MS);
  });

  it('caps the linear time of every regex of a message together', () => {
    // A lookbehind keeps re2js off its DFA, so every match runs at NFA speed (tens of milliseconds here).
    const names = Array.from({ length: 500 }, (_, i) => ({
      email: `r${i}@example.com`,
      name: 'a'.repeat(5_000),
    }));
    const pattern = '(?<=a.{0,100})b';
    expect(patternEngine(pattern)?.engine).toBe('linear');
    const { value: plan, ms } = timed(() => planMessage(msg({ to: names }), [toRule(pattern)], new Set()));
    expect(plan.matched).toEqual([]);
    expect(plan.regexSkips).toEqual([{ ruleId: 'r1', pattern, reason: 'budget' }]);
    // The whole MESSAGE_LINEAR_WORK at NFA speed: about 0.6 s on the dev VM, 2.3 s on a GitHub runner. The
    // bound that matters is the skip above (a count); this ceiling only catches an unbounded loop.
    expect(ms).toBeLessThan(5 * SLOW_MS);
  });

  it('caps the fallback time of every regex of a message together', () => {
    const pattern = '(foo)[\\s\\S]*\\1bar';
    expect(patternEngine(pattern)).toEqual({ engine: 'fallback' });
    const { value: plan, ms } = timed(() =>
      planMessage(msg({ to: recipients }), [toRule(pattern)], new Set()),
    );
    expect(plan.matched).toEqual([]);
    expect(plan.regexSkips?.some((s) => s.reason === 'budget' || s.reason === 'timed_out')).toBe(true);
    // FALLBACK_DEADLINE_MS for the whole message, plus the bookkeeping of 1000 calls.
    expect(ms).toBeLessThan(SLOW_MS);
  });

  it('draws linear work from the budget it is given', () => {
    const budget = createRegexBudget({ linearWork: 0 });
    expect(regexMatches('needle', 'x'.repeat(1_000), budget)).toBe(false);
    expect(budget.skips).toEqual([{ pattern: 'needle', reason: 'budget' }]);
  });

  it('an unavailable worker means no match, never an unsafe pattern', () => {
    // The real cap: a worker that never listens is given up on after WORKER_START_MS.
    setWorkerStartMsForTests(null);
    setFallbackWorkerSourceForTests('setInterval(() => {}, 1000);');
    const pattern = '(\\w)\\1';
    const budget = createRegexBudget();
    const { value, ms } = timed(() => regexMatches(pattern, 'hello', budget));
    expect(value).toBe(false);
    expect(budget.skips).toEqual([{ pattern, reason: 'unavailable' }]);
    expect(ms).toBeLessThan(WORKER_START_MS + SLOW_MS);
    expect(isUnsafePattern(pattern)).toBe(false);
    setWorkerStartMsForTests(START_ROOM_MS);
    setFallbackWorkerSourceForTests(null);
    expect(regexMatches(pattern, 'hello', roomy())).toBe(true);
  });

  // A worker that takes 300 ms to listen, as one did on a loaded host (112 to 221 ms measured).
  const slowStart = (real: string) => `const t0 = Date.now(); while (Date.now() - t0 < 300) {}\n${real}`;

  it('the deadline counts the match only, never the start of its worker', () => {
    setFallbackWorkerSourceForTests(slowStart);
    const budget = createRegexBudget();
    expect(regexMatches('^(\\w+) \\1$', 'bye bye', budget)).toBe(true);
    expect(budget.skips).toEqual([]);
  });

  it('after a match cut at its deadline, the next messages still run their fallback patterns', () => {
    setFallbackWorkerSourceForTests(slowStart);
    const cut = createRegexBudget();
    expect(regexMatches('(.*)\\1x', 'a'.repeat(REGEX_INPUT_MAX), cut)).toBe(false);
    expect(cut.skips).toEqual([{ pattern: '(.*)\\1x', reason: 'timed_out' }]);
    // Each message gets a fresh budget; the worker replacing the one stopped is still starting for the first.
    for (let i = 0; i < 3; i++) {
      const budget = createRegexBudget();
      expect(regexMatches('@(?!example\\.com)', 'x@other.org', budget)).toBe(true);
      expect(budget.skips).toEqual([]);
    }
  });

  it('a run can wait for the worker without blocking the event loop', async () => {
    setFallbackWorkerSourceForTests(slowStart);
    const set = createRegexSet();
    expect(prepareRulePatterns(set, ['(\\w)\\1'])).toBeNull();
    let ticks = 0;
    const timer = setInterval(() => ticks++, 10);
    try {
      await regexSetReady(set);
    } finally {
      clearInterval(timer);
    }
    expect(ticks).toBeGreaterThan(0);
    // Listening now: the match itself is immediate.
    const { value, ms } = timed(() =>
      regexMatches('(\\w)\\1', 'hello', createRegexBudget({ prepared: set })),
    );
    expect(value).toBe(true);
    expect(ms).toBeLessThan(FALLBACK_DEADLINE_MS);
  });

  it('the fallback still runs after its worker was stopped', () => {
    stopFallbackWorker();
    expect(regexMatches('(\\w)\\1', 'hello', roomy())).toBe(true);
    expect(regexMatches('(\\w)\\1', 'helo', roomy())).toBe(false);
  });
});

describe('long mail and many patterns', () => {
  const msg = (o: Partial<RuleMessage>): RuleMessage => ({
    fromEmail: 'sender@example.com',
    fromName: 'Sender',
    to: [{ email: 'me@example.com', name: 'Me' }],
    subject: 'hello',
    hasAttachments: false,
    isRead: false,
    bodyText: '',
    headers: {},
    ...o,
  });
  const rule = (id: string, conditions: object[]) => ({
    id,
    conditionLogic: 'OR',
    conditions,
    actions: [{ type: 'star', value: '' }],
    stopProcessing: false,
  });

  const bodyPatterns = Array.from({ length: 10 }, (_, i) => `invoice\\s*#?${i}`);
  const bodyRules = () =>
    bodyPatterns.map((p, i) => rule(`g${i}`, [{ field: 'body', operator: 'regex', value: p }]));
  const longBody = `${'x'.repeat(95_000)} ${Array.from({ length: 10 }, (_, i) => `invoice #${i}`).join(' ')}`;

  it('ten small body rules all read a 100,000-character body, prepared or not', () => {
    const rules = bodyRules();
    const set = createRegexSet();
    for (const p of bodyPatterns) expect(prepareRulePatterns(set, [p])).toBeNull();
    for (const plan of [
      planMessage(msg({ bodyText: longBody }), rules, new Set()),
      planMessage(msg({ bodyText: longBody }), rules, new Set(), set),
    ]) {
      expect(plan.regexSkips).toBeUndefined();
      expect(plan.matched).toHaveLength(10);
    }
  });

  it('gives the same plans on a host however slow: the linear budget counts work, not time', () => {
    const recipients = Array.from({ length: 500 }, (_, i) => ({
      email: `r${i}@example.com`,
      name: 'a'.repeat(5_000),
    }));
    const rules = [
      ...bodyRules(),
      rule('late', [{ field: 'body', operator: 'regex', value: 'invoice #9$' }]),
      rule('to', [{ field: 'to', operator: 'regex', value: '(?<=a.{0,100})b' }]),
    ];
    const message = msg({ bodyText: longBody, to: recipients });
    const fast = planMessage(message, rules, new Set());
    // Every clock read now says a second has passed.
    let now = performance.now();
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => {
      now += 1_000;
      return now;
    });
    try {
      const slow = planMessage(message, rules, new Set());
      expect(slow).toEqual(fast);
    } finally {
      clock.mockRestore();
    }
    // The crafted recipients ran out of the budget, deterministically, and the long body still matched.
    expect(fast.regexSkips).toEqual([{ ruleId: 'to', pattern: '(?<=a.{0,100})b', reason: 'budget' }]);
    expect(fast.matched).toEqual([...bodyRules().map((r) => r.id), 'late']);
  });

  it('reads less of a field when the budget is low, never less than REGEX_INPUT_MAX', () => {
    const engine = patternEngine('needle');
    if (engine?.engine !== 'linear') throw new Error('needle should be linear');
    const field = `${'x'.repeat(REGEX_INPUT_MAX - 10)}needle${'x'.repeat(50_000)}`;
    const workFor = (chars: number) => chars * engine.size;
    // Enough for REGEX_INPUT_MAX characters, not for the whole field: reads the start and finds it.
    const low = createRegexBudget({ linearWork: workFor(REGEX_INPUT_MAX + 100) });
    expect(regexMatches('needle', field, low)).toBe(true);
    expect(low.skips).toEqual([]);
    // Not even REGEX_INPUT_MAX characters: skipped.
    const none = createRegexBudget({ linearWork: workFor(REGEX_INPUT_MAX - 100) });
    expect(regexMatches('needle', field, none)).toBe(false);
    expect(none.skips).toEqual([{ pattern: 'needle', reason: 'budget' }]);
  });

  it('a hundred prepared body rules all run on a 20,000-character body', () => {
    const patterns = Array.from({ length: MAX_RUN_PATTERNS }, (_, i) => `ref-${i};`);
    const set = createRegexSet();
    for (const p of patterns) expect(prepareRulePatterns(set, [p])).toBeNull();
    const head = patterns.join(' ');
    const bodyText = `${head} ${'x'.repeat(20_000 - head.length - 1)}`;
    const rules = patterns.map((p, i) => rule(`b${i}`, [{ field: 'body', operator: 'regex', value: p }]));
    // Each would read the whole body, but not every one can: the first ones leave the others their
    // REGEX_INPUT_MAX characters (before, the last ten found the budget gone).
    const plan = planMessage(msg({ bodyText }), rules, new Set(), set);
    expect(plan.regexSkips).toBeUndefined();
    expect(plan.matched).toHaveLength(MAX_RUN_PATTERNS);
  });

  it('1200 distinct patterns cost a bounded time per message, compilation included', () => {
    // Each pattern compiles in milliseconds (RE2 case-folds every character of a large range).
    const rules = Array.from({ length: 60 }, (_, i) =>
      rule(
        `r${i}`,
        Array.from({ length: 20 }, (_, j) => ({
          field: 'subject',
          operator: 'regex',
          value: `(?:[\\u0100-\\uffff]|\\S){150}x${i}_${j}_${Math.random().toString(36).slice(2, 8)}`,
        })),
      ),
    );
    for (let k = 0; k < 3; k++) {
      const { value: plan, ms } = timed(() => planMessage(msg({}), rules, new Set()));
      if (k === 0) expect(plan.regexSkips?.some((s) => s.reason === 'budget')).toBe(true);
      // About MESSAGE_LINEAR_WORK / 150,000 compilations of 3 to 5 ms each, then nothing: a sanity ceiling only.
      expect(ms).toBeLessThan(5 * SLOW_MS);
    }
  });

  it('refuses class ranges too wide to case-fold quickly', () => {
    expect(foldSpan('[\\u0100-\\uffff]')).toBe(0xffff - 0x100 + 1);
    expect(foldSpan('[a-z\\d-]x[^A-Z]')).toBe(52);
    expect(foldSpan('\\[a-z]')).toBe(0);
    expect(unsafeReason('[\\u0100-\\uffff]{3}')).toBeNull();
    expect(unsafeReason('[\\u0100-\\uffff][\\u0100-\\uffff][\\u0100-\\uffff][\\u0100-\\uffff]')).toBe(
      'too_large',
    );
    expect(MESSAGE_LINEAR_WORK).toBeGreaterThan(10 * LINEAR_BUDGET * 0.7);
  });

  it('a run prepares at most MAX_RUN_PATTERNS distinct patterns, all of a rule or none', () => {
    const set = createRegexSet();
    for (let i = 0; i < MAX_RUN_PATTERNS - 1; i++) expect(prepareRulePatterns(set, [`^p${i}$`])).toBeNull();
    expect(prepareRulePatterns(set, ['^p0$', '^q1$', '^q2$'])).toEqual({
      pattern: '^q1$',
      reason: 'too_many',
    });
    expect(prepareRulePatterns(set, ['^p0$', '^q1$'])).toBeNull();
    expect(set.compiled.size).toBe(MAX_RUN_PATTERNS);
  });

  it('a run past its compile time waits for the cache, which a later run fills', () => {
    const fresh = `^fresh-${Math.random()}$`;
    expect(prepareRulePatterns(createRegexSet(0), [fresh])).toEqual({ pattern: fresh, reason: 'budget' });
    expect(prepareRulePatterns(createRegexSet(), [fresh])).toBeNull();
    expect(prepareRulePatterns(createRegexSet(0), [fresh])).toBeNull();
    const invalid = `(unclosed-${Math.random()}`;
    expect(prepareRulePatterns(createRegexSet(0), [invalid])).toEqual({ pattern: invalid, reason: 'budget' });
  });

  it('a prepared run compiles nothing per message', () => {
    const set = createRegexSet(Number.POSITIVE_INFINITY);
    const patterns = Array.from({ length: MAX_RUN_PATTERNS }, (_, i) => `(?:[\\u0100-\\uffff]|z){20}${i}`);
    for (const p of patterns) expect(prepareRulePatterns(set, [p])).toBeNull();
    const rules = patterns.map((p, i) => rule(`p${i}`, [{ field: 'subject', operator: 'regex', value: p }]));
    const { value: plan, ms } = timed(() => planMessage(msg({}), rules, new Set(), set));
    expect(plan.regexSkips).toBeUndefined();
    expect(ms).toBeLessThan(SLOW_MS);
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
    ['foo[\\s\\S]*bar', 'foo\nbar', 'bar foo'],
  ])('%s', (pattern, yes, no) => {
    expect(isUnsafePattern(pattern)).toBe(false);
    expect(patternEngine(pattern)?.engine).toBe('linear');
    expect(regexMatches(pattern, yes)).toBe(true);
    expect(regexMatches(pattern, no)).toBe(false);
  });

  it('lookaheads and backreferences, which RE2 cannot express, still work through the fallback', () => {
    expect(patternEngine('@(?!example\\.com)')).toEqual({ engine: 'fallback' });
    expect(regexMatches('@(?!example\\.com)', 'x@other.org', roomy())).toBe(true);
    expect(regexMatches('@(?!example\\.com)', 'x@Example.com', roomy())).toBe(false);
    expect(regexMatches('^(\\w+) \\1$', 'bye BYE', roomy())).toBe(true);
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
    '　﻿',
  ];
  it.each([
    '.',
    'a.b',
    '^a.b$',
    '\\s',
    '\\S+',
    '[\\s]',
    '[^\\s]',
    '[\\S]',
    '[^\\S]',
    '[\\s\\S]',
    '[a\\S]',
    '[^a\\S]',
    '[^\\S\\d]',
    '[^ \\S]',
    '[^\\S\\u3000-\\uffff]',
    '[^\\s\\S]',
    '^[\\S\\d]+$',
    '[\\D]',
    '[\\W]',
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
    expect(patternEngine(pattern)?.engine).toBe('linear');
    const js = new RegExp(pattern, 'i');
    for (const input of inputs) {
      expect([pattern, input, regexMatches(pattern, input)]).toEqual([pattern, input, js.test(input)]);
    }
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
      '[\\b]',
      '\\k<n>',
      '^[😀]$',
      '^\\uD83D',
      '[a-\\Sb]',
    ]) {
      expect(toRe2Syntax(pattern)).toBeNull();
    }
    expect(regexMatches('^[😀]$', '😀', roomy())).toBe(false);
    expect(regexMatches('^\\uD83D', '😀', roomy())).toBe(true);
    // In JavaScript without the u flag, "\p{L}" is the text "p{L}".
    expect(regexMatches('\\p{L}', 'p{L}', roomy())).toBe(true);
    expect(regexMatches('\\p{L}', 'é', roomy())).toBe(false);
  });
});
