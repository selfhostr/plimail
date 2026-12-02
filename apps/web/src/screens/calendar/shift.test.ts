import { describe, expect, it } from 'vitest';
import type { Occurrence } from '../../app/api.ts';
import { daysOfDrag, shiftBody } from './shift.ts';

const base = {
  id: 'a',
  eventId: 'e',
  isRecurring: false,
  recurrenceId: null,
  allDay: true,
  start: '2026-12-01',
  end: '2026-12-03',
} as Occurrence;

describe('daysOfDrag', () => {
  it('counts the cells crossed sideways, and the weeks down in a month', () => {
    expect(daysOfDrag(210, 0, 100, 80, false)).toBe(2);
    expect(daysOfDrag(-110, 0, 100, 80, false)).toBe(-1);
    expect(daysOfDrag(0, 170, 100, 80, false)).toBe(0);
    expect(daysOfDrag(100, 165, 100, 80, true)).toBe(1 + 2 * 7);
  });
});

describe('shiftBody', () => {
  it('moves an all-day event by whole days', () => {
    expect(shiftBody(base, 2, 0, 'UTC')).toMatchObject({
      allDay: true,
      start: '2026-12-03',
      end: '2026-12-05',
    });
  });
  it('resizes the last edge, never below one day', () => {
    expect(shiftBody(base, 0, 2, 'UTC')).toMatchObject({ start: '2026-12-01', end: '2026-12-05' });
    expect(shiftBody(base, 0, -1, 'UTC')).toMatchObject({ start: '2026-12-01', end: '2026-12-02' });
    expect(shiftBody(base, 0, -2, 'UTC')).toBeNull();
  });
  it('keeps the wall-clock time of a timed event across a change of offset', () => {
    const o = {
      ...base,
      allDay: false,
      start: '2026-03-27T09:00:00.000Z',
      end: '2026-03-27T10:00:00.000Z',
    } as Occurrence;
    // Paris goes from +01:00 to +02:00 on 2026-03-29: 10:00 stays 10:00 local.
    expect(shiftBody(o, 3, 0, 'Europe/Paris')).toMatchObject({
      start: '2026-03-30T08:00:00.000Z',
      end: '2026-03-30T09:00:00.000Z',
    });
  });
  it('moves a recurring occurrence alone, by its recurrence id', () => {
    const o = { ...base, isRecurring: true, recurrenceId: '20261201' } as Occurrence;
    expect(shiftBody(o, 1, 0, 'UTC')).toMatchObject({ scope: 'this', recurrenceId: '20261201' });
    expect(shiftBody({ ...o, recurrenceId: null } as Occurrence, 1, 0, 'UTC')).toBeNull();
  });
});
