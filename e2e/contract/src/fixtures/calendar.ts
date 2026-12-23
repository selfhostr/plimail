import { invitationUid } from '../seed.ts';
import { plantCalendar } from './caldav.ts';
import { seeded, stored } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

// The CalDAV server is the Radicale of e2e/legacy. calendar.addAccount plants a calendar there
// (with an event that invites the lab user) and adds it; the other cases work on what it imported.
// Cases that need that account run in the write phase, after syncAccount in the contract order.
const NO_ID = '00000000-0000-4000-8000-000000000000';
const DAY = 86400_000;
const TZ = 'Europe/Zurich';
const range = () => ({
  from: new Date(Date.now() - 30 * DAY).toISOString(),
  to: new Date(Date.now() + 30 * DAY).toISOString(),
  tz: TZ,
});
/** The window the web polls reminders with: from two hours ago to three days ahead. */
const soon = () => ({
  from: new Date(Date.now() - 2 * 3600_000).toISOString(),
  to: new Date(Date.now() + 3 * DAY).toISOString(),
  tz: TZ,
});
const NEW_REMINDERS = 'new route (#49, event reminders): the old backend has none';
const calendarAccount = (ctx: Ctx) => ({ id: stored<string>(ctx, 'calendarAccount') });
const event = (ctx: Ctx) => ({ eventId: stored<string>(ctx, 'event') });

