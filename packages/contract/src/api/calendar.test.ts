import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CALENDAR_COLORS,
  Calendar,
  CalendarAccount,
  CreateEventBody,
  calendarRoutes,
  DueReminder,
  Occurrence,
  PendingInvitation,
  Reminder,
  ReminderDefaults,
  UpdateEventBody,
} from './calendar.ts';

const specText = readFileSync(new URL('../../../../specs/api/calendar.md', import.meta.url), 'utf8');
const anchors = new Set(
  [...specText.matchAll(/^## (\S+)$/gm)].map((m) =>
    (m[1] as string).toLowerCase().replace(/[^a-z0-9_-]/g, ''),
  ),
);

const occurrence = {
  id: '9f2c0f0e-1111-4222-8333-444455556666:2026-03-04T09:00:00',
  eventId: '9f2c0f0e-1111-4222-8333-444455556666',
  calendarId: '0a2c0f0e-1111-4222-8333-444455556666',
  readOnly: false,
  summary: 'Standup',
  location: null,
  description: null,
  url: null,
  allDay: false,
  start: '2026-03-04T08:00:00.000Z',
  end: '2026-03-04T08:30:00.000Z',
  timezone: 'Europe/Zurich',
  status: 'CONFIRMED',
  organizer: { name: 'Ann', email: 'ann@example.org' },
  attendees: [{ name: 'Bob', email: 'bob@example.org', status: 'NEEDS-ACTION' }],
  reminderMinutes: 10,
  color: null,
  recurrenceId: '2026-03-04T09:00:00',
  isRecurring: true,
  recurrence: { freq: 'DAILY', interval: 1, until: null, count: null },
  recurrenceCustom: false,
  organizerIsMe: true,
  myStatus: null,
};

describe('calendar contract', () => {
  it('has unique route ids', () => {
    const ids = calendarRoutes.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('points every route at an existing spec anchor', () => {
    for (const r of calendarRoutes) {
      const [file, anchor] = r.spec.split('#');
      expect(file).toBe('specs/api/calendar.md');
      expect(anchors.has(anchor as string), r.id).toBe(true);
    }
  });

  it('accepts a timed occurrence and an all-day one', () => {
    expect(Occurrence.parse(occurrence).recurrence?.freq).toBe('DAILY');
    const allDay = {
      ...occurrence,
      allDay: true,
      start: '2026-03-04',
      end: '2026-03-05',
      timezone: null,
      recurrenceId: null,
      isRecurring: false,
      recurrence: null,
    };
    expect(Occurrence.safeParse(allDay).success).toBe(true);
  });

  it('accepts a due reminder of an occurrence and of an all-day event', () => {
    const due = {
      key: '9f2c0f0e-1111-4222-8333-444455556666|2026-03-04T09:00:00|29546165',
      eventId: '9f2c0f0e-1111-4222-8333-444455556666',
      calendarId: '0a2c0f0e-1111-4222-8333-444455556666',
      recurrenceId: '2026-03-04T09:00:00',
      summary: 'Standup',
      location: 'Room 1',
      allDay: false,
      start: '2026-03-04T08:00:00.000Z',
      end: '2026-03-04T08:30:00.000Z',
      at: '2026-03-04T07:45:00.000Z',
    };
    const route = calendarRoutes.find((r) => r.id === 'calendar.dueReminders');
    expect(route?.responses[200]?.safeParse({ reminders: [due] }).success).toBe(true);
    expect(
      DueReminder.safeParse({
        ...due,
        recurrenceId: null,
        location: null,
        allDay: true,
        start: '2026-03-05',
        end: '2026-03-06',
      }).success,
    ).toBe(true);
    expect(DueReminder.safeParse({ ...due, at: undefined }).success).toBe(false);
  });

  it('accepts the reminders of an event and the defaults of a calendar', () => {
    expect(Reminder.safeParse({ kind: 'relative', minutes: 15 }).success).toBe(true);
    expect(Reminder.safeParse({ kind: 'absolute', at: '2026-03-04T07:00:00.000Z' }).success).toBe(true);
    expect(Reminder.safeParse({ kind: 'relative', minutes: 100001 }).success).toBe(false);
    expect(Reminder.safeParse({ kind: 'relative', minutes: 1.5 }).success).toBe(false);
    expect(Reminder.safeParse({ kind: 'later', minutes: 5 }).success).toBe(false);
    expect(
      ReminderDefaults.safeParse({
        calendarId: '0a2c0f0e-1111-4222-8333-444455556666',
        reminders: [
          { kind: 'relative', minutes: 10 },
          { kind: 'relative', minutes: 1440 },
        ],
      }).success,
    ).toBe(true);
    const set = calendarRoutes.find((r) => r.id === 'calendar.setEventReminders');
    const reminders = Array.from({ length: 6 }, (_, i) => ({ kind: 'relative', minutes: i }));
    expect(set?.body?.safeParse({ reminders }).success).toBe(false);
    expect(set?.body?.safeParse({ reminders: reminders.slice(0, 5), scope: 'all' }).success).toBe(true);
  });

  it('accepts the account and calendar shapes', () => {
    expect(
      CalendarAccount.safeParse({
        id: 'a',
        name: 'Work',
        serverUrl: 'https://cal.example.org/dav/',
        username: 'ann',
        intervalMin: 15,
        lastSyncAt: null,
        lastError: null,
        calendarCount: 3,
        eventCount: 120,
        reminders: true,
      }).success,
    ).toBe(true);
    expect(
      Calendar.safeParse({
        id: 'c',
        accountId: 'a',
        accountName: 'Work',
        name: 'Team',
        serverName: 'team',
        displayName: null,
        ignored: false,
        color: '#6366f1',
        visible: true,
        readOnly: false,
        reminders: false,
        accountReminders: true,
      }).success,
    ).toBe(true);
  });

  it('takes a reminders switch on a calendar and on an account, and nothing else for it', () => {
    type WithBody = { body?: { safeParse(v: unknown): { success: boolean } } };
    for (const id of ['calendar.updateCalendar', 'calendar.updateAccount']) {
      const body = (calendarRoutes.find((r) => r.id === id) as WithBody | undefined)?.body;
      expect(body?.safeParse({ reminders: false }).success).toBe(true);
      expect(body?.safeParse({ reminders: 'no' }).success).toBe(false);
    }
  });

  it('accepts a pending invitation with conflicts', () => {
    const inv = {
      key: 'u1\n',
      uid: 'u1',
      recurrenceId: null,
      sequence: 0,
      source: 'mail',
      status: 'NEEDS-ACTION',
      answeredAt: null,
      summary: 'Review',
      location: null,
      description: null,
      allDay: false,
      start: '2026-03-04T08:00:00.000Z',
      end: '2026-03-04T09:00:00.000Z',
      timezone: 'UTC',
      isRecurring: false,
      organizer: { name: 'Ann', email: 'ann@example.org' },
      invitedAs: 'me@example.org',
      messageId: 'm1',
      messageIds: ['m1'],
      accountId: 'a1',
      accountEmail: 'me@example.org',
      accountName: 'Me',
      eventId: null,
      calendarId: null,
      readOnly: false,
      verified: true,
      conflicts: [{ summary: 'Lunch', start: '2026-03-04T08:30:00.000Z', end: '2026-03-04T09:30:00.000Z' }],
    };
    expect(PendingInvitation.safeParse(inv).success).toBe(true);
  });

  it('validates event write bodies as the old backend does', () => {
    expect(
      CreateEventBody.safeParse({
        calendarId: 'c',
        summary: 'Lunch',
        allDay: false,
        start: '2026-03-04T11:00:00.000Z',
        end: '2026-03-04T12:00:00.000Z',
        timezone: 'Europe/Zurich',
        recurrence: { freq: 'WEEKLY', interval: 1, until: null, count: null },
        attendees: [{ email: 'bob@example.org', name: null }],
        reminderMinutes: 15,
        lang: 'fr',
      }).success,
    ).toBe(true);
    expect(
      UpdateEventBody.safeParse({ scope: 'this', recurrenceId: '2026-03-04', start: 'x', end: 'y' }).success,
    ).toBe(true);
    // An event's own colour: a string (checked against the palette by the route), or null for the calendar's.
    expect(UpdateEventBody.safeParse({ color: '#4b6bff' }).success).toBe(true);
    expect(UpdateEventBody.safeParse({ color: null }).success).toBe(true);
    expect(CreateEventBody.safeParse({ calendarId: 'c', color: 3 }).success).toBe(false);
    // Any scope but `this` means the whole series (old calendar.js 655): not refused.
    expect(UpdateEventBody.safeParse({ scope: 'some' }).success).toBe(true);
    expect(CreateEventBody.safeParse({ calendarId: 'c', recurrence: { freq: 'HOURLY' } }).success).toBe(
      false,
    );
  });

  it('describes the 409 conflict body the front switches on', () => {
    const update = calendarRoutes.find((r) => r.id === 'calendar.updateEvent');
    const body = { error: 'This event changed on the server', code: 'conflict' };
    expect(update?.responses[409]?.safeParse(body).success).toBe(true);
  });

  it('describes the import report and the export of a calendar', () => {
    const imp = calendarRoutes.find((r) => r.id === 'calendar.importIcs');
    const report = {
      dryRun: true,
      total: 3,
      created: 1,
      skipped: 1,
      failed: [{ summary: 'Broken', reason: 'Unreadable start (DTSTART)' }],
      items: [
        {
          uid: 'a@x',
          summary: 'Standup',
          start: '2026-03-04T08:00:00.000Z',
          allDay: false,
          recurring: true,
          duplicate: false,
        },
        {
          uid: 'b@x',
          summary: 'Holiday',
          start: '2026-03-05',
          allDay: true,
          recurring: false,
          duplicate: true,
        },
      ],
    };
    expect(imp?.responses[200]?.safeParse(report).success).toBe(true);
    expect(imp?.body?.safeParse({ ics: 'x'.repeat(5_000_001), dryRun: false }).success).toBe(false);
    expect(imp?.responses[503]?.safeParse({ error: 'off', code: 'caldav_read_only' }).success).toBe(true);
    const exp = calendarRoutes.find((r) => r.id === 'calendar.exportIcs');
    expect(exp?.responses[200]?.safeParse('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n').success).toBe(true);
  });
});

describe('event colours', () => {
  it('has a fixed palette of distinct lowercase #rrggbb colours', () => {
    expect(CALENDAR_COLORS.length).toBeGreaterThanOrEqual(8);
    expect(new Set(CALENDAR_COLORS).size).toBe(CALENDAR_COLORS.length);
    for (const c of CALENDAR_COLORS) expect(c).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('lists the colours an event of a calendar may wear, and an occurrence its own', () => {
    expect(Occurrence.safeParse({ ...occurrence, color: '#4b6bff' }).success).toBe(true);
    const { color: _, ...noColor } = occurrence;
    expect(Occurrence.safeParse(noColor).success).toBe(false);
    expect(Calendar.shape.eventColors.safeParse(['#4b6bff']).success).toBe(true);
    expect(Calendar.shape.eventColors.safeParse(undefined).success).toBe(true);
  });
});
