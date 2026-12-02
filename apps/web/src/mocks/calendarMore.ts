// The routes asked of Theroxat for the agenda's second round (`screens/calendar/localRoutes.ts`), plus the
// invitation answer, on fixtures: enough to drive the invitation card and the calendar management by hand.
import { route } from '@plimail/client';
import { HttpResponse, http } from 'msw';
import { calRoutes } from '../screens/calendar/localRoutes.ts';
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

export const calendarMoreHandlers = [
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
