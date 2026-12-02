import { describe, expect, it } from 'vitest';
import {
  conditionMatches,
  type InboxRule,
  isUnsafePattern,
  planMessage,
  REGEX_INPUT_MAX,
  type RuleAction,
  type RuleMessage,
  ruleFromRow,
} from './evaluate.ts';

const msg = (o: Partial<RuleMessage> = {}): RuleMessage => ({
  fromEmail: 'sender@example.com',
  fromName: 'Sender',
  to: [],
  subject: 'Test',
  hasAttachments: false,
  isRead: false,
  bodyText: '',
  headers: {},
  ...o,
});

const act = (type: string, value = ''): RuleAction => ({ type, value });

let n = 0;
const rule = (actions: RuleAction[], o: Partial<InboxRule> = {}): InboxRule => ({
  id: `rule-${++n}`,
  conditionLogic: 'AND',
  conditions: [{ field: 'from', operator: 'contains', value: 'sender@' }],
  actions,
  stopProcessing: false,
  ...o,
});

const none = new Set<string>();
const plan = (rules: InboxRule[], m: RuleMessage = msg()) => planMessage(m, rules, none);
const cond = (field: string, operator: string, value: unknown, extra: object = {}) => ({
  field,
  operator,
  value,
  ...extra,
});

describe('operators', () => {
  const subject = (operator: string, value: string, s = 'Weekly Report') =>
    conditionMatches(cond('subject', operator, value), msg({ subject: s }));

  it('folds case and trims both sides', () => {
    expect(subject('contains', '  REPORT ')).toBe(true);
    expect(subject('equals', 'weekly report')).toBe(true);
    expect(subject('starts_with', 'WEEK')).toBe(true);
    expect(subject('ends_with', 'port')).toBe(true);
    expect(subject('not_contains', 'invoice')).toBe(true);
    expect(subject('not_contains', 'weekly')).toBe(false);
  });

  it('never matches a blank rule value, whatever the operator', () => {
    for (const op of ['contains', 'not_contains', 'equals', 'starts_with', 'ends_with', 'regex']) {
      expect(subject(op, '')).toBe(false);
      expect(subject(op, '   ')).toBe(false);
    }
  });

  it('an unknown operator never matches', () => {
    expect(subject('sounds_like', 'weekly')).toBe(false);
  });

  it('regex is case-insensitive on the raw value', () => {
    expect(subject('regex', '^weekly\\s+report$')).toBe(true);
    expect(subject('regex', '^ weekly', ' Weekly')).toBe(true);
  });

  it('the slowest pattern the guard accepts, on the longest body a rule reads, stays fast', () => {
    const body = 'a'.repeat(1_000_000);
    for (const pattern of ['.*x', 'a+x', '.{0,30}.{0,30}x']) {
      expect(isUnsafePattern(pattern)).toBe(false);
      // the deterministic bound: the guard lets one unbounded quantifier through, and the regex reads
      // REGEX_INPUT_MAX characters of the field, never more (an "x" just past them is not seen)
      const at = (i: number) => `${'a'.repeat(i)}x${'a'.repeat(10)}`;
      expect(
        conditionMatches(cond('body', 'regex', pattern), msg({ bodyText: at(REGEX_INPUT_MAX - 1) })),
      ).toBe(true);
      expect(conditionMatches(cond('body', 'regex', pattern), msg({ bodyText: at(REGEX_INPUT_MAX) }))).toBe(
        false,
      );
      // the fastest of three runs: a loaded CI runner slows one run, polynomial backtracking slows all three
      let fastest = Number.POSITIVE_INFINITY;
      for (let run = 0; run < 3; run++) {
        const started = performance.now();
        expect(conditionMatches(cond('body', 'regex', pattern), msg({ bodyText: body }))).toBe(false);
        fastest = Math.min(fastest, performance.now() - started);
      }
      expect(fastest).toBeLessThan(250);
    }
  });

  it('an invalid or unsafe regex never matches', () => {
    expect(subject('regex', '(unclosed')).toBe(false);
    expect(subject('regex', '(a+)+$', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!')).toBe(false);
  });
});

describe('isUnsafePattern', () => {
  it.each([
    '(a+)+',
    '(a|a)+',
    '(a{1,9}){1,9}',
    '(a*)?',
    '((a+)b)*',
    'x'.repeat(201),
    '[',
    // polynomial: every pair of unbounded quantifiers multiplies the work by the input length
    '.*.*.*.*x',
    '.*.*x',
    'a*a*x',
    '\\d+.*shipped',
    '.{0,99}.{0,99}x',
  ])('refuses %s', (p) => {
    expect(isUnsafePattern(p)).toBe(true);
  });

  it.each([
    '^invoice-\\d+$',
    '(?:foo|bar)',
    'a+b',
    '[(+)]+',
    '(abc)+',
    'news(letter)?',
    'invoice.*?paid',
    'a{2,5}b{1,3}',
  ])('accepts %s', (p) => {
    expect(isUnsafePattern(p)).toBe(false);
  });
});

describe('fields', () => {
  it('from matches the address or the display name', () => {
    expect(conditionMatches(cond('from', 'contains', 'sender@'), msg())).toBe(true);
    expect(conditionMatches(cond('from', 'equals', 'sender'), msg())).toBe(true);
  });

  it('from not_contains needs both the address and the name to miss', () => {
    const m = msg({ fromEmail: 'alice@example.com', fromName: 'Alice' });
    expect(conditionMatches(cond('from', 'not_contains', 'example.com'), m)).toBe(false);
    expect(conditionMatches(cond('from', 'not_contains', 'bob'), m)).toBe(true);
  });

  it('to matches any recipient, and not_contains needs every one to miss', () => {
    const m = msg({
      to: [
        { email: 'team@corp.com', name: 'Team' },
        { email: 'me@home.org', name: 'Me' },
      ],
    });
    expect(conditionMatches(cond('to', 'contains', 'corp.com'), m)).toBe(true);
    expect(conditionMatches(cond('to', 'not_contains', 'corp.com'), m)).toBe(false);
    expect(conditionMatches(cond('to', 'not_contains', 'other.net'), m)).toBe(true);
    expect(conditionMatches(cond('to', 'equals', 'me'), m)).toBe(true);
  });

  it('to never matches a message without recipients, not even not_contains', () => {
    expect(conditionMatches(cond('to', 'not_contains', 'x'), msg({ to: [] }))).toBe(false);
  });

  it('has_attachment ignores the value', () => {
    expect(conditionMatches(cond('has_attachment', 'equals', 'false'), msg({ hasAttachments: true }))).toBe(
      true,
    );
    expect(conditionMatches(cond('has_attachment', 'equals', 'true'), msg())).toBe(false);
  });

  it('read_status: read, anything else is unread', () => {
    expect(conditionMatches(cond('read_status', 'equals', 'read'), msg({ isRead: true }))).toBe(true);
    expect(conditionMatches(cond('read_status', 'equals', 'read'), msg({ isRead: false }))).toBe(false);
    expect(conditionMatches(cond('read_status', 'equals', 'unread'), msg({ isRead: false }))).toBe(true);
    expect(conditionMatches(cond('read_status', 'equals', 'whatever'), msg({ isRead: true }))).toBe(false);
  });

  it('body reads the stored text, empty before it is fetched', () => {
    expect(
      conditionMatches(cond('body', 'contains', 'unsubscribe'), msg({ bodyText: 'Click to Unsubscribe' })),
    ).toBe(true);
    expect(conditionMatches(cond('body', 'contains', 'unsubscribe'), msg())).toBe(false);
  });

  it('header looks the name up case-insensitively, and needs a name', () => {
    const m = msg({ headers: { 'list-unsubscribe': '<mailto:leave@list.org>' } });
    expect(
      conditionMatches(cond('header', 'contains', 'list.org', { headerName: ' List-Unsubscribe ' }), m),
    ).toBe(true);
    expect(conditionMatches(cond('header', 'contains', 'list.org', { headerName: '' }), m)).toBe(false);
    expect(conditionMatches(cond('header', 'contains', 'x', { headerName: 'x-missing' }), m)).toBe(false);
  });

  it('malformed conditions never match', () => {
    expect(conditionMatches(null, msg())).toBe(false);
    expect(conditionMatches('from', msg())).toBe(false);
    expect(conditionMatches({ field: 42 }, msg())).toBe(false);
    expect(conditionMatches({ field: 'cc', operator: 'contains', value: 'x' }, msg())).toBe(false);
  });
});

describe('rules', () => {
  it('a rule without conditions never matches', () => {
    expect(plan([rule([act('star')], { conditions: [] })]).matched).toEqual([]);
  });

  it('AND needs every condition, OR one', () => {
    const conditions = [cond('from', 'contains', 'sender@'), cond('subject', 'contains', 'nope')];
    expect(plan([rule([act('star')], { conditions })]).star).toBe(false);
    expect(plan([rule([act('star')], { conditions, conditionLogic: 'OR' })]).star).toBe(true);
  });

  it('does not fire a move rule whose condition value is blank', () => {
    const p = plan([rule([act('move', 'Archive')], { conditions: [cond('from', 'contains', '')] })]);
    expect(p.destinations).toEqual([]);
  });

  it('skips a malformed rule and still applies a later valid one', () => {
    const p = plan([
      rule([act('delete')], { conditions: [null, 'x'] as unknown[] }),
      rule([act('move', 'Receipts')]),
    ]);
    expect(p.destinations).toEqual([{ kind: 'move', folder: 'Receipts' }]);
  });

  it('stop_processing ends the list', () => {
    const p = plan([rule([act('mark_read')], { stopProcessing: true }), rule([act('star')])]);
    expect(p.markRead).toBe(true);
    expect(p.star).toBe(false);
  });

  it('a rule that does not match does not stop the list', () => {
    const p = plan([
      rule([act('delete')], { stopProcessing: true, conditions: [cond('subject', 'equals', 'x')] }),
      rule([act('star')]),
    ]);
    expect(p.star).toBe(true);
  });

  it('a rule acts on its first destination only, even a blank move', () => {
    expect(plan([rule([act('move', 'A'), act('archive')])]).destinations).toEqual([
      { kind: 'move', folder: 'A' },
    ]);
    expect(plan([rule([act('move', 'A'), act('delete')])]).destinations).toEqual([
      { kind: 'move', folder: 'A' },
    ]);
    expect(plan([rule([act('move', '  '), act('delete')])]).destinations).toEqual([]);
  });

  it('keeps one destination per matching rule, in priority order', () => {
    const p = plan([rule([act('move', 'A')]), rule([act('delete')]), rule([act('archive')])]);
    expect(p.destinations).toEqual([{ kind: 'move', folder: 'A' }, { kind: 'trash' }, { kind: 'archive' }]);
  });

  it('non-destination actions run alongside a destination', () => {
    const p = plan([rule([act('move', 'A'), act('mark_read'), act('star')])]);
    expect(p).toMatchObject({ markRead: true, star: true, destinations: [{ kind: 'move', folder: 'A' }] });
  });

  it('an earlier mark_read makes a later unread rule miss and a read rule match', () => {
    const unread = rule([act('forward', 'x@y.org')], {
      conditions: [cond('read_status', 'equals', 'unread')],
    });
    const read = rule([act('forward', 'x@y.org')], { conditions: [cond('read_status', 'equals', 'read')] });
    expect(plan([rule([act('mark_read')]), unread]).forwards).toEqual([]);
    expect(plan([rule([act('mark_read')]), read]).forwards).toEqual([
      { ruleId: read.id, recipient: 'x@y.org' },
    ]);
  });

  it('collects every forward of every matching rule', () => {
    const a = rule([act('forward', 'a@x.org'), act('forward', ' b@x.org ')]);
    const b = rule([act('move', 'A')]);
    const c = rule([act('forward', 'c@x.org')]);
    expect(plan([a, b, c]).forwards.map((f) => f.recipient)).toEqual(['a@x.org', 'b@x.org', 'c@x.org']);
  });

  it('set_category stores a known category, Primary included, and ignores others', () => {
    expect(plan([rule([act('set_category', 'primary')])]).category).toBe('primary');
    expect(plan([rule([act('set_category', 'bogus')])]).category).toBeNull();
    expect(
      plan([rule([act('set_category', 'social')]), rule([act('set_category', 'newsletter')])]).category,
    ).toBe('newsletter');
  });

  it('notify does nothing to the message', () => {
    expect(plan([rule([act('notify')])])).toMatchObject({ notify: true, destinations: [], markRead: false });
  });

  it('nothing matches: an empty plan', () => {
    expect(plan([rule([act('delete')], { conditions: [cond('subject', 'equals', 'other')] })])).toEqual({
      blocked: false,
      matched: [],
      forwards: [],
      markRead: false,
      star: false,
      category: null,
      notify: false,
      destinations: [],
    });
  });
});

describe('block list', () => {
  it('matches the whole From address, case-insensitively', () => {
    const blocked = new Set(['spam@bad.example']);
    expect(planMessage(msg({ fromEmail: 'Spam@Bad.Example' }), [], blocked).blocked).toBe(true);
    expect(planMessage(msg({ fromEmail: 'notspam@bad.example' }), [], blocked).blocked).toBe(false);
    expect(planMessage(msg({ fromEmail: '', fromName: 'spam@bad.example' }), [], blocked).blocked).toBe(
      false,
    );
  });

  it('still plans the rules, for when the move to Trash cannot happen', () => {
    const p = planMessage(msg(), [rule([act('star')])], new Set(['sender@example.com']));
    expect(p).toMatchObject({ blocked: true, star: true });
  });
});

describe('ruleFromRow', () => {
  it('drops malformed actions and tolerates non-array json', () => {
    const r = ruleFromRow({
      id: 'r',
      condition_logic: 'OR',
      conditions: { not: 'an array' },
      actions: [{ type: 'move', value: 'A' }, null, { value: 'x' }, { type: 'star' }],
      stop_processing: true,
    });
    expect(r).toEqual({
      id: 'r',
      conditionLogic: 'OR',
      conditions: [],
      actions: [
        { type: 'move', value: 'A' },
        { type: 'star', value: '' },
      ],
      stopProcessing: true,
    });
  });
});
