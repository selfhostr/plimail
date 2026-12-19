import { describe, expect, it } from 'vitest';
import type { Occurrence } from '../../app/api.ts';
import {
  allDayBars,
  columnWidths,
  dayCount,
  dayHours,
  listBlocks,
  loadHeight,
  nextUp,
  weekGroups,
  weekHours,
  weeksFrom,
} from './agendaViews.ts';
import { daySegmentsIn } from './layout.ts';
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

describe('allDayBars', () => {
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

describe('columnWidths', () => {
  it('narrows the weekend, wherever the week starts', () => {
    expect(columnWidths(week('2026-12-14')).split(' minmax').length).toBe(7);
    expect(columnWidths(week('2026-12-14')).endsWith('minmax(0, 0.64fr) minmax(0, 0.64fr)')).toBe(true);
    expect(columnWidths(week('2026-12-13')).startsWith('minmax(0, 0.64fr)')).toBe(true);
    expect(columnWidths([day('2026-12-19')])).toBe('minmax(0, 1fr)');
  });
});

describe('hours on show', () => {
  const working = { start: 8, end: 18 };
  it('shows the working hours in the week', () => {
    expect(weekHours(working)).toEqual({ from: 480, to: 1080 });
  });
  it('widens the day to the whole hours of its events, never narrower than the working hours', () => {
    const d = day('2026-12-16');
    expect(dayHours(working, [], d, zone)).toEqual({ from: 480, to: 1080 });
    const events = [
      timed('early', '2026-12-16', '06:30', '07:15'),
      timed('late', '2026-12-16', '18:30', '19:30'),
    ];
    expect(dayHours(working, events, d, zone)).toEqual({ from: 360, to: 1200 });
    expect(dayHours(working, [timed('in', '2026-12-16', '10:00', '11:00')], d, zone)).toEqual({
      from: 480,
      to: 1080,
    });
  });
  it('stops at midnight', () => {
    const d = day('2026-12-16');
    expect(dayHours(working, [timed('n', '2026-12-16', '23:00', '23:45')], d, zone).to).toBe(1440);
  });
});

describe('daySegmentsIn', () => {
  const d = day('2026-12-16');
  const hours = { from: 480, to: 1080 };
  it('gathers the events wholly outside the hours, in order, and lays out only the rest', () => {
    const r = daySegmentsIn(
      [
        timed('night', '2026-12-16', '06:00', '07:00'),
        timed('a', '2026-12-16', '09:00', '10:00'),
        timed('b', '2026-12-16', '09:30', '10:30'),
        timed('late2', '2026-12-16', '20:00', '21:00'),
        timed('late1', '2026-12-16', '18:00', '18:30'),
      ],
      d,
      zone,
      hours,
    );
    expect(r.before.map((s) => s.occurrence.id)).toEqual(['night']);
    expect(r.after.map((s) => s.occurrence.id)).toEqual(['late1', 'late2']);
    expect(r.inside.map((s) => [s.occurrence.id, s.lane, s.lanes])).toEqual([
      ['a', 0, 2],
      ['b', 1, 2],
    ]);
  });
  it('keeps an event that crosses an edge in the grid, with its real minutes', () => {
    const r = daySegmentsIn([timed('x', '2026-12-16', '17:00', '19:00')], d, zone, hours);
    expect(r.inside).toMatchObject([{ start: 1020, end: 1140 }]);
    expect(r.after).toEqual([]);
    const r2 = daySegmentsIn([timed('y', '2026-12-16', '07:00', '08:30')], d, zone, hours);
    expect(r2.inside).toHaveLength(1);
  });
  it('treats an event that ends when the hours begin as before, and one that starts when they end as after', () => {
    const r = daySegmentsIn(
      [timed('e', '2026-12-16', '07:00', '08:00'), timed('s', '2026-12-16', '18:00', '19:00')],
      d,
      zone,
      hours,
    );
    expect([r.before.length, r.inside.length, r.after.length]).toEqual([1, 0, 1]);
  });
  it('puts everything in the grid when it shows the whole day', () => {
    const r = daySegmentsIn([timed('n', '2026-12-16', '02:00', '03:00')], d, zone, { from: 0, to: 1440 });
    expect([r.before.length, r.inside.length, r.after.length]).toEqual([0, 1, 0]);
  });
  it('follows the wall clock on the day the clocks change', () => {
    // Zurich, 2026-03-29: 02:00 became 03:00. An event at 09:00 local is still at minute 540.
    const o = occ('dst', '2026-03-29T07:00:00Z', '2026-03-29T08:00:00Z');
    const r = daySegmentsIn([o], day('2026-03-29'), zone, hours);
    expect(r.inside).toMatchObject([{ start: 540, end: 600 }]);
  });
});

describe('dayCount and loadHeight', () => {
  const d = day('2026-12-17');
  it('counts the all-day events that cover the day and the timed ones on it', () => {
    const events = [
      occ('salon', '2026-12-17', '2026-12-19', true),
      timed('a', '2026-12-17', '09:00', '10:00'),
      timed('b', '2026-12-18', '09:00', '10:00'),
    ];
    expect(dayCount(events, d, zone)).toBe(2);
    expect(dayCount(events, day('2026-12-18'), zone)).toBe(2);
    expect(dayCount(events, day('2026-12-19'), zone)).toBe(0);
  });
  it('draws a stub for a free day and grows with the load up to a ceiling', () => {
    expect(loadHeight(0)).toBe(10);
    expect(loadHeight(1)).toBe(12);
    expect(loadHeight(3)).toBe(20);
    expect(loadHeight(40)).toBe(29);
  });
});

describe('weeks of the list', () => {
  it('reaches back to the start of the week of the anchor and forward by whole weeks', () => {
    const { first, count } = weeksFrom(day('2026-12-16'), 30, 1);
    expect(isoDay(first)).toBe('2026-12-14');
    expect(count).toBe(35);
    expect(weeksFrom(day('2026-12-14'), 28, 1).count).toBe(28);
    expect(isoDay(weeksFrom(day('2026-12-16'), 30, 0).first)).toBe('2026-12-13');
  });
  it('cuts days into weeks', () => {
    const days = Array.from({ length: 14 }, (_, i) => addDays(day('2026-12-14'), i));
    expect(weekGroups(days, 1).map((w) => w.length)).toEqual([7, 7]);
    expect(weekGroups(days.slice(2, 10), 1).map((w) => w.length)).toEqual([5, 3]);
    expect(weekGroups([], 1)).toEqual([]);
  });
  it('lists the busy days from the anchor on and merges consecutive free days', () => {
    const days = week('2026-12-21');
    const busy = new Set(['2026-12-21', '2026-12-22', '2026-12-24', '2026-12-25']);
    const blocks = listBlocks(days, day('2026-12-21'), (d) => (busy.has(isoDay(d)) ? isoDay(d) : null));
    expect(blocks.map((b) => (b.kind === 'day' ? b.item : b.days.map(isoDay).join('+')))).toEqual([
      '2026-12-21',
      '2026-12-22',
      '2026-12-23',
      '2026-12-24',
      '2026-12-25',
      '2026-12-26+2026-12-27',
    ]);
  });
  it('leaves out the days before the anchor', () => {
    const blocks = listBlocks(week('2026-12-14'), day('2026-12-16'), () => 'x');
    expect(blocks).toHaveLength(5);
  });
});

describe('nextUp', () => {
  const now = new Date(at('2026-12-16', '11:20'));
  it('gives the next timed event of today and the minutes to it', () => {
    const events = [
      timed('done', '2026-12-16', '09:00', '09:30'),
      timed('lunch', '2026-12-16', '12:00', '13:15'),
      timed('demo', '2026-12-16', '14:30', '16:00'),
      timed('tomorrow', '2026-12-17', '08:00', '09:00'),
    ];
    const next = nextUp(events, now, zone);
    expect(next?.occurrence.id).toBe('lunch');
    expect(next?.minutes).toBe(40);
  });
  it('is null when nothing is left today, and ignores what is under way', () => {
    expect(nextUp([timed('on', '2026-12-16', '11:00', '12:00')], now, zone)).toBeNull();
    expect(nextUp([], now, zone)).toBeNull();
  });
});
