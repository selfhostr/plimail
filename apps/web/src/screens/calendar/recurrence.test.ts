import { describe, expect, it } from 'vitest';
import {
  dayBefore,
  effectiveDays,
  expressible,
  fromContract,
  fromWire,
  monthlyModes,
  newRule,
  problemOf,
  type Rule,
  sameRule,
  describe as say,
  toContract,
  toWire,
} from './recurrence.ts';
import { parseIsoDay } from './zone.ts';

const day = (s: string) => parseIsoDay(s) as Date;
const THU = day('2026-12-03');
const rule = (over: Partial<Rule>, start = THU): Rule => ({ ...newRule('WEEKLY', start), ...over });

describe('the words of a rule', () => {
  it('says the example of the brief', () => {
    expect(say(rule({ interval: 2, byDay: ['MO', 'TH'], end: { kind: 'count', count: 10 } }), THU)).toBe(
      'Toutes les 2 semaines le lundi et le jeudi, 10 fois',
    );
  });

  it('says every frequency', () => {
    expect(say(newRule('DAILY', THU), THU)).toBe('Tous les jours');
    expect(say({ ...newRule('DAILY', THU), interval: 3 }, THU)).toBe('Tous les 3 jours');
    expect(say(newRule('WEEKLY', THU), THU)).toBe('Toutes les semaines le jeudi');
    expect(say(rule({ byDay: ['MO', 'WE', 'TH'] }), THU)).toBe(
      'Toutes les semaines le lundi, le mercredi et le jeudi',
    );
    expect(say(rule({ byDay: ['MO', 'TU', 'WE', 'TH', 'FR'] }), THU)).toBe(
      'Toutes les semaines du lundi au vendredi',
    );
    expect(say(newRule('MONTHLY', day('2026-12-15')), day('2026-12-15'))).toBe('Tous les mois le 15');
    expect(say(newRule('MONTHLY', day('2026-12-01')), day('2026-12-01'))).toBe('Tous les mois le 1er');
    expect(say({ ...newRule('MONTHLY', THU), monthly: 'nth' }, THU)).toBe('Tous les mois le premier jeudi');
    expect(say({ ...newRule('MONTHLY', THU), monthly: 'last' }, day('2026-12-31'))).toBe(
      'Tous les mois le dernier jeudi',
    );
    expect(say({ ...newRule('YEARLY', THU), interval: 2 }, THU)).toBe('Tous les 2 ans le 3 décembre');
  });

  it('says the end', () => {
    expect(say({ ...newRule('DAILY', THU), end: { kind: 'until', until: '2027-01-01' } }, THU)).toBe(
      "Tous les jours, jusqu'au 1er janvier 2027",
    );
    expect(say({ ...newRule('DAILY', THU), end: { kind: 'count', count: 1 } }, THU)).toBe(
      'Tous les jours, 1 fois',
    );
  });

  it('counts the start weekday among the days of a weekly rule', () => {
    expect(effectiveDays(rule({ byDay: ['MO'] }), THU)).toEqual(['MO', 'TH']);
    expect(say(rule({ byDay: ['MO'] }), THU)).toBe('Toutes les semaines le lundi et le jeudi');
  });
});

