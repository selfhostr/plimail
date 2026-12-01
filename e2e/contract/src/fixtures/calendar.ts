import { defineFixtures } from './types.ts';

// The lab has no CalDAV server, so the success path of the calendar writes cannot run yet: these
// cases check the documented errors on ids that do not exist. Success cases need a CalDAV server
// in lab/ (see e2e/README.md).
const NO_ID = '00000000-0000-4000-8000-000000000000';
const notFound = { name: 'not found', expectStatus: 404 } as const;
const now = Date.now();

/** Fixtures of the calendar routes, by route id. See e2e/README.md. */
export default defineFixtures({
  'calendar.listEvents': {
    query: {
      from: new Date(now - 30 * 86400_000).toISOString(),
      to: new Date(now + 30 * 86400_000).toISOString(),
      tz: 'Europe/Zurich',
    },
  },
  'calendar.searchEvents': { query: { q: 'contract', tz: 'Europe/Zurich' } },
  'calendar.addAccount': {
    name: 'unreachable server',
    // Mailpit's web UI: an HTTP server that is not CalDAV.
    body: { serverUrl: 'http://host.docker.internal:8025/', username: 'u5', password: 'test', name: 'Lab' },
    expectStatus: 400,
  },
  'calendar.addAccountFromMail': {
    name: 'no CalDAV next to the lab IMAP',
    body: (ctx) => ({ accountId: ctx.account.id }),
    expectStatus: 400,
  },
  'calendar.updateAccount': { ...notFound, params: { id: NO_ID }, body: { name: 'x' } },
  'calendar.syncAccount': { ...notFound, params: { id: NO_ID } },
  'calendar.removeAccount': { ...notFound, params: { id: NO_ID } },
  'calendar.updateCalendar': { ...notFound, params: { id: NO_ID }, body: {} },
  'calendar.createEvent': {
    ...notFound,
    body: {
      calendarId: NO_ID,
      summary: 'x',
      start: new Date(now).toISOString(),
      end: new Date(now + 3600_000).toISOString(),
    },
  },
  'calendar.updateEvent': { ...notFound, params: { eventId: NO_ID }, body: { summary: 'x' } },
  'calendar.deleteEvent': { ...notFound, params: { eventId: NO_ID } },
  'calendar.replyEvent': { ...notFound, params: { eventId: NO_ID }, body: { status: 'ACCEPTED' } },
  'calendar.replyInvitation': {
    ...notFound,
    body: { uid: `missing-${now}@contract.plimail.test`, status: 'ACCEPTED' },
  },
});
