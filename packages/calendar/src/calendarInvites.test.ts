import { describe, expect, it } from 'vitest';
import { bindCredentials, CaldavClient } from './caldavClient.ts';
import { CalendarInvites, type InviteStore, type ItipMail, mailLabels, whenText } from './calendarInvites.ts';
import { CalendarCodeError } from './errors.ts';
import { buildEvent } from './icalEvents.ts';
import { fakeTransport, multistatus, response, xml } from './testing/fakeDav.ts';

const CAL = 'https://dav.example.org/cal/ann/work/';
const creds = bindCredentials(CAL, { username: 'ann@example.org', password: 'pw' });

function setup({ schedules = false, addresses = ['ann@example.org'] } = {}) {
  const { transport, seen } = fakeTransport((req) => {
    if (req.method === 'OPTIONS') {
      return new Response(null, {
        headers: { dav: schedules ? '1, calendar-access, calendar-auto-schedule' : '1, calendar-access' },
      });
    }
    if (req.body.includes('current-user-principal')) {
      return xml(
        multistatus(
          response(CAL, '<d:current-user-principal><d:href>/p/ann/</d:href></d:current-user-principal>'),
        ),
      );
    }
    return xml(
      multistatus(
        response(
          '/p/ann/',
          `<cal:calendar-user-address-set>${addresses.map((a) => `<d:href>mailto:${a}</d:href>`).join('')}</cal:calendar-user-address-set>`,
        ),
      ),
    );
  });
  const stored: string[][] = [];
  const store: InviteStore = {
    ownAddresses: async () => [
      { account_id: 'm1', email: 'ann@example.org', name: 'Ann Lee', alias_id: null },
      { account_id: 'm1', email: 'sales@example.org', name: 'Sales', alias_id: 'al1' },
    ],
    caldavIdentities: async () => [
      { username: 'ann.dav@example.org', calendar_addresses: ['Ann@Calendar.example.org'] },
    ],
    setCalendarAddresses: async (_id, a) => {
      stored.push(a);
    },
  };
  const sent: ItipMail[] = [];
  const invites = new CalendarInvites({
    store,
    client: new CaldavClient(transport),
    mailer: {
      sendItip: async (mail) => {
        sent.push(mail);
        return { rejected: mail.to.filter((t) => t.startsWith('bounce')) };
      },
    },
  });
  return { invites, seen, stored, sent };
}

describe('planInvites', () => {
  it('mails invitations itself when the server does not schedule, from the matching account', async () => {
    const { invites, stored } = setup();
    const plan = await invites.planInvites({
      userId: 'u',
      accountId: 'a',
      calendarUrl: CAL,
      username: 'ann@example.org',
      creds,
    });
    expect(plan).toEqual({
      mode: 'mail',
      organizer: { email: 'ann@example.org', name: 'Ann Lee' },
      myEmails: ['ann@example.org', 'sales@example.org', 'ann.dav@example.org', 'ann@calendar.example.org'],
    });
    expect(stored).toEqual([['ann@example.org']]);
  });

  it('leaves invitations to a scheduling server, with an organizer it knows, and probes once an hour', async () => {
    const { invites, seen } = setup({ schedules: true, addresses: ['ann@calendar.example.org'] });
    const plan = await invites.planInvites({
      userId: 'u',
      accountId: 'a',
      calendarUrl: CAL,
      username: 'x',
      creds,
    });
    expect(plan.mode).toBe('server');
    expect(plan.organizer).toEqual({ email: 'ann@calendar.example.org', name: null });
    const probes = seen.length;
    await invites.planInvites({ userId: 'u', accountId: 'a', calendarUrl: CAL, username: 'x', creds });
    expect(seen.length).toBe(probes);
  });

  it('has no organizer when no mail account matches', async () => {
    const { invites } = setup({ addresses: ['nobody@else.org'] });
    const plan = await invites.planInvites({
      userId: 'u',
      accountId: 'a',
      calendarUrl: CAL,
      username: 'login',
      creds,
    });
    expect(plan.organizer).toBeNull();
  });
});

