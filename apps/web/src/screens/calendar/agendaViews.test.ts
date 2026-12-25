import { describe, expect, it } from 'vitest';
import type { Occurrence } from '../../app/api.ts';
import { calendarRows, lastDayOf, listDays, monthWeeks } from './agendaViews.ts';
import { addDays, isoDay, parseIsoDay } from './zone.ts';

const zone = 'Europe/Zurich';
const day = (s: string) => parseIsoDay(s) as Date;
const week = (first: string) => Array.from({ length: 7 }, (_, i) => addDays(day(first), i));

function occ(id: string, start: string, end: string, allDay = false): Occurrence {
  return {
    id,
    eventId: id,
    calendarId: 'c',
    readOnly: false,
    summary: id,
    location: null,
    description: null,
    url: null,
    allDay,
    start,
    end,
    timezone: null,
    status: null,
    organizer: null,
    attendees: [],
    reminderMinutes: null,
    color: null,
    recurrenceId: null,
    isRecurring: false,
    recurrence: null,
    recurrenceCustom: false,
    organizerIsMe: true,
    myStatus: null,
  } as Occurrence;
}
// 2026-12-14 is a Monday. Zurich is UTC+1 in December.
const at = (d: string, hhmm: string) => `${d}T${hhmm}:00+01:00`;
const timed = (id: string, d: string, from: string, to: string) =>
  occ(id, new Date(at(d, from)).toISOString(), new Date(at(d, to)).toISOString());

const allDayBars = (events: Occurrence[], days: Date[]) =>
  calendarRows(events, days, ['c'], zone)[0]?.bars ?? [];

describe('the bars of a calendar above the hours', () => {
  const days = week('2026-12-14');
  it('spans an event over its days, on one row', () => {
    const bars = allDayBars([occ('salon', '2026-12-17', '2026-12-19', true)], days);
    expect(bars).toMatchObject([{ col: 3, span: 2, row: 0, continuesBefore: false, continuesAfter: false }]);
  });
  it('stacks overlapping events on rows and reuses a row once it is free', () => {
    const bars = allDayBars(
      [
        occ('long', '2026-12-14', '2026-12-18', true),
        occ('mid', '2026-12-15', '2026-12-16', true),
        occ('late', '2026-12-18', '2026-12-19', true),
      ],
      days,
    );
    expect(bars.map((b) => [b.occurrence.id, b.col, b.span, b.row])).toEqual([
      ['long', 0, 4, 0],
      ['mid', 1, 1, 1],
      ['late', 4, 1, 0],
    ]);
  });
  it('cuts what begins before or ends after the days on show, and drops what is outside', () => {
    const bars = allDayBars(
      [
        occ('in', '2026-12-10', '2026-12-16', true),
        occ('out', '2026-12-21', '2026-12-22', true),
        occ('over', '2026-12-19', '2026-12-30', true),
      ],
      days,
    );
    expect(bars.map((b) => [b.occurrence.id, b.col, b.span, b.continuesBefore, b.continuesAfter])).toEqual([
      ['in', 0, 2, true, false],
      ['over', 5, 2, false, true],
    ]);
  });
  it('is empty for no days or only timed events', () => {
    expect(allDayBars([], [])).toEqual([]);
    expect(allDayBars([timed('t', '2026-12-14', '09:00', '10:00')], days)).toEqual([]);
  });
});

describe('rows that hold from a week to the next', () => {
  it('keeps what began first above, so a bar goes on at the same height', () => {
    const events = [
      occ('b-long', '2026-12-16', '2026-12-30', true),
      occ('a-early', '2026-12-15', '2026-12-23', true),
    ];
    const rows = (first: string) =>
      Object.fromEntries(allDayBars(events, week(first)).map((b) => [b.occurrence.id, b.row]));
    expect(rows('2026-12-14')).toEqual({ 'a-early': 0, 'b-long': 1 });
    expect(rows('2026-12-21')).toEqual({ 'a-early': 0, 'b-long': 1 });
  });
});

