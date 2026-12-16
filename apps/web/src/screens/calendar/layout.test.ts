import { describe, expect, it } from 'vitest';
import type { Occurrence } from '../../app/api.ts';
import { allDaySpan, daySegments, weekRange } from './layout.ts';
import { parseIsoDay } from './zone.ts';

const zone = 'Europe/Zurich';
const day = (s: string) => parseIsoDay(s) as Date;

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
  };
}

describe('daySegments', () => {
  it('places an event in minutes from midnight of the zone', () => {
    const [seg] = daySegments(
      [occ('a', '2026-12-01T09:00:00Z', '2026-12-01T10:30:00Z')],
      day('2026-12-01'),
      zone,
    );
    expect(seg).toMatchObject({ start: 600, end: 690, lane: 0, lanes: 1 });
  });

  it('puts overlapping events side by side and leaves the others alone', () => {
    const segs = daySegments(
      [
        occ('a', '2026-12-01T09:00:00Z', '2026-12-01T11:00:00Z'),
        occ('b', '2026-12-01T10:00:00Z', '2026-12-01T12:00:00Z'),
        occ('c', '2026-12-01T13:00:00Z', '2026-12-01T14:00:00Z'),
      ],
      day('2026-12-01'),
      zone,
    );
    expect(segs.map((s) => [s.occurrence.id, s.lane, s.lanes])).toEqual([
      ['a', 0, 2],
      ['b', 1, 2],
      ['c', 0, 1],
    ]);
  });

  it('cuts an event that crosses midnight on each day it touches', () => {
    const o = occ('n', '2026-12-01T21:00:00Z', '2026-12-02T01:00:00Z'); // 22:00 to 02:00 in Zurich
    expect(daySegments([o], day('2026-12-01'), zone)[0]).toMatchObject({ start: 1320, end: 1440 });
    expect(daySegments([o], day('2026-12-02'), zone)[0]).toMatchObject({ start: 0, end: 120 });
    expect(daySegments([o], day('2026-12-03'), zone)).toEqual([]);
  });

  it('ignores all-day events, which have their own row', () => {
    expect(daySegments([occ('d', '2026-12-01', '2026-12-02', true)], day('2026-12-01'), zone)).toEqual([]);
  });
});

describe('allDaySpan', () => {
  it('takes the end as exclusive', () => {
    const { first, last } = allDaySpan(occ('d', '2026-12-01', '2026-12-03', true));
    expect([first.toISOString().slice(0, 10), last.toISOString().slice(0, 10)]).toEqual([
      '2026-12-01',
      '2026-12-02',
    ]);
  });
});

describe('weekRange', () => {
  it('runs from Monday midnight to the next Monday midnight of the zone', () => {
    expect(weekRange(day('2026-11-30'), zone)).toEqual({
      from: '2026-11-29T23:00:00.000Z',
      to: '2026-12-06T23:00:00.000Z',
    });
  });
});
