// The routes asked of Theroxat for the agenda's second round (`screens/calendar/localRoutes.ts`), plus the
// invitation answer, on fixtures: enough to drive the invitation card and the calendar management by hand.
import { route } from '@plimail/client';
import { HttpResponse, http } from 'msw';
import {
  calRoutes,
  remRoutes,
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

export const calendarMoreHandlers = [
  http.get(at(remRoutes.get.path), ({ params }) => {
    const id = String(params.eventId);
    const own = eventReminders.get(id);
    if (own) return HttpResponse.json({ reminders: own });
    const found = fx.mockupWeekEvents().find((e) => e.eventId === id);
    const minutes = found?.reminderMinutes;
    return HttpResponse.json({
      reminders: typeof minutes === 'number' ? [{ kind: 'relative', minutes }] : [],
    });
  }),
  http.put(at(remRoutes.set.path), async ({ request, params }) => {
    const b = (await request.json()) as { reminders: unknown[] };
    eventReminders.set(String(params.eventId), b.reminders);
    return HttpResponse.json({ ok: true });
  }),
  http.get(at(remRoutes.defaults.path), () =>
    HttpResponse.json({
      defaults: [...reminderDefaults].map(([calendarId, reminders]) => ({ calendarId, reminders })),
    }),
  ),
  http.put(at(remRoutes.setDefaults.path), async ({ request, params }) => {
    const b = (await request.json()) as { reminders: unknown[] };
    reminderDefaults.set(String(params.id), b.reminders);
    return HttpResponse.json({ ok: true });
  }),
  // The browser tests set `__mockDue` to get a reminder that came due a minute ago for an event in ten minutes.
  http.get(at(remRoutes.due.path), () => {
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
    HttpResponse.json({ ok: true, eventId: fx.calendars[0]?.id }),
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
  http.post(at(calRoutes.subscribeIcs.path), async ({ request }) => {
    const b = (await request.json()) as { name?: string; color?: string; url: string };
    return HttpResponse.json({
      ...fx.calendars[0],
      id: '00000000-0000-4000-8000-0000000000aa',
      name: b.name ?? b.url,
      serverName: b.name ?? b.url,
      color: b.color ?? '#4b6bff',
      readOnly: true,
    });
  }),
];
