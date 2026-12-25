import { describe, expect, it } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import {
  calendarBody,
  createBody,
  type Draft,
  draftFromOccurrence,
  draftProblem,
  duplicateBody,
  isUnchanged,
  moveBody,
  needsWireRule,
  newDraft,
  parseTime,
  recurrenceProblem,
  ruleStartOf,
  timeText,
  updateBody,
  withEndTime,
  withStart,
} from './draft.ts';
import { newRule } from './recurrence.ts';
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
    const d = {
      ...newDraft({ day, start: 540, end: 600, calendarId: 'c' }),
      recurrence: newRule('WEEKLY', day),
    };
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
    expect(updateBody({ ...initial, recurrence: newRule('DAILY', day) }, initial, zone, 'all')).toMatchObject(
      {
        recurrence: { freq: 'DAILY', interval: 1 },
      },
    );
    expect(updateBody({ ...initial, recurrence: null }, initial, zone, 'all')).toMatchObject({
      recurrence: null,
    });
  });

  it('leaves a rule the form cannot show alone', () => {
    const initial = { ...recurring(), recurrenceCustom: true };
    expect(
      updateBody({ ...initial, recurrence: newRule('DAILY', day) }, initial, zone, 'all'),
    ).not.toHaveProperty('recurrence');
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
    const body = updateBody(
      { ...initial, summary: 'Une fois', recurrence: newRule('DAILY', day) },
      initial,
      zone,
      'this',
    );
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

describe('a copy and a change of calendar', () => {
  it('copies as a single event without guests, in the same calendar', () => {
    const o = {
      ...lunch,
      isRecurring: true,
      recurrence: { freq: 'WEEKLY' as const, interval: 1, until: null, count: null },
      attendees: [{ email: 'a@b.ch', name: 'A', status: null }],
    } as typeof lunch;
    const body = duplicateBody(o, zone);
    expect(body).toMatchObject({ calendarId: lunch.calendarId, summary: lunch.summary, recurrence: null });
    expect(body?.attendees).toEqual([]);
  });

  it('moves the whole event to the calendar chosen', () => {
    expect(calendarBody('c2')).toEqual({ lang: 'fr', scope: 'all', calendarId: 'c2' });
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

describe('the rule of a draft', () => {
  const start = newDraft({ day, start: 540, end: 600, calendarId: 'c' });

  it('counts from the slot of a moved occurrence, not from where it was moved', () => {
    expect(ruleStartOf({ recurrenceId: '2026-12-03T09:00:00', startDay: '2026-12-04' })?.toISOString()).toBe(
      '2026-12-03T00:00:00.000Z',
    );
    expect(ruleStartOf({ recurrenceId: null, startDay: '2026-12-04' })?.toISOString()).toBe(
      '2026-12-04T00:00:00.000Z',
    );
  });

  it('refuses a changed rule that has no dates, and leaves one that was opened alone', () => {
    const feb = {
      ...start,
      startDay: '2028-02-29',
      endDay: '2028-02-29',
      recurrence: newRule('YEARLY', day),
      recurrenceInitial: null,
    };
    expect(draftProblem(feb, zone, true)).toBe('recurrence');
    expect(recurrenceProblem(feb, true)).toBe('leapDay');
    // As found on the server, a rule is not the user's to refuse.
    expect(draftProblem({ ...feb, recurrenceInitial: feb.recurrence }, zone, true)).toBeNull();
  });

  it('asks for the full rule only when the contract cannot say it', () => {
    const weekly = { ...start, recurrence: newRule('WEEKLY', day), recurrenceInitial: null };
    expect(needsWireRule(weekly, null)).toBe(false);
    const two = { ...weekly, recurrence: { ...newRule('WEEKLY', day), byDay: ['MO' as const] } };
    expect(needsWireRule(two, null)).toBe(true);
    // Going back to one weekday still has to clear the others.
    expect(needsWireRule(weekly, { ...two, recurrenceInitial: two.recurrence })).toBe(true);
    // An unchanged rule is never sent again.
    expect(needsWireRule(two, { ...two })).toBe(false);
    expect(needsWireRule({ ...two, recurrenceCustom: true }, null)).toBe(false);
  });

  it('writes "this and the following" with the occurrence and its dates', () => {
    const initial = recurring();
    const body = updateBody({ ...initial, summary: 'Autre' }, initial, zone, 'following');
    expect(body).toMatchObject({
      scope: 'following',
      summary: 'Autre',
      recurrenceId: initial.recurrenceId,
      start: expect.any(String),
      end: expect.any(String),
    });
    expect(body).not.toHaveProperty('recurrence');
    expect(updateBody({ ...initial, recurrenceId: null }, initial, zone, 'following')).toBeNull();
  });
});

describe('event colour', () => {
  it('reads the occurrence colour, sends it on create only when chosen, and on update only when changed', () => {
    const plain = draftFromOccurrence(lunch, zone);
    expect(plain.color).toBeNull();
    const red = draftFromOccurrence({ ...lunch, color: '#ef5b5b' }, zone);
    expect(red.color).toBe('#ef5b5b');
    expect(createBody(red, zone)).toMatchObject({ color: '#ef5b5b' });
    expect(createBody(plain, zone)).not.toHaveProperty('color');
    expect(updateBody({ ...red, summary: 'x' }, red, zone, 'all')).not.toHaveProperty('color');
    expect(updateBody({ ...red, color: null }, red, zone, 'all')).toMatchObject({ color: null });
    expect(updateBody({ ...plain, color: '#a36bff' }, plain, zone, 'all')).toMatchObject({
      color: '#a36bff',
    });
    expect(isUnchanged({ ...plain, color: '#a36bff' }, plain, zone)).toBe(false);
  });
});

describe('a new end time', () => {
  const at = newDraft({ day: new Date('2026-12-01T00:00:00Z'), start: 900, end: 960, calendarId: 'c' });
  it('keeps the day of a later time, and takes the next one for an earlier one', () => {
    expect(withEndTime(at, '17:00').endDay).toBe('2026-12-01');
    expect(withEndTime(at, '01:00').endDay).toBe('2026-12-02');
    expect(withEndTime(withEndTime(at, '01:00'), '16:00').endDay).toBe('2026-12-01');
  });
  it('leaves the last day of an event of a day or more, and a time that is none', () => {
    const long = { ...at, endDay: '2026-12-03' };
    expect(withEndTime(long, '09:00').endDay).toBe('2026-12-03');
    expect(withEndTime({ ...at, endDay: '2026-12-02', endTime: '16:00' }, '09:00').endDay).toBe('2026-12-02');
    expect(withEndTime(at, '').endDay).toBe('2026-12-01');
  });
});