const NEW_TEST = 'new route (test of a saved account): the old backend has none';
const NEW_SHARING = 'new route (#49, calendar sharing): the old backend has none';
const NEW_ICS = 'new route (#49, ICS import and export): the old backend has none';
/** One event, its UID unique to the run. */
const importFile = (ctx: Ctx) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Plimail//Contract//EN',
    'BEGIN:VEVENT',
    `UID:import-${ctx.runId}@contract.plimail.test`,
    'DTSTAMP:20261201T090000Z',
    'DTSTART:20261210T090000Z',
    'DTEND:20261210T100000Z',
    `SUMMARY:Contract import ${ctx.runId}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
const shareEmail = (ctx: Ctx) => `share-${ctx.runId}@example.test`;
const tokenOf = (ctx: Ctx) => {
  const url = stored<string>(ctx, 'calendarPublicUrl');
  return { token: url.slice(url.lastIndexOf('/') + 1) };
};
const NEW_RECURRENCE = 'new route (#49, recurrence): the old backend has none';
const NEW_SUBSCRIPTION = 'new route (calendar subscriptions by URL): the old backend has none';

type Occurrence = { eventId: string; summary: string };

/**
 * The old backend also answers 409 while a sync of the account runs, and addAccount starts one in the
 * background. Waits (bounded) until a manual sync is accepted, so the case below asserts a real answer.
 * Only a 409 is waited out: any other status ends the wait and the case judges it.
 */
async function waitForIdleSync(ctx: Ctx): Promise<void> {
  const path = `/api/calendar/accounts/${stored<string>(ctx, 'calendarAccount')}/sync`;
  const deadline = Date.now() + 60_000;
  while ((await ctx.http.post(path)).status === 409 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** The run's calendar, as the backend lists it. */
async function calendarId(ctx: Ctx): Promise<string> {
  const cached = ctx.store.get('calendar') as string | undefined;
  if (cached) return cached;
  const list = await ctx.http.get('/api/calendar/calendars');
  const calendars = (list.body as { accountId: string; id: string }[] | undefined) ?? [];
  const found = calendars.find((c) => c.accountId === stored<string>(ctx, 'calendarAccount'));
  if (!found) throw new Error(`the added CalDAV account has no calendar (${list.status})`);
  ctx.store.set('calendar', found.id);
  return found.id;
}

/** The planted event, once the backend has imported it. */
async function plantedEvent(ctx: Ctx): Promise<string> {
  const search = await ctx.http.get('/api/calendar/events/search', {
    query: { q: `planted ${ctx.runId}`, tz: TZ },
  });
  const found = ((search.body as { events?: Occurrence[] } | undefined)?.events ?? [])[0];
  if (!found) throw new Error(`the planted event was not imported (${search.status})`);
  return found.eventId;
}

const newEvent = async (ctx: Ctx, what: string) => {
  const start = new Date(Date.now() + 2 * DAY);
  return {
    calendarId: await calendarId(ctx),
    summary: `Contract ${what} ${ctx.runId}`,
    location: 'Lab',
    description: 'made by the contract tests',
    start: start.toISOString(),
    end: new Date(start.getTime() + 3600_000).toISOString(),
    timezone: TZ,
    reminderMinutes: 15,
  };
};

/** Fixtures of the calendar routes, by route id. See e2e/README.md. */
export default defineFixtures({
  'calendar.addAccount': [
    {
      name: 'not CalDAV',
      // Mailpit's web UI: an HTTP server that is not CalDAV, on the lab host as the backend reaches it.
      body: (ctx) => ({
        serverUrl: `http://${ctx.env.mail.host}:8025/`,
        username: ctx.env.caldav.user,
        password: ctx.env.caldav.password,
        name: 'Lab',
      }),
      expectStatus: 400,
    },
    {
      name: 'ok',
      before: plantCalendar,
      body: (ctx) => ({
        serverUrl: ctx.env.caldav.url,
        username: ctx.env.caldav.user,
        password: ctx.env.caldav.password,
        name: `Radicale ${ctx.runId}`,
        intervalMin: 60,
      }),
      after: (ctx, body) => {
        ctx.store.set('calendarAccount', (body as { id: string }).id);
      },
    },
  ],
  // The lab mail account's servers serve no CalDAV over HTTPS.
  'calendar.addAccountFromMail': {
    name: 'no CalDAV next to the lab IMAP',
    body: (ctx) => ({ accountId: ctx.account.id }),
    expectStatus: 400,
  },
  'calendar.updateAccount': [
    { name: 'not found', params: { id: NO_ID }, body: { name: 'x' }, expectStatus: 404 },
    { name: 'ok', params: calendarAccount, body: { name: 'Radicale, renamed', intervalMin: 30 } },
  ],
  'calendar.syncAccount': [
    { name: 'not found', params: { id: NO_ID }, expectStatus: 404 },
    { name: 'ok', params: calendarAccount, before: waitForIdleSync },
  ],
  'calendar.testAccount': [
    { name: 'not found', params: { id: NO_ID }, body: {}, expectStatus: 404, legacySkip: NEW_TEST },
    { name: 'ok', params: calendarAccount, body: {}, legacySkip: NEW_TEST },
  ],
  'calendar.removeAccount': [
    { name: 'not found', params: { id: NO_ID }, expectStatus: 404 },
    { name: 'ok', params: calendarAccount },
  ],
  'calendar.listCalendars': [
    { name: 'before any account' },
    // After addAccount: runs in the write phase, behind it in the contract order.
    { name: 'with the CalDAV account', phase: 'write', query: { all: '1' } },
  ],
  'calendar.updateCalendar': [
    { name: 'not found', params: { id: NO_ID }, body: {}, expectStatus: 404 },
    {
      name: 'ok',
      params: async (ctx) => ({ id: await calendarId(ctx) }),
      body: { color: '#10b981', displayName: 'Contract calendar', visible: true },
    },
  ],
  'calendar.createCalendar': [
    {
      // After addAccount, in the write phase; deleteCalendar removes it again.
      name: 'ok',
      phase: 'write',
      body: (ctx) => ({
        accountId: stored<string>(ctx, 'calendarAccount'),
        name: `Created ${ctx.runId}`,
        color: '#3b82f6',
      }),
      legacySkip: 'new route (#49): the old backend has none',
      after: (ctx, body) => {
        ctx.store.set('createdCalendar', (body as { id: string }).id);
      },
    },
    {
      name: 'blank name',
      phase: 'write',
      body: (ctx) => ({ accountId: stored<string>(ctx, 'calendarAccount'), name: '   ' }),
      invalidInput: true,
      expectStatus: 400,
      legacySkip: 'new route (#49): the old backend has none',
    },
    {
      name: 'not found',
      body: { accountId: NO_ID, name: 'Contract' },
      expectStatus: 404,
      legacySkip: 'new route (#49): the old backend has none',
    },
  ],
  'calendar.deleteCalendar': [
    {
      name: 'created by the run',
      // Write phase: the destroy phase deletes the CalDAV account first, calendars with it.
      phase: 'write',
      params: (ctx) => ({ id: stored<string>(ctx, 'createdCalendar') }),
      legacySkip: 'new route (#49): the old backend has none',
    },
    {
      name: 'not found',
      params: { id: NO_ID },
      expectStatus: 404,
      legacySkip: 'new route (#49): the old backend has none',
    },
  ],
  'calendar.listShares': [
    { name: 'not found', params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW_SHARING },
    {
      name: 'ok',
      phase: 'write',
      params: async (ctx) => ({ id: await calendarId(ctx) }),
      legacySkip: NEW_SHARING,
    },
  ],
  'calendar.addShare': [
    {
      name: 'invalid address',
      phase: 'write',
      params: async (ctx) => ({ id: await calendarId(ctx) }),
      body: { email: 'not-an-address', permission: 'read' },
      expectStatus: 400,
      legacySkip: NEW_SHARING,
    },
    {
      name: 'write access is not available',
      phase: 'write',
      params: async (ctx) => ({ id: await calendarId(ctx) }),
      body: (ctx) => ({ email: shareEmail(ctx), permission: 'write' }),
      expectStatus: 400,
      legacySkip: NEW_SHARING,
    },
    {
      name: 'not found',
      phase: 'write',
      params: { id: NO_ID },
      body: (ctx) => ({ email: shareEmail(ctx), permission: 'read' }),
      expectStatus: 404,
      legacySkip: NEW_SHARING,
    },
    {
      name: 'ok',
      phase: 'write',
      params: async (ctx) => ({ id: await calendarId(ctx) }),
      body: (ctx) => ({ email: shareEmail(ctx), permission: 'read' }),
      after: (ctx, body) => {
        ctx.store.set('calendarShare', (body as { id: string }).id);
      },
      legacySkip: NEW_SHARING,
    },
    {
      name: 'already shared',
      phase: 'write',
      params: async (ctx) => ({ id: await calendarId(ctx) }),
      body: (ctx) => ({ email: shareEmail(ctx), permission: 'read' }),
      expectStatus: 409,
      legacySkip: NEW_SHARING,
    },
  ],
  'calendar.updateShare': [
    {
      name: 'ok',
      phase: 'write',
      params: async (ctx) => ({ id: await calendarId(ctx), shareId: stored<string>(ctx, 'calendarShare') }),
      body: { permission: 'read' },
      legacySkip: NEW_SHARING,
    },
    {
      name: 'write access is not available',
      phase: 'write',
      params: async (ctx) => ({ id: await calendarId(ctx), shareId: stored<string>(ctx, 'calendarShare') }),
      body: { permission: 'write' },
      expectStatus: 400,
      legacySkip: NEW_SHARING,
    },
    {
      name: 'not found',
      phase: 'write',
      params: async (ctx) => ({ id: await calendarId(ctx), shareId: NO_ID }),
      body: { permission: 'read' },
      expectStatus: 404,
      legacySkip: NEW_SHARING,
    },
  ],
  'calendar.removeShare': [
    {
      name: 'not found',
      phase: 'write',
      params: async (ctx) => ({ id: await calendarId(ctx), shareId: NO_ID }),
      expectStatus: 404,
      legacySkip: NEW_SHARING,
    },
    {
      name: 'ok',
      phase: 'write',
      params: async (ctx) => ({ id: await calendarId(ctx), shareId: stored<string>(ctx, 'calendarShare') }),
      legacySkip: NEW_SHARING,
    },
  ],
  'calendar.createPublicLink': [
    { name: 'not found', phase: 'write', params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW_SHARING },
    {
      name: 'ok',
      phase: 'write',
      params: async (ctx) => ({ id: await calendarId(ctx) }),
      after: (ctx, body) => {
        ctx.store.set('calendarPublicUrl', (body as { url: string }).url);
      },
      legacySkip: NEW_SHARING,
    },
  ],
  'calendar.publicFeed': [
    {
      name: 'ok, without a session',
      phase: 'write',
      anonymous: true,
      params: tokenOf,
      legacySkip: NEW_SHARING,
    },
    {
      name: 'unknown token',
      phase: 'write',
      anonymous: true,
      params: { token: 'A'.repeat(43) },
      expectStatus: 404,
      legacySkip: NEW_SHARING,
    },
  ],
  'calendar.revokePublicLink': [
    { name: 'not found', phase: 'write', params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW_SHARING },
    {
      name: 'ok',
      phase: 'write',
      params: async (ctx) => ({ id: await calendarId(ctx) }),
      legacySkip: NEW_SHARING,
    },
  ],
  'calendar.answerShare': [
    {
      name: 'not found',
      params: { id: NO_ID },
      body: { accept: true },
      expectStatus: 404,
      legacySkip: NEW_SHARING,
    },
  ],
  'calendar.leaveShare': [
    { name: 'not found', phase: 'write', params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW_SHARING },
  ],
  'calendar.shareTargets': [
    { name: 'no match', query: (ctx) => ({ q: `zz-${ctx.runId}` }), legacySkip: NEW_SHARING },
    { name: 'too short', query: { q: 'a' }, expectStatus: 400, legacySkip: NEW_SHARING },
  ],
  'calendar.listEvents': [
    { name: 'before any account', query: range },
    { name: 'with events', phase: 'write', query: range },
  ],
  'calendar.searchEvents': [
    { name: 'before any account', query: { q: 'contract', tz: TZ } },
    { name: 'with events', phase: 'write', query: (ctx) => ({ q: ctx.runId, tz: TZ }) },
  ],
  'calendar.createEvent': [
    {
      name: 'not found',
      body: {
        calendarId: NO_ID,
        summary: 'x',
        start: new Date().toISOString(),
        end: new Date().toISOString(),
      },
      expectStatus: 404,
    },
    {
      name: 'ends before it starts',
      phase: 'write',
      body: async (ctx) => {
        const event = await newEvent(ctx, 'backwards');
        return { ...event, end: new Date(Date.parse(event.start) - 3600_000).toISOString() };
      },
      invalidInput: true,
      expectStatus: 400,
    },
    {
      name: 'ok',
      body: (ctx) => newEvent(ctx, 'event'),
      after: (ctx, body) => {
        ctx.store.set('event', (body as { eventId: string }).eventId);
      },
    },
    {
      name: 'weekly, with an attendee',
      body: async (ctx) => ({
        ...(await newEvent(ctx, 'weekly')),
        recurrence: { freq: 'WEEKLY', interval: 1, count: 4 },
        // The invitation goes out through the lab account's SMTP, the lab's Mailpit.
        attendees: [{ email: `guest.${ctx.runId}@contract.plimail.test`, name: 'Guest' }],
      }),
    },
  ],
  'calendar.recurrenceSupport': { legacySkip: NEW_RECURRENCE },
  'calendar.getEventRecurrence': [
    { name: 'not found', params: { eventId: NO_ID }, expectStatus: 404, legacySkip: NEW_RECURRENCE },
    { name: 'ok', phase: 'write', params: event, legacySkip: NEW_RECURRENCE },
  ],
  'calendar.setEventRecurrence': [
    {
      name: 'not found',
      phase: 'write',
      params: { eventId: NO_ID },
      body: { rule: null },
      expectStatus: 404,
      legacySkip: NEW_RECURRENCE,
    },
    {
      name: 'a rank no month always has',
      phase: 'write',
      params: event,
      body: { rule: { freq: 'MONTHLY', interval: 1, byDay: [{ n: 5, day: 'TH' }] } },
      expectStatus: 400,
      legacySkip: NEW_RECURRENCE,
    },
    {
      name: 'this and the following is not written',
      phase: 'write',
      params: event,
      body: { rule: null, scope: 'following', recurrenceId: '2099-01-01T09:00:00Z' },
      expectStatus: 400,
      legacySkip: NEW_RECURRENCE,
    },
    {
      name: 'an event with guests',
      phase: 'write',
      params: async (ctx) => ({ eventId: await plantedEvent(ctx) }),
      body: { rule: { freq: 'DAILY', interval: 1 } },
      expectStatus: 409,
      legacySkip: NEW_RECURRENCE,
    },
    {
      name: 'ok',
      phase: 'write',
      params: event,
      body: {
        rule: {
          freq: 'WEEKLY',
          interval: 1,
          byDay: [
            { n: null, day: 'MO' },
            { n: null, day: 'WE' },
          ],
          count: 4,
        },
      },
      legacySkip: NEW_RECURRENCE,
    },
  ],
  'calendar.dueReminders': [
    { name: 'before any account', query: soon, legacySkip: NEW_REMINDERS },
    {
      name: 'range too large',
      query: { from: new Date(0).toISOString(), to: new Date().toISOString() },
      expectStatus: 400,
      legacySkip: NEW_REMINDERS,
    },
    {
      // createEvent comes first in the contract order: its events start in two days with a 15 minute reminder.
      name: 'with the events of the run',
      phase: 'write',
      query: soon,
      after: (ctx, body) => {
        const reminders = (body as { reminders: { summary: string }[] }).reminders;
        if (!reminders.some((r) => r.summary.includes(ctx.runId)))
          throw new Error(`no reminder of the run's events: ${JSON.stringify(reminders)}`);
      },
      legacySkip: NEW_REMINDERS,
    },
  ],
  'calendar.getEventReminders': [
    { name: 'not found', params: { eventId: NO_ID }, expectStatus: 404, legacySkip: NEW_REMINDERS },
    {
      // createEvent's event (write phase) has a 15 minute reminder.
      name: 'ok',
      phase: 'write',
      params: event,
      after: (_ctx, body) => {
        const reminders = (body as { reminders: { kind: string; minutes?: number }[] }).reminders;
        if (!reminders.some((r) => r.kind === 'relative' && r.minutes === 15))
          throw new Error(`the 15 minute reminder is missing: ${JSON.stringify(reminders)}`);
      },
      legacySkip: NEW_REMINDERS,
    },
  ],
  'calendar.setEventReminders': [
    {
      name: 'not found',
      params: { eventId: NO_ID },
      body: { reminders: [] },
      expectStatus: 404,
      legacySkip: NEW_REMINDERS,
    },
    {
      name: 'more than five',
      params: event,
      body: { reminders: [0, 5, 10, 15, 30, 60].map((minutes) => ({ kind: 'relative', minutes })) },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW_REMINDERS,
    },
    {
      name: 'ok',
      params: event,
      body: () => ({
        reminders: [
          { kind: 'relative', minutes: 15 },
          { kind: 'relative', minutes: 1440 },
          { kind: 'absolute', at: new Date(Date.now() + DAY).toISOString() },
        ],
      }),
      legacySkip: NEW_REMINDERS,
    },
  ],
  'calendar.listReminderDefaults': [{ name: 'ok', legacySkip: NEW_REMINDERS }],
  'calendar.setReminderDefaults': [
    {
      name: 'not found',
      params: { id: NO_ID },
      body: { reminders: [] },
      expectStatus: 404,
      legacySkip: NEW_REMINDERS,
    },
    {
      name: 'absolute',
      params: async (ctx) => ({ id: await calendarId(ctx) }),
      body: { reminders: [{ kind: 'absolute', at: '2099-03-01T08:00:00.000Z' }] },
      expectStatus: 400,
      legacySkip: NEW_REMINDERS,
    },
    {
      name: 'ok',
      params: async (ctx) => ({ id: await calendarId(ctx) }),
      body: { reminders: [{ kind: 'relative', minutes: 10 }] },
      legacySkip: NEW_REMINDERS,
    },
  ],
  'calendar.updateEvent': [
    { name: 'not found', params: { eventId: NO_ID }, body: { summary: 'x' }, expectStatus: 404 },
    {
      name: 'ok',
      params: event,
      body: (ctx) => ({ summary: `Contract event ${ctx.runId}, moved`, timezone: TZ }),
    },
  ],
  'calendar.deleteEvent': [
    { name: 'not found', params: { eventId: NO_ID }, expectStatus: 404 },
    // In the write phase: removeAccount comes first in the destroy phase and takes the events with it.
    { name: 'ok', phase: 'write', params: event },
  ],
  'calendar.replyEvent': [
    { name: 'not found', params: { eventId: NO_ID }, body: { status: 'ACCEPTED' }, expectStatus: 404 },
    // The old router rejected a malformed :eventId with its generic 404 before it read the body.
    {
      name: 'malformed id',
      params: { eventId: 'not-an-id' },
      body: { status: 'ACCEPTED' },
      expectStatus: 404,
    },
    {
      name: 'invalid answer',
      params: async (ctx) => ({ eventId: await plantedEvent(ctx) }),
      body: { status: 'MAYBE' },
      invalidInput: true,
      expectStatus: 400,
    },
    {
      name: 'planted invitation',
      params: async (ctx) => ({ eventId: await plantedEvent(ctx) }),
      body: { status: 'TENTATIVE', timezone: TZ },
    },
  ],
  'calendar.getMessageInvitation': [
    {
      name: 'invitation mail',
      params: async (ctx) => ({ id: (await seeded(ctx, 'invitation')).id }),
      legacySkip: 'new route (#49): the old backend has none',
    },
    {
      name: 'not found',
      params: { id: NO_ID },
      expectStatus: 404,
      legacySkip: 'new route (#49): the old backend has none',
    },
  ],
  'calendar.addInvitation': [
    {
      name: 'blank uid',
      body: { uid: '' },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: 'new route (#49): the old backend has none',
    },
    {
      // Runs before the reply below (contract order): the invitation goes into the calendar and stays open.
      name: 'mail invitation',
      phase: 'write',
      body: async (ctx) => ({ uid: invitationUid(ctx.runId), calendarId: await calendarId(ctx) }),
      legacySkip: 'new route (#49): the old backend has none',
    },
    {
      name: 'gone',
      body: { uid: 'missing@contract.plimail.test' },
      expectStatus: 404,
      legacySkip: 'new route (#49): the old backend has none',
    },
  ],
  'calendar.replyInvitation': [
    {
      name: 'gone',
      body: { uid: 'missing@contract.plimail.test', status: 'ACCEPTED' },
      expectStatus: 404,
    },
    {
      name: 'mail invitation',
      body: async (ctx) => ({
        uid: invitationUid(ctx.runId),
        status: 'ACCEPTED',
        calendarId: await calendarId(ctx),
        timezone: TZ,
      }),
    },
  ],
  'calendar.importIcs': [
    {
      name: 'not found',
      params: { id: NO_ID },
      body: { ics: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n', dryRun: true },
      expectStatus: 404,
      legacySkip: NEW_ICS,
    },
    {
      name: 'not an iCalendar file',
      phase: 'write',
      params: async (ctx) => ({ id: await calendarId(ctx) }),
      body: { ics: 'BEGIN:VCARD\r\nEND:VCARD\r\n', dryRun: true },
      expectStatus: 400,
      legacySkip: NEW_ICS,
    },
    {
      // A dry run reads the file and writes nothing to the lab Radicale.
      name: 'dry run',
      phase: 'write',
      params: async (ctx) => ({ id: await calendarId(ctx) }),
      body: (ctx) => ({ ics: importFile(ctx), dryRun: true }),
      legacySkip: NEW_ICS,
    },
  ],
  'calendar.exportIcs': [
    { name: 'not found', params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW_ICS },
    {
      // After addAccount: runs in the write phase, behind it in the contract order.
      name: 'ok',
      phase: 'write',
      params: async (ctx) => ({ id: await calendarId(ctx) }),
      legacySkip: NEW_ICS,
    },
  ],
  'calendar.subscribeIcs': [
    {
      // Refused before any connection: the contract run reaches no outside network.
      name: 'private address',
      body: { url: 'https://127.0.0.1/feed.ics' },
      expectStatus: 400,
      legacySkip: NEW_SUBSCRIPTION,
    },
  ],
});