describe('the days a rule may not have', () => {
  it('offers the 31st of a month no way to be skipped: only the last weekday', () => {
    expect(monthlyModes(day('2026-12-31'))).toEqual(['last']);
    expect(monthlyModes(day('2026-04-30'))).toEqual(['last']);
    expect(monthlyModes(day('2028-02-29'))).toEqual(['last']);
    expect(monthlyModes(day('2026-12-29'))).toEqual(['last']);
  });

  it('refuses a monthly rule on a day that months lack', () => {
    const start = day('2026-04-30');
    expect(problemOf({ ...newRule('MONTHLY', start), monthly: 'day' }, start)).toBe('monthlyDay');
    expect(problemOf({ ...newRule('MONTHLY', start), monthly: 'last' }, start, true)).toBeNull();
    // A new monthly rule starts on a way that is valid.
    expect(problemOf(newRule('MONTHLY', start), start, true)).toBeNull();
    expect(newRule('MONTHLY', start).monthly).toBe('last');
  });

  it('keeps the first 28 days, and the weekday ways, as they are', () => {
    expect(monthlyModes(day('2026-12-28'))).toEqual(['day', 'nth', 'last']);
    expect(monthlyModes(day('2026-12-10'))).toEqual(['day', 'nth']);
    expect(problemOf(newRule('MONTHLY', day('2026-12-28')), day('2026-12-28'))).toBeNull();
  });

  it('refuses, on a server without full rules, what the contract would say otherwise', () => {
    expect(problemOf(rule({ byDay: ['MO', 'TH'] }), THU)).toBe('unsupported');
    expect(problemOf(rule({ byDay: ['MO', 'TH'] }), THU, true)).toBeNull();
    expect(problemOf({ ...newRule('MONTHLY', THU), monthly: 'nth' }, THU)).toBe('unsupported');
    // The 31st has no way left but "the last", which such a server cannot hold.
    const last = day('2026-12-31');
    expect(problemOf(newRule('MONTHLY', last), last)).toBe('unsupported');
  });

  it('refuses a yearly rule on 29 February', () => {
    const leap = day('2028-02-29');
    expect(problemOf(newRule('YEARLY', leap), leap)).toBe('leapDay');
    expect(problemOf(newRule('YEARLY', day('2028-02-28')), day('2028-02-28'))).toBeNull();
    expect(problemOf(newRule('YEARLY', day('2027-03-01')), day('2027-03-01'))).toBeNull();
  });

  it('checks the interval, the count and the end date', () => {
    expect(problemOf({ ...newRule('DAILY', THU), interval: 0 }, THU)).toBe('interval');
    expect(problemOf({ ...newRule('DAILY', THU), interval: 1001 }, THU)).toBe('interval');
    expect(problemOf({ ...newRule('DAILY', THU), interval: 2.5 }, THU)).toBe('interval');
    expect(problemOf({ ...newRule('DAILY', THU), end: { kind: 'count', count: 0 } }, THU)).toBe('count');
    expect(problemOf({ ...newRule('DAILY', THU), end: { kind: 'count', count: 10001 } }, THU)).toBe('count');
    expect(problemOf({ ...newRule('DAILY', THU), end: { kind: 'until', until: '' } }, THU)).toBe('until');
    expect(problemOf({ ...newRule('DAILY', THU), end: { kind: 'until', until: '2026-12-02' } }, THU)).toBe(
      'untilBeforeStart',
    );
    expect(
      problemOf({ ...newRule('DAILY', THU), end: { kind: 'until', until: '2026-12-03' } }, THU),
    ).toBeNull();
  });
});

describe('what the contract holds of a rule', () => {
  it('reads its rule from the start', () => {
    const r = fromContract({ freq: 'WEEKLY', interval: 2, until: null, count: 5 }, THU);
    expect(r).toMatchObject({ freq: 'WEEKLY', interval: 2, byDay: ['TH'], end: { kind: 'count', count: 5 } });
    expect(fromContract({ freq: 'MINUTELY', interval: 1, until: null, count: null }, THU)).toBeNull();
    expect(fromContract(null, THU)).toBeNull();
  });

  it('says what it can carry alone', () => {
    expect(expressible(newRule('WEEKLY', THU), THU)).toBe(true);
    expect(expressible(rule({ byDay: ['MO', 'TH'] }), THU)).toBe(false);
    expect(expressible({ ...newRule('MONTHLY', THU), monthly: 'day' }, THU)).toBe(true);
    expect(expressible({ ...newRule('MONTHLY', THU), monthly: 'nth' }, THU)).toBe(false);
    expect(expressible(newRule('YEARLY', THU), THU)).toBe(true);
  });

  it('sends count or until, never both', () => {
    expect(toContract({ ...newRule('DAILY', THU), end: { kind: 'count', count: 3 } })).toEqual({
      freq: 'DAILY',
      interval: 1,
      count: 3,
    });
    expect(toContract({ ...newRule('DAILY', THU), end: { kind: 'until', until: '2027-01-01' } })).toEqual({
      freq: 'DAILY',
      interval: 1,
      until: '2027-01-01',
    });
    expect(toContract(newRule('DAILY', THU))).toEqual({ freq: 'DAILY', interval: 1 });
  });
});