describe('mailItip', () => {
  const event = buildEvent({
    summary: 'Budget $& review',
    location: 'Room 1',
    description: 'Bring numbers',
    start: '2026-12-03T09:00:00.000Z',
    end: '2026-12-03T10:00:00.000Z',
    timezone: 'Europe/Zurich',
    reminderMinutes: 10,
    attendees: [{ email: 'bob@example.net' }, { email: 'bounce@example.net' }],
    organizer: { email: 'ann@example.org', name: 'Ann Lee' },
  }).ical;

  it('mails a REQUEST from the organizer account with the iTIP object and a readable body', async () => {
    const { invites, sent } = setup();
    const result = await invites.mailItip({
      userId: 'u',
      from: 'ann@example.org',
      to: ['Bob@example.net', 'bounce@example.net', 'ann@example.org'],
      method: 'REQUEST',
      ics: event,
      kind: 'invite',
      labels: mailLabels({ invite: 'Einladung: {title}', when: 'Wann' }),
      lang: 'de-CH',
      timeZone: 'Europe/Zurich',
    });
    expect(result).toEqual({ sent: 1, rejected: ['bounce@example.net'] });
    const [mail] = sent;
    expect(mail).toMatchObject({
      accountId: 'm1',
      from: { address: 'ann@example.org', name: 'Ann Lee' },
      to: ['bob@example.net', 'bounce@example.net'],
      // `$&` in a title is written as is, not as a replacement pattern.
      subject: 'Einladung: Budget $& review',
      icalEvent: { method: 'REQUEST', filename: 'invite.ics' },
    });
    expect(mail?.messageId).toMatch(/^<[0-9a-f-]{36}@example\.org>$/);
    // Wording comes from ICU and varies between Node versions: check the parts that matter.
    expect(mail?.text).toMatch(/Wann: Donnerstag, 3\. Dezember 2026\D+10:00 – 11:00 MEZ/);
    expect(mail?.text).toContain('Where: Room 1');
    expect(mail?.text).toContain('Bring numbers');
    expect(mail?.icalEvent.content).toContain('METHOD:REQUEST');
    expect(mail?.icalEvent.content).not.toContain('VALARM');
  });

  it('refuses to send from an address that is not one of the user accounts', async () => {
    const { invites } = setup();
    await expect(
      invites.mailItip({
        userId: 'u',
        from: 'ceo@example.org',
        to: ['bob@example.net'],
        method: 'CANCEL',
        ics: event,
        kind: 'cancel',
        labels: mailLabels(null),
      }),
    ).rejects.toEqual(expect.objectContaining({ code: 'no_sender' }));
    await expect(
      invites.mailItip({
        userId: 'u',
        from: 'ceo@example.org',
        to: ['bob@example.net'],
        method: 'CANCEL',
        ics: event,
        kind: 'cancel',
        labels: mailLabels(null),
      }),
    ).rejects.toBeInstanceOf(CalendarCodeError);
  });

  it('sends nothing when nobody else is left', async () => {
    const { invites, sent } = setup();
    expect(
      await invites.mailItip({
        userId: 'u',
        from: 'ann@example.org',
        to: ['ann@example.org'],
        method: 'REQUEST',
        ics: event,
        kind: 'invite',
        labels: mailLabels({}),
      }),
    ).toEqual({ sent: 0, rejected: [] });
    expect(sent).toEqual([]);
  });
});

describe('labels and dates', () => {
  it('keeps only sane labels', () => {
    const labels = mailLabels({
      invite: 'x'.repeat(201),
      update: 'Bad\r\nBcc: evil',
      cancel: '  ',
      accepted: 'Zugesagt: {title}',
    });
    expect(labels).toMatchObject({
      invite: 'Invitation: {title}',
      update: 'Updated invitation: {title}',
      cancel: 'Cancelled: {title}',
      accepted: 'Zugesagt: {title}',
    });
  });

  it('formats all-day ranges with an inclusive last day, and falls back on a bad zone', () => {
    const range = whenText({ allDay: true, start: '2026-12-24', end: '2026-12-27' }, { lang: 'en-GB' });
    expect(range).toMatch(/^Thursday,? 24 December 2026 – Saturday,? 26 December 2026$/);
    const day = whenText({ allDay: true, start: '2026-12-24', end: '2026-12-25' }, { lang: 'not a locale!' });
    expect(day).toBe('Thursday, December 24, 2026');
    const timed = whenText(
      { allDay: false, start: '2026-12-03T09:00:00.000Z', end: '2026-12-03T10:00:00.000Z' },
      { lang: 'en', timeZone: 'Mars/Base' },
    );
    expect(timed).toMatch(/^Thursday, December 3, 2026\D+9:00\sAM – 10:00\sAM UTC$/);
  });
});