describe('monthWeeks', () => {
  const days = Array.from({ length: 14 }, (_, i) => addDays(day('2026-12-14'), i));
  const of = (events: Occurrence[], shown = 3) => monthWeeks(events, days, zone, shown);
  it('cuts what lasts at the end of the week, and says that it goes on', () => {
    const [one, two] = of([occ('trip', '2026-12-18', '2026-12-23', true)]);
    expect(one?.bars).toMatchObject([{ col: 4, span: 3, continuesBefore: false, continuesAfter: true }]);
    expect(two?.bars).toMatchObject([{ col: 0, span: 2, continuesBefore: true, continuesAfter: false }]);
  });
  it('makes a bar of a timed event over several days, not of one that ends at midnight', () => {
    const [one] = of([
      occ('camp', at('2026-12-15', '18:00'), at('2026-12-17', '11:00')),
      occ('evening', at('2026-12-16', '20:00'), at('2026-12-17', '00:00')),
    ]);
    expect(one?.bars.map((b) => [b.occurrence.id, b.col, b.span])).toEqual([['camp', 1, 3]]);
    expect(one?.days[2]?.timed.map((o) => o.id)).toEqual(['evening']);
    expect(one?.days[3]?.timed).toEqual([]);
  });
  it('puts the timed events under the bars, and counts what is left out of each day', () => {
    const [one] = of([
      occ('a', '2026-12-14', '2026-12-17', true),
      occ('b', '2026-12-15', '2026-12-17', true),
      occ('c', '2026-12-16', '2026-12-17', true),
      occ('d', '2026-12-16', '2026-12-18', true),
      timed('t2', '2026-12-16', '10:00', '11:00'),
      timed('t1', '2026-12-15', '09:00', '10:00'),
      timed('t3', '2026-12-15', '11:00', '12:00'),
    ]);
    const cells = one?.days.map((d) => [d.rows, d.timed.map((o) => o.id).join(), d.more]);
    // The 16th: d comes before c (longer), so c is the bar left out, with the timed event.
    expect(cells?.slice(0, 4)).toEqual([
      [1, '', 0],
      [2, 't1', 1],
      [3, '', 2],
      [3, '', 0],
    ]);
  });
  it('follows the wall clock of the zone for the day an event is on', () => {
    // 23:30 on the 15th in Zurich is 22:30Z.
    const [one] = of([timed('late', '2026-12-15', '23:30', '23:45')]);
    expect(one?.days.findIndex((d) => d.timed.length > 0)).toBe(1);
  });
});

describe('listDays', () => {
  const days = Array.from({ length: 10 }, (_, i) => addDays(day('2026-12-23'), i));
  const lists = (events: Occurrence[], from = days) => {
    const { running, byDay } = listDays(events, from, zone);
    return {
      running: running.map((o) => o.id),
      byDay: [...byDay]
        .filter(([, l]) => l.length > 0)
        .map(([t, l]) => [isoDay(new Date(t)), l.map((o) => o.id)]),
    };
  };
  it('puts apart what runs over days on the first one, and the rest once, on the day it begins', () => {
    const events = [
      timed('call', '2026-12-23', '10:30', '11:30'),
      occ('expo', '2026-12-01', '2027-01-11', true),
      occ('holidays', '2026-12-23', '2027-01-04', true),
      occ('bill', '2026-12-23', '2026-12-24', true),
      occ('ski', '2026-12-28', '2026-12-31', true),
      occ('over', '2026-12-20', '2026-12-23', true),
    ];
    expect(lists(events)).toEqual({
      running: ['expo', 'holidays'],
      byDay: [
        ['2026-12-23', ['bill', 'call']],
        ['2026-12-28', ['ski']],
      ],
    });
  });
  it('keeps a night on the day it begins, and has it under way the day after', () => {
    const night = occ('night', at('2026-12-23', '22:00'), at('2026-12-24', '01:00'));
    expect(lists([night])).toEqual({ running: [], byDay: [['2026-12-23', ['night']]] });
    expect(lists([night], days.slice(1)).running).toEqual(['night']);
    expect(lastDayOf(night, zone)).toBeNull();
    const hike = occ('hike', at('2026-12-23', '17:00'), at('2026-12-25', '16:00'));
    expect(lists([hike]).byDay).toEqual([['2026-12-23', ['hike']]]);
    expect(isoDay(lastDayOf(hike, zone) as Date)).toBe('2026-12-25');
  });
});

describe('calendarRows', () => {
  const days = week('2026-12-21');
  const of = (id: string, calendarId: string, start: string, end: string, allDay = true) => ({
    ...occ(id, start, end, allDay),
    calendarId,
  });
  const rows = (events: Occurrence[]) =>
    calendarRows(events, days, ['perso', 'work', 'family'], zone).map((r) => [
      r.calendarId,
      r.rows,
      r.bars.map((b) => [b.occurrence.id, b.row]),
    ]);
  it('gives each calendar its own rows, in the order of the calendars, none for one with nothing', () => {
    expect(
      rows([
        of('f', 'family', '2026-12-23', '2027-01-04'),
        of('p', 'perso', '2026-12-23', '2027-01-04'),
        of('gone', 'work', '2026-12-01', '2026-12-02'),
      ]),
    ).toEqual([
      ['perso', 1, [['p', 0]]],
      ['family', 1, [['f', 0]]],
    ]);
  });
  it('takes a row more where the events of one calendar overlap', () => {
    expect(
      rows([of('a', 'work', '2026-12-23', '2027-01-04'), of('b', 'work', '2026-12-25', '2026-12-28')]),
    ).toEqual([
      [
        'work',
        2,
        [
          ['a', 0],
          ['b', 1],
        ],
      ],
    ]);
  });
  it('holds what lasts a day or more, not a night', () => {
    expect(
      rows([
        of('camp', 'perso', at('2026-12-22', '18:00'), at('2026-12-24', '11:00'), false),
        of('night', 'work', at('2026-12-22', '22:00'), at('2026-12-23', '02:00'), false),
      ]),
    ).toEqual([['perso', 1, [['camp', 0]]]]);
  });
});
