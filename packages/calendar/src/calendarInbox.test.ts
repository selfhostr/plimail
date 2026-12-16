import { describe, expect, it } from 'vitest';
import {
  type CalendarCopyRow,
  fromOrganizer,
  invitations,
  type MailInviteRow,
  publicInvitation,
  replyingAttendee,
} from './calendarInbox.ts';
import { itipObjects } from './icalEvents.ts';
import { fixture } from './testing/fixtures.ts';

const NOW = Date.parse('2026-11-20T12:00:00Z');
const REQUEST = fixture('outlook-romance.ics');
const UID = '040000008200E00074C5B7101A82E00800000000A0B1C2D3E4F5A60100000000000000001000000012345678';
const ME = ['theo@example.org'];

const mailRow = (over: Partial<MailInviteRow> = {}): MailInviteRow => ({
  message_id: 'a0000000-0000-4000-8000-000000000001',
  ical: REQUEST,
  method: 'REQUEST',
  account_id: 'acc00000-0000-4000-8000-000000000001',
  account_email: 'theo@example.org',
  account_name: 'Work',
  special_use: null,
  date: '2026-11-10T09:16:00Z',
  from_email: 'carla@partner.example.com',
  sender_email: null,
  ...over,
});

const revision = (ics: string, sequence: number) => ics.replace('SEQUENCE:0', `SEQUENCE:${sequence}`);

describe('invitations', () => {
  it('merges the copies of one mailed invitation into one entry', () => {
    const list = invitations({
      mail: [mailRow(), mailRow({ message_id: 'a0000000-0000-4000-8000-000000000002', special_use: null })],
      myEmails: ME,
      nowMs: NOW,
    });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      key: `${UID}\n`,
      uid: UID,
      recurrenceId: null,
      sequence: 0,
      source: 'mail',
      status: 'NEEDS-ACTION',
      answeredAt: null,
      summary: 'Revue trimestrielle',
      location: 'Teams',
      allDay: false,
      start: '2026-12-03T09:00:00.000Z',
      end: '2026-12-03T10:30:00.000Z',
      timezone: 'Romance Standard Time',
      isRecurring: false,
      organizer: { email: 'carla@partner.example.com', name: 'Carla Diaz' },
      invitedAs: 'theo@example.org',
      messageId: 'a0000000-0000-4000-8000-000000000001',
      messageIds: ['a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002'],
      accountId: 'acc00000-0000-4000-8000-000000000001',
      eventId: null,
      calendarId: null,
      readOnly: false,
      verified: true,
    });
    const shown = publicInvitation(list[0] as never);
    expect(shown).not.toHaveProperty('ical');
    expect(shown).not.toHaveProperty('calendarIcal');
  });

  it('ignores a copy in the bin, and drops a meeting a newer CANCEL withdrew', () => {
    expect(invitations({ mail: [mailRow({ special_use: '\\Trash' })], myEmails: ME, nowMs: NOW })).toEqual(
      [],
    );
    const cancel = revision(REQUEST, 1).replace('METHOD:REQUEST', 'METHOD:CANCEL');
    expect(
      invitations({
        mail: [
          mailRow(),
          mailRow({ message_id: 'b0000000-0000-4000-8000-000000000001', ical: cancel, method: 'CANCEL' }),
        ],
        myEmails: ME,
        nowMs: NOW,
      }),
    ).toEqual([]);
  });

  it('shows the recorded answer for the same revision, and asks again for a newer one', () => {
    const replies = [
      { uid: UID, recurrence_id: '', partstat: 'ACCEPTED', sequence: 0, answered_at: '2026-11-11T08:00:00Z' },
    ];
    expect(invitations({ mail: [mailRow()], replies, myEmails: ME, nowMs: NOW })[0]).toMatchObject({
      status: 'ACCEPTED',
      answeredAt: '2026-11-11T08:00:00Z',
    });
    const newer = mailRow({ ical: revision(REQUEST, 1) });
    expect(invitations({ mail: [newer], replies, myEmails: ME, nowMs: NOW })[0]).toMatchObject({
      status: 'NEEDS-ACTION',
      sequence: 1,
    });
  });

  it('leaves out meetings the user organizes, is not invited to, or that are over', () => {
    expect(
      invitations({ mail: [mailRow()], myEmails: [...ME, 'carla@partner.example.com'], nowMs: NOW }),
    ).toEqual([]);
    expect(invitations({ mail: [mailRow()], myEmails: ['someone@else.org'], nowMs: NOW })).toEqual([]);
    expect(
      invitations({ mail: [mailRow()], myEmails: ME, nowMs: Date.parse('2026-12-04T00:00:00Z') }),
    ).toEqual([]);
  });

  it("prefers the calendar's copy at the same revision, and never shows a read-only one", () => {
    const copy: CalendarCopyRow = {
      id: 'e0000000-0000-4000-8000-000000000001',
      calendar_id: 'c0000000-0000-4000-8000-000000000001',
      ical: REQUEST.replace('METHOD:REQUEST\r\n', ''),
      read_only: false,
    };
    const [inv] = invitations({ mail: [mailRow()], calendar: [copy], myEmails: ME, nowMs: NOW });
    expect(inv).toMatchObject({
      source: 'calendar',
      eventId: copy.id,
      calendarId: copy.calendar_id,
      messageIds: ['a0000000-0000-4000-8000-000000000001'],
    });
    expect(invitations({ calendar: [{ ...copy, read_only: true }], myEmails: ME, nowMs: NOW })).toEqual([]);
    // A newer mailed revision wins over the stale calendar copy.
    const [newer] = invitations({
      mail: [mailRow({ ical: revision(REQUEST, 2) })],
      calendar: [copy],
      myEmails: ME,
      nowMs: NOW,
    });
    expect(newer).toMatchObject({ source: 'mail', sequence: 2, eventId: copy.id });
  });

  it('skips objects that do not parse', () => {
    expect(invitations({ mail: [mailRow({ ical: 'garbage' })], myEmails: ME, nowMs: NOW })).toEqual([]);
  });
});

