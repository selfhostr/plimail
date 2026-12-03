import { describe, expect, it } from 'vitest';
import type { Occurrence } from '../../app/api.ts';
import { movedFrom, slotOf } from './exceptions.ts';

const occ = (over: Partial<Occurrence>) =>
  ({
    recurrenceId: '2026-12-03T10:00:00',
    allDay: false,
    timezone: 'Europe/Zurich',
    start: '2026-12-03T09:00:00.000Z',
    end: '2026-12-03T10:00:00.000Z',
    ...over,
  }) as Occurrence;

describe('the slot of an occurrence', () => {
  it('reads the wall clock of the series zone', () => {
    expect(slotOf(occ({}))?.toISOString()).toBe('2026-12-03T09:00:00.000Z');
    expect(slotOf(occ({ recurrenceId: '2026-07-03T10:00:00' }))?.toISOString()).toBe(
      '2026-07-03T08:00:00.000Z',
    );
  });
  it('reads an id in UTC, an all-day id, and an unreadable one', () => {
    expect(slotOf(occ({ recurrenceId: '2026-12-03T09:30:00Z' }))?.toISOString()).toBe(
      '2026-12-03T09:30:00.000Z',
    );
    expect(slotOf(occ({ recurrenceId: '2026-12-03', allDay: true }))?.toISOString()).toBe(
      '2026-12-03T00:00:00.000Z',
    );
    expect(slotOf(occ({ recurrenceId: null }))).toBeNull();
    expect(slotOf(occ({ recurrenceId: 'nope' }))).toBeNull();
  });
  it('takes UTC for a series without a zone', () => {
    expect(slotOf(occ({ timezone: null, recurrenceId: '2026-12-03T09:00:00' }))?.toISOString()).toBe(
      '2026-12-03T09:00:00.000Z',
    );
  });
});

describe('a moved occurrence', () => {
  it('is not moved when it is on its slot, in winter and in summer time', () => {
    expect(movedFrom(occ({}))).toBeNull();
    expect(
      movedFrom(occ({ recurrenceId: '2026-07-03T10:00:00', start: '2026-07-03T08:00:00.000Z' })),
    ).toBeNull();
  });
  it('says where it was meant to be', () => {
    expect(movedFrom(occ({ start: '2026-12-03T13:00:00.000Z' }))?.toISOString()).toBe(
      '2026-12-03T09:00:00.000Z',
    );
    expect(
      movedFrom(
        occ({ recurrenceId: '2026-12-03', allDay: true, start: '2026-12-04', end: '2026-12-05' }),
      )?.toISOString(),
    ).toBe('2026-12-03T00:00:00.000Z');
    expect(
      movedFrom(occ({ recurrenceId: '2026-12-03', allDay: true, start: '2026-12-03', end: '2026-12-04' })),
    ).toBeNull();
  });
  it('is told nothing for a single event', () => {
    expect(movedFrom(occ({ recurrenceId: null }))).toBeNull();
  });
});
