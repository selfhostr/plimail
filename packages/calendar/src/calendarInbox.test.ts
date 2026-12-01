import { describe, expect, it } from 'vitest';
import { type CalendarCopyRow, invitations, type MailInviteRow, publicInvitation } from './calendarInbox.ts';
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
