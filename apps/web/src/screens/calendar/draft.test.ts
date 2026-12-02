import { describe, expect, it } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import {
  createBody,
  type Draft,
  draftFromOccurrence,
  draftProblem,
  isUnchanged,
  moveBody,
  newDraft,
  parseTime,
  timeText,
  updateBody,
  withStart,
} from './draft.ts';
import { parseIsoDay } from './zone.ts';

const zone = 'Europe/Zurich';
const day = parseIsoDay('2026-12-02') as Date;
const [first] = fx.mockupWeekEvents();
if (!first) throw new Error('no fixture');
const lunch = { ...first, eventId: 'e1', recurrenceId: null };

function recurring(): Draft {
  return draftFromOccurrence(
    {
      ...lunch,
      isRecurring: true,
      recurrenceId: '2026-12-01T12:00:00',
      recurrence: { freq: 'WEEKLY', interval: 1, until: null, count: null },
    },
    zone,
  );
}

describe('times', () => {
  it('writes and reads HH:MM', () => {
    expect(timeText(570)).toBe('09:30');
    expect(timeText(1440)).toBe('24:00');
    expect(parseTime('09:30')).toBe(570);
    expect(parseTime('')).toBeNull();
    expect(parseTime('25:00')).toBeNull();
    expect(parseTime('09:75')).toBeNull();
  });
});

describe('a new draft', () => {
  it('runs into the next day when it ends past midnight', () => {
    const d = newDraft({ day, start: 23 * 60, end: 25 * 60, calendarId: 'c' });
    expect([d.startDay, d.startTime, d.endDay, d.endTime]).toEqual([
      '2026-12-02',
      '23:00',
      '2026-12-03',
      '01:00',
    ]);
  });

  it('becomes a create body with instants in the zone, and the all-day form with an exclusive end', () => {
    const d = {
      ...newDraft({ day, start: 540, end: 600, calendarId: 'c' }),
      summary: ' Café ',
      location: '  ',
    };
    expect(createBody(d, zone)).toMatchObject({
      calendarId: 'c',
      summary: 'Café',
      location: null,
      allDay: false,
      start: '2026-12-02T08:00:00.000Z',
      end: '2026-12-02T09:00:00.000Z',
      timezone: zone,
      recurrence: null,
      attendees: [],
      reminderMinutes: null,
    });
    const allDay = { ...d, allDay: true, endDay: '2026-12-03' };
    expect(createBody(allDay, zone)).toMatchObject({ allDay: true, start: '2026-12-02', end: '2026-12-04' });
  });

  it('sends the repeat as a rule', () => {
    const d = { ...newDraft({ day, start: 540, end: 600, calendarId: 'c' }), repeat: 'WEEKLY' as const };
    expect(createBody(d, zone)?.recurrence).toEqual({ freq: 'WEEKLY', interval: 1 });
  });
});

describe('problems', () => {
  const base = newDraft({ day, start: 540, end: 600, calendarId: 'c' });
  it('refuses an end before the start, or a date that is not one', () => {
    expect(draftProblem(base, zone)).toBeNull();
    expect(draftProblem({ ...base, endTime: '08:00' }, zone)).toBe('order');
    expect(draftProblem({ ...base, startDay: '' }, zone)).toBe('dates');
    expect(draftProblem({ ...base, startTime: '' }, zone)).toBe('dates');
    expect(draftProblem({ ...base, allDay: true, endDay: '2026-12-01' }, zone)).toBe('order');
    expect(draftProblem({ ...base, allDay: true }, zone)).toBeNull();
  });
});