describe('the full rule on the wire', () => {
  it('writes BYDAY for a weekly rule and BYMONTHDAY or BYDAY for a monthly one', () => {
    expect(
      toWire(rule({ interval: 2, byDay: ['MO', 'TH'], end: { kind: 'count', count: 10 } }), THU),
    ).toEqual({
      freq: 'WEEKLY',
      interval: 2,
      byDay: [
        { n: null, day: 'MO' },
        { n: null, day: 'TH' },
      ],
      count: 10,
    });
    expect(toWire(newRule('MONTHLY', day('2026-12-15')), day('2026-12-15'))).toEqual({
      freq: 'MONTHLY',
      interval: 1,
      byMonthDay: [15],
    });
    expect(toWire({ ...newRule('MONTHLY', THU), monthly: 'nth' }, THU)).toEqual({
      freq: 'MONTHLY',
      interval: 1,
      byDay: [{ n: 1, day: 'TH' }],
    });
    expect(toWire({ ...newRule('MONTHLY', day('2026-12-31')), monthly: 'last' }, day('2026-12-31'))).toEqual({
      freq: 'MONTHLY',
      interval: 1,
      byDay: [{ n: -1, day: 'TH' }],
    });
  });

  it('round-trips the rules it can show', () => {
    const cases: [Rule, Date][] = [
      [rule({ interval: 2, byDay: ['MO', 'TH'] }), THU],
      [newRule('DAILY', THU), THU],
      [newRule('YEARLY', THU), THU],
      [{ ...newRule('MONTHLY', THU), monthly: 'nth' }, THU],
      [{ ...newRule('MONTHLY', day('2026-12-31')), monthly: 'last' }, day('2026-12-31')],
      [newRule('MONTHLY', day('2026-12-15')), day('2026-12-15')],
    ];
    for (const [r, start] of cases) {
      expect(sameRule(fromWire(toWire(r, start), start), r)).toBe(true);
    }
  });

  it('refuses a rule it cannot show without changing it', () => {
    const w = (x: object) => fromWire({ freq: 'MONTHLY', interval: 1, ...x } as never, THU);
    // The 31st, another day than the start's, several days, a 5th weekday, a weekday of another date.
    expect(w({ byMonthDay: [31] })).toBeNull();
    expect(w({ byMonthDay: [3, 17] })).toBeNull();
    expect(w({ byMonthDay: [4] })).toBeNull();
    expect(w({ byDay: [{ n: 5, day: 'TH' }] })).toBeNull();
    expect(w({ byDay: [{ n: 2, day: 'TH' }] })).toBeNull();
    expect(w({ byDay: [{ n: 1, day: 'FR' }] })).toBeNull();
    expect(w({ byDay: [{ n: -1, day: 'TH' }] })).toBeNull();
    expect(fromWire({ freq: 'WEEKLY', interval: 1, byDay: [{ n: null, day: 'MO' }] }, THU)).toBeNull();
    expect(fromWire({ freq: 'WEEKLY', interval: 1, byDay: [{ n: 1, day: 'TH' }] }, THU)).toBeNull();
    expect(fromWire({ freq: 'YEARLY', interval: 1, byMonthDay: [3] }, THU)).toBeNull();
    expect(fromWire({ freq: 'SECONDLY' as never, interval: 1 }, THU)).toBeNull();
    expect(fromWire(null, THU)).toBeNull();
  });

  it('reads the end', () => {
    expect(fromWire({ freq: 'DAILY', interval: 3, count: 4 }, THU)?.end).toEqual({ kind: 'count', count: 4 });
    expect(fromWire({ freq: 'DAILY', interval: 3, until: '2027-02-01' }, THU)?.end).toEqual({
      kind: 'until',
      until: '2027-02-01',
    });
    expect(fromWire({ freq: 'DAILY', interval: 3 }, THU)?.end).toEqual({ kind: 'never' });
  });
});

describe('cutting a series', () => {
  it('ends the old series the day before', () => {
    expect(dayBefore('2026-12-03')).toBe('2026-12-02');
    expect(dayBefore('2027-01-01')).toBe('2026-12-31');
    expect(dayBefore('nope')).toBeNull();
  });
});
