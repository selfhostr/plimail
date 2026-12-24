// The agenda's second round (the routes of `screens/calendar/localRoutes.ts`), plus the
// invitation answer, on fixtures: enough to drive the invitation card and the calendar management by hand.
import { route } from '@plimail/client';
import { HttpResponse, http } from 'msw';
import {
  calRoutes,
  icsRoute,
  recRoutes,
  type SharedWithMeT,
  type ShareT,
  shRoutes,
} from '../screens/calendar/localRoutes.ts';
import * as fx from './fixtures.ts';

function sampleInvitation(method: 'REQUEST' | 'CANCEL' | 'REPLY') {
  const start = new Date('2026-12-03T14:00:00+01:00');
  return {
    key: 'k',
    uid: 'uid-sprint',
    recurrenceId: null,
    sequence: 1,
    source: 'mail' as const,
    status: 'NEEDS-ACTION' as const,
    answeredAt: null,
    summary: 'Revue de sprint',
    location: 'Salle Léman',
    description: null,
    allDay: false,
    start: start.toISOString(),
    end: new Date(start.getTime() + 3_600_000).toISOString(),
    timezone: 'Europe/Zurich',
    isRecurring: false,
    organizer: { name: 'Sophie Martin', email: 'sophie@example.org' },
    invitedAs: 'noe@example.org',
    messageId: null,
    messageIds: [],
    accountId: null,
    accountEmail: null,
    accountName: null,
    eventId: null,
    calendarId: null,
    readOnly: false,
    verified: true,
    conflicts: [
      {
        summary: 'Dentiste',
        start: new Date('2026-12-03T14:30:00+01:00').toISOString(),
        end: new Date('2026-12-03T15:30:00+01:00').toISOString(),
      },
    ],
    method,
    updated: method === 'REQUEST',
    previousStart: method === 'REQUEST' ? new Date('2026-12-03T10:00:00+01:00').toISOString() : null,
    replier: null,
  };
}

const at = (path: string) => `*${path}`;

/** The sharing state of the mock server: one account of the instance, one invitation by address, no link. */
let shares: ShareT[] = [
  {
    id: 's1',
    kind: 'user' as const,
    email: 'sophie@example.org',
    name: 'Sophie Martin',
    permission: 'write' as const,
    status: 'active' as const,
  },
  {
    id: 's2',
    kind: 'email' as const,
    email: 'ami@example.com',
    name: null,
    permission: 'read' as const,
    status: 'pending' as const,
  },
];
let publicLink: { url: string; createdAt: string } | null = null;
let sharedWithMe: SharedWithMeT[] = [
  {
    id: 'w1',
    calendarId: 'c-w1',
    name: 'Équipe selfhostr',
    color: '#a36bff',
    ownerName: 'Marc Dubois',
    ownerEmail: 'marc@example.org',
    permission: 'read' as const,
    status: 'active' as const,
  },
  {
    id: 'w2',
    calendarId: 'c-w2',
    name: 'Vacances',
    color: '#2cc4d6',
    ownerName: null,
    ownerEmail: 'lea@example.org',
    permission: 'write' as const,
    status: 'pending' as const,
  },
];
export function resetShares() {
  shares = shares.slice(0, 2);
  publicLink = null;
}

/** Reminders the mock server holds beyond what the fixtures carry, by event id, and the defaults by calendar. */
const eventReminders = new Map<string, unknown[]>();
const reminderDefaults = new Map<string, unknown[]>();

/** The recurrence the mock server holds beyond the fixtures, by event id: the rule and the exceptions of a series. */
export const seriesState = new Map<string, { rule: unknown; exceptions: unknown[] }>();

/** The UIDs the mock server already holds (from imports), per calendar: a second import of the same file finds them. */
const importedUids = new Map<string, Set<string>>();