// RFC 5546 3.2 and RFC 6047 3: only the organizer revises or cancels a meeting, an attendee answers
// only for themselves, and a UID already in a calendar is not taken over by someone else's mail.
describe('iMIP sender checks', () => {
  const SPOOF = 'mallory@evil.example';
  const copy: CalendarCopyRow = {
    id: 'e0000000-0000-4000-8000-000000000001',
    calendar_id: 'c0000000-0000-4000-8000-000000000001',
    ical: REQUEST.replace('METHOD:REQUEST\r\n', ''),
    read_only: false,
  };
  const cancel = (seq: number) => revision(REQUEST, seq).replace('METHOD:REQUEST', 'METHOD:CANCEL');
  const spoofed = (over: Partial<MailInviteRow>) =>
    mailRow({ message_id: 'f0000000-0000-4000-8000-000000000001', from_email: SPOOF, ...over });

  it('matches From, Sender or SENT-BY against the ORGANIZER', () => {
    const [ev] = itipObjects(REQUEST).events;
    if (!ev) throw new Error('no event');
    expect(fromOrganizer({ from_email: 'Carla@Partner.example.com' }, ev)).toBe(true);
    expect(fromOrganizer({ from_email: SPOOF, sender_email: 'carla@partner.example.com' }, ev)).toBe(true);
    expect(fromOrganizer({ from_email: SPOOF }, ev)).toBe(false);
    expect(fromOrganizer({}, ev)).toBe(false);
    const delegated = itipObjects(
      REQUEST.replace('ORGANIZER;CN=', 'ORGANIZER;SENT-BY="mailto:assistant@partner.example.com";CN='),
    ).events[0];
    if (!delegated) throw new Error('no event');
    expect(fromOrganizer({ from_email: 'assistant@partner.example.com' }, delegated)).toBe(true);
  });

  it('a CANCEL not from the organizer withdraws nothing', () => {
    const list = invitations({
      mail: [mailRow(), spoofed({ ical: cancel(5), method: 'CANCEL' })],
      myEmails: ME,
      nowMs: NOW,
    });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ verified: true, sequence: 0, messageIds: [mailRow().message_id] });
    // Nor when the only other copy is in the calendar.
    expect(
      invitations({
        mail: [spoofed({ ical: cancel(5), method: 'CANCEL' })],
        calendar: [copy],
        myEmails: ME,
        nowMs: NOW,
      }),
    ).toMatchObject([{ source: 'calendar', eventId: copy.id, verified: true }]);
    // The organizer's own CANCEL still does.
    expect(
      invitations({
        mail: [mailRow(), mailRow({ ical: cancel(1), method: 'CANCEL' })],
        myEmails: ME,
        nowMs: NOW,
      }),
    ).toEqual([]);
  });

  it('a REQUEST not from the organizer never revises the known meeting', () => {
    const moved = revision(REQUEST, 7).replace('20261203T100000', '20261204T100000');
    const [inv] = invitations({
      mail: [mailRow(), spoofed({ ical: moved })],
      calendar: [copy],
      myEmails: ME,
      nowMs: NOW,
    });
    expect(inv).toMatchObject({
      source: 'calendar',
      sequence: 0,
      start: '2026-12-03T09:00:00.000Z',
      verified: true,
    });
    expect(inv?.messageIds).not.toContain('f0000000-0000-4000-8000-000000000001');
    expect(inv?.ical).not.toContain('20261204');
    // Without a calendar copy, the organizer's mail stays the one answered.
    const [fromMail] = invitations({ mail: [mailRow(), spoofed({ ical: moved })], myEmails: ME, nowMs: NOW });
    expect(fromMail).toMatchObject({ source: 'mail', sequence: 0, verified: true });
  });

  it('a mail reusing the UID of an event run by someone else is no revision of it', () => {
    // The user's own meeting, organized by them, and a mail "from" another organizer with its UID.
    const own = {
      ...copy,
      ical: copy.ical
        .replace('mailto:theo@example.org\r\n', 'mailto:zoe@example.org\r\n')
        .replace(/ORGANIZER[^\r\n]*\r\n/, 'ORGANIZER:mailto:theo@example.org\r\n'),
    };
    const hijack = spoofed({ ical: revision(REQUEST, 9), from_email: 'carla@partner.example.com' });
    expect(invitations({ mail: [hijack], calendar: [own], myEmails: ME, nowMs: NOW })).toEqual([]);
    // A plain event of the user with no organizer at all is not taken over either.
    const plain = { ...copy, ical: copy.ical.replace(/ORGANIZER[^\r\n]*\r\n/, '') };
    expect(invitations({ mail: [hijack], calendar: [plain], myEmails: ME, nowMs: NOW })).toEqual([]);
  });

  it('shows an unverified new invitation, flagged, without merging it', () => {
    const list = invitations({ mail: [spoofed({})], myEmails: ME, nowMs: NOW });
    expect(list).toMatchObject([{ source: 'mail', verified: false, eventId: null }]);
    // Once the organizer's own mail arrives, it alone counts.
    const both = invitations({
      mail: [spoofed({ ical: revision(REQUEST, 3) }), mailRow()],
      myEmails: ME,
      nowMs: NOW,
    });
    expect(both).toMatchObject([{ verified: true, sequence: 0, messageIds: [mailRow().message_id] }]);
  });

  it('a REPLY speaks only for the attendee who sent it', () => {
    const reply = REQUEST.replace('METHOD:REQUEST', 'METHOD:REPLY').replace(
      'PARTSTAT=NEEDS-ACTION',
      'PARTSTAT=ACCEPTED',
    );
    const [ev] = itipObjects(reply).events;
    if (!ev) throw new Error('no event');
    expect(replyingAttendee({ from_email: 'theo@example.org' }, ev)).toMatchObject({
      email: 'theo@example.org',
      status: 'ACCEPTED',
    });
    expect(replyingAttendee({ from_email: SPOOF }, ev)).toBeNull();
    const forSomeone = itipObjects(
      reply.replace('PARTSTAT=ACCEPTED', 'PARTSTAT=ACCEPTED;SENT-BY="mailto:delegate@example.org"'),
    ).events[0];
    if (!forSomeone) throw new Error('no event');
    expect(replyingAttendee({ from_email: 'delegate@example.org' }, forSomeone)?.email).toBe(
      'theo@example.org',
    );
  });
});
