import { describe, expect, it } from 'vitest';
import { formatRule, parseRule, repeatKind, ruleLabel } from './recurrence.ts';

describe('parseRule', () => {
  it('reads a frequency, an interval and the days', () => {
    expect(parseRule('FREQ=WEEKLY;INTERVAL=2;BYDAY=TH,MO')).toEqual({
      freq: 'WEEKLY',
      interval: 2,
      byday: ['MO', 'TH'],
    });
    expect(parseRule('RRULE:FREQ=DAILY')).toEqual({ freq: 'DAILY', interval: 1, byday: [] });
    expect(parseRule(null)).toBeNull();
    expect(parseRule('  ')).toBeNull();
  });

  it('refuses what it cannot write back, so it is never rewritten', () => {
    for (const rule of [
      'FREQ=DAILY;COUNT=3',
      'FREQ=MONTHLY;BYMONTHDAY=15',
      'FREQ=MONTHLY;BYDAY=1MO',
      'FREQ=MONTHLY;BYDAY=MO',
      'FREQ=HOURLY',
      'FREQ=DAILY;INTERVAL=0',
      'nonsense',
    ]) {
      expect(parseRule(rule), rule).toBe('unsupported');
    }
  });
});

describe('formatRule', () => {
  it('round-trips and puts the days in week order', () => {
    expect(formatRule({ freq: 'WEEKLY', interval: 2, byday: ['TH', 'MO'] })).toBe(
      'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH',
    );
    expect(formatRule({ freq: 'DAILY', interval: 1, byday: [] })).toBe('FREQ=DAILY');
  });
});

describe('repeatKind and ruleLabel', () => {
  it('tells the menu entries apart', () => {
    expect(repeatKind(null)).toBe('none');
    expect(repeatKind('FREQ=DAILY')).toBe('daily');
    expect(repeatKind('FREQ=WEEKLY;BYDAY=MO')).toBe('weekly');
    expect(repeatKind('FREQ=WEEKLY;BYDAY=MO,TH')).toBe('custom');
    expect(repeatKind('FREQ=MONTHLY')).toBe('monthly');
    expect(repeatKind('FREQ=DAILY;INTERVAL=3')).toBe('custom');
    expect(repeatKind('FREQ=YEARLY')).toBe('custom');
    expect(repeatKind('FREQ=DAILY;COUNT=2')).toBe('unsupported');
  });

  it('says it in French', () => {
    expect(ruleLabel('FREQ=DAILY')).toBe('Chaque jour');
    expect(ruleLabel('FREQ=WEEKLY')).toBe('Chaque semaine');
    expect(ruleLabel('FREQ=WEEKLY;BYDAY=MO')).toBe('Chaque lundi');
    expect(ruleLabel('FREQ=WEEKLY;BYDAY=MO,TH')).toBe('Chaque lundi et jeudi');
    expect(ruleLabel('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR')).toBe('Chaque jour ouvré');
    expect(ruleLabel('FREQ=WEEKLY;INTERVAL=2')).toBe('Toutes les 2 semaines');
    expect(ruleLabel('FREQ=DAILY;INTERVAL=3')).toBe('Tous les 3 jours');
    expect(ruleLabel('FREQ=MONTHLY')).toBe('Chaque mois');
    expect(ruleLabel('FREQ=YEARLY')).toBe('Chaque année');
    expect(ruleLabel(null)).toBeNull();
  });
});