function readEvents(ics: string) {
  const out: { uid: string; summary: string; start: string; allDay: boolean; recurring: boolean }[] = [];
  for (const block of ics.split(/BEGIN:VEVENT/i).slice(1)) {
    const field = (name: string) =>
      new RegExp(`^${name}[^:\\r\\n]*:(.*)$`, 'im').exec(block)?.[1]?.trim() ?? '';
    const dtstart = /^DTSTART([^:\r\n]*):(.*)$/im.exec(block);
    const raw = dtstart?.[2]?.trim() ?? '';
    const allDay = /VALUE=DATE(?!-)/i.test(dtstart?.[1] ?? '') || /^\d{8}$/.test(raw);
    const start = allDay
      ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`
      : `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}T${raw.slice(9, 11)}:${raw.slice(11, 13)}:00.000Z`;
    out.push({
      uid: field('UID') || `no-uid-${out.length}`,
      summary: field('SUMMARY'),
      start,
      allDay,
      recurring: /^RRULE:/im.test(block),
    });
  }
  return out;
}

export const calendarMoreHandlers = [
  http.post(at(icsRoute.import.path), async ({ request, params }) => {
    const b = (await request.json()) as { ics: string; dryRun: boolean };
    const id = String(params.id);
    const known = importedUids.get(id) ?? new Set<string>();
    const events = readEvents(b.ics);
    const items = events
      .slice(0, 50)
      .map((e) => ({ ...e, duplicate: known.has(e.uid) || e.uid.startsWith('dup') }));
    const fresh = events.filter((e) => !(known.has(e.uid) || e.uid.startsWith('dup')));
    if (!b.dryRun) for (const e of fresh) known.add(e.uid);
    importedUids.set(id, known);
    return HttpResponse.json({
      dryRun: b.dryRun,
      total: events.length,
      created: fresh.length,
      skipped: events.length - fresh.length,
      failed: [],
      items,
    });
  }),
  http.get(
    at(icsRoute.export.path),
    () =>
      new HttpResponse('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n', {
        headers: {
          'Content-Type': 'text/calendar',
          'Content-Disposition': 'attachment; filename="agenda.ics"',
        },
      }),
  ),
  // The mock server can do everything the screens offer: weekdays, "the second Thursday", "this and the following".
  http.get(at(recRoutes.support.path), () =>
    HttpResponse.json({ rules: true, following: true, exceptions: true }),
  ),
  // The browser tests set `__mockSeries`: Dentiste becomes a weekly series, its 3 December moved from 10:00 and its
  // 10 December cancelled.
  http.get(at(route('calendar.listEvents').path), ({ request }) => {
    if (!(globalThis as { __mockSeries?: boolean }).__mockSeries) return undefined;
    const q = new URL(request.url).searchParams;
    const from = new Date(q.get('from') ?? '');
    const to = new Date(q.get('to') ?? '');
    const events = fx
      .mockupWeekEvents()
      .filter((e) => new Date(e.start) < to && new Date(e.end) > from)
      .map((e) =>
        e.summary === 'Dentiste'
          ? {
              ...e,
              isRecurring: true,
              timezone: 'Europe/Zurich',
              recurrenceId: '2026-12-03T10:00:00',
              recurrence: { freq: 'WEEKLY' as const, interval: 1, until: null, count: null },
            }
          : e,
      );
    return HttpResponse.json({ events });
  }),
  http.get(at(recRoutes.get.path), ({ params }) => {
    const known = seriesState.get(String(params.eventId));
    if (known) return HttpResponse.json(known);
    if (!(globalThis as { __mockSeries?: boolean }).__mockSeries)
      return HttpResponse.json({ rule: null, exceptions: [] });
    return HttpResponse.json({
      rule: null,
      exceptions: [
        {
          recurrenceId: '2026-12-10T14:30:00',
          kind: 'cancelled',
          summary: 'Dentiste',
          start: '2026-12-10T13:30:00.000Z',
          end: '2026-12-10T14:30:00.000Z',
          allDay: false,
          newStart: null,
        },
      ],
    });
  }),
  http.put(at(recRoutes.set.path), async ({ request, params }) => {
    const b = (await request.json()) as { rule: unknown };
    seriesState.set(String(params.eventId), { rule: b.rule, exceptions: [] });
    return HttpResponse.json({ ok: true });
  }),
  http.get(at(route('calendar.getEventReminders').path), ({ params }) => {
    const id = String(params.eventId);
    const own = eventReminders.get(id);
    if (own) return HttpResponse.json({ reminders: own });
    const found = fx.mockupWeekEvents().find((e) => e.eventId === id);
    const minutes = found?.reminderMinutes;
    return HttpResponse.json({
      reminders: typeof minutes === 'number' ? [{ kind: 'relative', minutes }] : [],
    });
  }),
  http.put(at(route('calendar.setEventReminders').path), async ({ request, params }) => {
    const b = (await request.json()) as { reminders: unknown[] };
    eventReminders.set(String(params.eventId), b.reminders);
    return HttpResponse.json({ ok: true });
  }),
  http.get(at(route('calendar.listReminderDefaults').path), () =>
    HttpResponse.json({
      defaults: [...reminderDefaults].map(([calendarId, reminders]) => ({ calendarId, reminders })),
    }),
  ),
  http.put(at(route('calendar.setReminderDefaults').path), async ({ request, params }) => {
    const b = (await request.json()) as { reminders: unknown[] };
    reminderDefaults.set(String(params.id), b.reminders);
    return HttpResponse.json({ ok: true });
  }),
  // The browser tests set `__mockDue` to get a reminder that came due a minute ago for an event in ten minutes.
  http.get(at(route('calendar.dueReminders').path), () => {
    if (!(globalThis as { __mockDue?: boolean }).__mockDue) return HttpResponse.json({ reminders: [] });
    const start = new Date(Date.now() + 10 * 60_000);
    return HttpResponse.json({
      reminders: [
        {
          key: 'due-1',
          eventId: '00000000-0000-4000-8000-0000000d0e01',
          calendarId: fx.calendars[0]?.id,
          recurrenceId: null,
          summary: 'Point shadow run',
          location: 'Visio',
          allDay: false,
          start: start.toISOString(),
          end: new Date(start.getTime() + 3_600_000).toISOString(),
          at: new Date(Date.now() - 60_000).toISOString(),
        },
      ],
    });
  }),
  http.get(at(shRoutes.list.path), () => HttpResponse.json({ shares, publicLink })),
  http.post(at(shRoutes.add.path), async ({ request }) => {
    const b = (await request.json()) as { email: string; permission: 'read' | 'write' };
    const share = {
      id: `s${Date.now()}`,
      kind: 'email' as const,
      email: b.email,
      name: null,
      permission: b.permission,
      status: 'pending' as const,
    };
    shares = [...shares, share];
    return HttpResponse.json(share);
  }),
  http.patch(at(shRoutes.update.path), async ({ request, params }) => {
    const b = (await request.json()) as { permission: 'read' | 'write' };
    shares = shares.map((s) => (s.id === params.shareId ? { ...s, permission: b.permission } : s));
    return HttpResponse.json(shares.find((s) => s.id === params.shareId));
  }),
  http.delete(at(shRoutes.remove.path), ({ params }) => {
    shares = shares.filter((s) => s.id !== params.shareId);
    return HttpResponse.json({ ok: true });
  }),
  http.put(at(shRoutes.createLink.path), () => {
    publicLink = {
      url: 'https://mail.example.org/ics/9f3c2a7b41d84e0c.ics',
      createdAt: '2026-12-03T09:00:00.000Z',
    };
    return HttpResponse.json(publicLink);
  }),
  http.delete(at(shRoutes.revokeLink.path), () => {
    publicLink = null;
    return HttpResponse.json({ ok: true });
  }),
  // The browser tests set `__mockShared` to see the calendars shared with the user.
  http.get(at(shRoutes.sharedWithMe.path), () =>
    HttpResponse.json({
      calendars: (globalThis as { __mockShared?: boolean }).__mockShared ? sharedWithMe : [],
    }),
  ),
  http.post(at(shRoutes.answer.path), async ({ request, params }) => {
    const b = (await request.json()) as { accept: boolean };
    sharedWithMe = b.accept
      ? sharedWithMe.map((c) => (c.id === params.id ? { ...c, status: 'active' as const } : c))
      : sharedWithMe.filter((c) => c.id !== params.id);
    return HttpResponse.json({ ok: true });
  }),
  http.delete(at(shRoutes.leave.path), ({ params }) => {
    sharedWithMe = sharedWithMe.filter((c) => c.id !== params.id);
    return HttpResponse.json({ ok: true });
  }),
  http.get(at(shRoutes.targets.path), ({ request }) => {
    const q = (new URL(request.url).searchParams.get('q') ?? '').toLowerCase();
    return HttpResponse.json({
      users: [
        { name: 'Marc Dubois', email: 'marc@example.org' },
        { name: 'Léa Rochat', email: 'lea@example.org' },
      ].filter((u) => u.name.toLowerCase().includes(q) || u.email.includes(q)),
    });
  }),
  // The browser tests set `__mockInvitation` (the iMIP method) to get a card on the open mail.
  http.get(at(calRoutes.messageInvitation.path), () => {
    const method = (globalThis as { __mockInvitation?: 'REQUEST' | 'CANCEL' | 'REPLY' }).__mockInvitation;
    return HttpResponse.json({ invitation: method ? sampleInvitation(method) : null });
  }),
  http.post(at(route('calendar.replyInvitation').path), () => HttpResponse.json({ ok: true })),
  http.post(at(calRoutes.addInvitation.path), () =>
    HttpResponse.json({ ok: true, eventId: fx.id(90), calendarId: fx.calendars[0]?.id }),
  ),
  http.post(at(calRoutes.createCalendar.path), async ({ request }) => {
    const b = (await request.json()) as { name: string; color?: string; accountId: string };
    return HttpResponse.json({
      ...fx.calendars[0],
      id: `00000000-0000-4000-8000-${String(Date.now()).padStart(12, '0')}`,
      accountId: b.accountId,
      name: b.name,
      serverName: b.name,
      color: b.color ?? '#4b6bff',
    });
  }),
  http.delete(at(calRoutes.deleteCalendar.path), () => HttpResponse.json({ ok: true })),
  http.post(at(route('calendar.subscribeIcs').path), async ({ request }) => {
    const b = (await request.json()) as { name?: string; color?: string; url: string };
    const id = '00000000-0000-4000-8000-0000000000aa';
    const host = new URL(b.url).hostname;
    return HttpResponse.json({
      ...fx.calendars[0],
      id,
      accountId: id,
      accountName: host,
      name: b.name ?? host,
      serverName: host,
      displayName: b.name ?? null,
      color: b.color ?? '#6366f1',
      readOnly: true,
      subscription: { host, lastRefreshAt: new Date().toISOString(), lastError: null, nextRefreshAt: null },
    });
  }),
];
