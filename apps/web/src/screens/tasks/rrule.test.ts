import { describe, expect, it } from 'vitest';
import { parseIsoDay } from '../calendar/zone.ts';
import { anchorOf, dayNote, repeatProblem, rruleOfRule, ruleOfTask, untilValue } from './rrule.ts';

const day = (s: string) => parseIsoDay(s) as Date;
const date = (value: string, dateOnly = true, tzid: string | null = null) => ({ value, dateOnly, tzid });

describe('ruleOfTask', () => {
  it('reads no rule, and what a rule leaves out from the start', () => {
    expect(ruleOfTask(null, day('2026-12-01')).state).toBe('none');
    const weekly = ruleOfTask('FREQ=WEEKLY', day('2026-12-03'));
    expect(weekly.state === 'ok' && weekly.rule.byDay).toEqual(['TH']);
    const monthly = ruleOfTask('FREQ=MONTHLY', day('2026-12-15'));
    expect(monthly.state === 'ok' && monthly.rule.monthly).toBe('day');
  });

  it('reads an interval, several weekdays, a count and an until date', () => {
    const r = ruleOfTask('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;UNTIL=20270131', day('2026-12-03'));
    expect(r.state).toBe('ok');
    if (r.state === 'ok') {
      expect(r.rule).toMatchObject({ freq: 'WEEKLY', interval: 2, byDay: ['MO', 'TH'] });
      expect(r.rule.end).toEqual({ kind: 'until', until: '2027-01-31' });
    }
    const c = ruleOfTask('FREQ=DAILY;COUNT=5', day('2026-12-03'));
    expect(c.state === 'ok' && c.rule.end).toEqual({ kind: 'count', count: 5 });
  });

  it('keeps what the editor cannot show: the last day, a set position, several months, a wrong day', () => {
    const start = day('2026-12-03');
    for (const rule of [
      'FREQ=MONTHLY;BYMONTHDAY=-1',
      'FREQ=MONTHLY;BYDAY=MO,TU;BYSETPOS=-1',
      'FREQ=YEARLY;BYMONTH=2,3',
      'FREQ=MONTHLY;BYMONTHDAY=5',
      'FREQ=HOURLY',
      'FREQ=DAILY;COUNT=3;UNTIL=20270101',
      'FREQ=DAILY;FREQ=WEEKLY',
      'garbage',
    ]) {
      expect(ruleOfTask(rule, start).state, rule).toBe('unsupported');
    }
  });

  it('reads the 31st of a month and 29 February as they are', () => {
    const r = ruleOfTask('FREQ=MONTHLY;BYMONTHDAY=31', day('2026-12-31'));
    expect(r.state === 'ok' && r.rule.monthly).toBe('day');
    const y = ruleOfTask('FREQ=YEARLY', day('2028-02-29'));
    expect(y.state).toBe('ok');
    const y2 = ruleOfTask('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29', day('2028-02-29'));
    expect(y2.state).toBe('ok');
  });
});

describe('rruleOfRule', () => {
  const round = (rrule: string, start: string, d = date(start)) => {
    const parsed = ruleOfTask(rrule, day(start.slice(0, 10)));
    if (parsed.state !== 'ok') throw new Error(`not read: ${rrule}`);
    return rruleOfRule(parsed.rule, day(start.slice(0, 10)), d);
  };

  it('writes back what it read', () => {
    expect(round('FREQ=DAILY', '2026-12-01')).toBe('FREQ=DAILY');
    expect(round('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH', '2026-12-03')).toBe(
      'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH',
    );
    expect(round('FREQ=MONTHLY;BYDAY=2TH', '2026-12-10')).toBe('FREQ=MONTHLY;BYDAY=2TH');
    expect(round('FREQ=MONTHLY;BYDAY=-1TH', '2026-12-31')).toBe('FREQ=MONTHLY;BYDAY=-1TH');
    expect(round('FREQ=DAILY;COUNT=5', '2026-12-01')).toBe('FREQ=DAILY;COUNT=5');
  });

  it('writes the 31st of the month and 29 February explicitly, as the server takes them', () => {
    expect(round('FREQ=MONTHLY;BYMONTHDAY=31', '2026-12-31')).toBe('FREQ=MONTHLY;BYMONTHDAY=31');
    expect(round('FREQ=MONTHLY', '2026-01-30')).toBe('FREQ=MONTHLY;BYMONTHDAY=30');
    expect(round('FREQ=YEARLY', '2028-02-29')).toBe('FREQ=YEARLY');
  });

  it('writes UNTIL with the value type of the date: a date, UTC, or floating', () => {
    expect(round('FREQ=DAILY;UNTIL=20270105', '2026-12-01')).toBe('FREQ=DAILY;UNTIL=20270105');
    expect(
      round('FREQ=DAILY;UNTIL=20270105T090000Z', '2026-12-01T09:00:00Z', date('2026-12-01T09:00:00Z', false)),
    ).toBe('FREQ=DAILY;UNTIL=20270105T090000Z');
    expect(
      round('FREQ=DAILY;UNTIL=20270105T090000', '2026-12-01T09:00:00', date('2026-12-01T09:00:00', false)),
    ).toBe('FREQ=DAILY;UNTIL=20270105T090000');
  });
});

describe('untilValue', () => {
  it('turns a wall time of a zoned task into UTC, summer and winter', () => {
    const zoned = (value: string) => date(value, false, 'Europe/Zurich');
    expect(untilValue('2027-01-05', zoned('2026-12-01T09:00:00'))).toBe('20270105T080000Z');
    expect(untilValue('2027-07-05', zoned('2026-12-01T09:00:00'))).toBe('20270705T070000Z');
  });
});

describe('edge cases', () => {
  it('says so for the 29th to the 31st and 29 February, and refuses neither', () => {
    const m = ruleOfTask('FREQ=MONTHLY;BYMONTHDAY=31', day('2026-12-31'));
    const y = ruleOfTask('FREQ=YEARLY', day('2028-02-29'));
    if (m.state !== 'ok' || y.state !== 'ok') throw new Error('not read');
    expect(dayNote(m.rule, day('2026-12-31'))).toBe('shortMonth');
    expect(dayNote(y.rule, day('2028-02-29'))).toBe('leapDay');
    expect(repeatProblem(m.rule, day('2026-12-31'))).toBeNull();
    expect(repeatProblem(y.rule, day('2028-02-29'))).toBeNull();
  });

  it('still refuses an end before the start, an interval of 0 and a count of 0', () => {
    const start = day('2026-12-03');
    const r = ruleOfTask('FREQ=DAILY', start);
    if (r.state !== 'ok') throw new Error('not read');
    expect(repeatProblem({ ...r.rule, end: { kind: 'until', until: '2026-12-01' } }, start)).toBe(
      'untilBeforeStart',
    );
    expect(repeatProblem({ ...r.rule, interval: 0 }, start)).toBe('interval');
    expect(repeatProblem({ ...r.rule, end: { kind: 'count', count: 0 } }, start)).toBe('count');
  });

  it('anchors on the due date, else the start date', () => {
    expect(anchorOf({ due: date('2026-12-05'), start: date('2026-12-01') })?.getUTCDate()).toBe(5);
    expect(anchorOf({ due: null, start: date('2026-12-01T10:00:00', false) })?.getUTCDate()).toBe(1);
    expect(anchorOf({ due: null, start: null })).toBeNull();
  });
});