describe('an existing event', () => {
  it('reads its wall clock in the zone, and an all-day event with its last day included', () => {
    const d = draftFromOccurrence(lunch, zone);
    expect([d.startDay, d.startTime, d.endTime]).toEqual(['2026-11-30', '09:00', '10:00']);
    const all = draftFromOccurrence({ ...lunch, allDay: true, start: '2026-12-02', end: '2026-12-04' }, zone);
    expect([all.startDay, all.endDay]).toEqual(['2026-12-02', '2026-12-03']);
  });

  it('sends only what changed', () => {
    const initial = draftFromOccurrence(lunch, zone);
    expect(updateBody({ ...initial, summary: 'Nouveau' }, initial, zone, 'all')).toEqual({
      lang: 'fr',
      scope: 'all',
      summary: 'Nouveau',
    });
    expect(isUnchanged(initial, initial, zone)).toBe(true);
    expect(isUnchanged({ ...initial, location: 'Ici' }, initial, zone)).toBe(false);
  });

  it('sends the dates when they changed, and the rule only when the choice changed', () => {
    const initial = recurring();
    const moved = updateBody({ ...initial, startTime: '10:00', endTime: '11:00' }, initial, zone, 'all');
    expect(moved).toMatchObject({
      start: '2026-11-30T09:00:00.000Z',
      end: '2026-11-30T10:00:00.000Z',
      timezone: zone,
    });
    expect(moved).not.toHaveProperty('recurrence');
    expect(updateBody({ ...initial, repeat: 'DAILY' }, initial, zone, 'all')).toMatchObject({
      recurrence: { freq: 'DAILY', interval: 1 },
    });
    expect(updateBody({ ...initial, repeat: 'NONE' }, initial, zone, 'all')).toMatchObject({
      recurrence: null,
    });
  });

  it('leaves a rule the form cannot show alone', () => {
    const initial = { ...recurring(), recurrenceCustom: true };
    expect(updateBody({ ...initial, repeat: 'DAILY' }, initial, zone, 'all')).not.toHaveProperty(
      'recurrence',
    );
  });

  it('claims the attendee list only when the organizer changed it', () => {
    const initial = draftFromOccurrence(lunch, zone);
    const added = { ...initial, attendees: [{ email: 'a@b.ch', name: null }] };
    expect(updateBody(added, initial, zone, 'all')).toMatchObject({ attendees: [{ email: 'a@b.ch' }] });
    expect(
      updateBody({ ...added, organizerIsMe: false }, { ...initial, organizerIsMe: false }, zone, 'all'),
    ).not.toHaveProperty('attendees');
    expect(updateBody({ ...added, organizerIsMe: false }, initial, zone, 'all')).not.toHaveProperty(
      'attendees',
    );
  });

  it('writes one occurrence with its id and its dates, and no rule', () => {
    const initial = recurring();
    const body = updateBody({ ...initial, summary: 'Une fois', repeat: 'DAILY' }, initial, zone, 'this');
    expect(body).toMatchObject({
      scope: 'this',
      recurrenceId: '2026-12-01T12:00:00',
      summary: 'Une fois',
      start: '2026-11-30T08:00:00.000Z',
    });
    expect(body).not.toHaveProperty('recurrence');
    expect(updateBody({ ...lunch, ...initial, recurrenceId: null }, initial, zone, 'this')).toBeNull();
  });
});

describe('moving the start', () => {
  it('carries the end along and keeps the length across midnight', () => {
    const d = newDraft({ day, start: 22 * 60, end: 23 * 60, calendarId: 'c' });
    const later = withStart(d, { startTime: '23:30' });
    expect([later.startTime, later.endDay, later.endTime]).toEqual(['23:30', '2026-12-03', '00:30']);
    const nextDay = withStart(d, { startDay: '2026-12-05' });
    expect([nextDay.endDay, nextDay.endTime]).toEqual(['2026-12-05', '23:00']);
  });
});

describe('a move', () => {
  const start = new Date('2026-12-02T10:00:00Z');
  const end = new Date('2026-12-02T11:00:00Z');

  it('moves one occurrence of a series alone, with its id, never the whole series to its dates', () => {
    const o = { ...lunch, isRecurring: true, recurrenceId: '2026-12-01T12:00:00' };
    expect(moveBody(o, start, end, zone)).toMatchObject({
      scope: 'this',
      recurrenceId: '2026-12-01T12:00:00',
      start: start.toISOString(),
      end: end.toISOString(),
      allDay: false,
    });
  });

  it('moves a single event as a whole', () => {
    const body = moveBody({ ...lunch, isRecurring: false, recurrenceId: null }, start, end, zone);
    expect(body).toMatchObject({ scope: 'all', start: start.toISOString() });
    expect(body).not.toHaveProperty('recurrenceId');
  });
});
