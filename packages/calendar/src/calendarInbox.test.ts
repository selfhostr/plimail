import { describe, expect, it } from 'vitest';
import {
  type CalendarCopyRow,
  fromOrganizer,
  type InvitationSources,
  invitationOf,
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
  sender_verified: null,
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
  const sentBy = (ics: string) => ics.replace('ORGANIZER;CN=', `ORGANIZER;SENT-BY="mailto:${SPOOF}";CN=`);
  const spoofed = (over: Partial<MailInviteRow>) =>
    mailRow({ message_id: 'f0000000-0000-4000-8000-000000000001', from_email: SPOOF, ...over });

  it('takes the From that is the ORGANIZER, never the Sender or SENT-BY the mail brings', () => {
    const [ev] = itipObjects(REQUEST).events;
    if (!ev) throw new Error('no event');
    const carla = 'Carla@Partner.example.com';
    expect(fromOrganizer({ from_email: carla }, ev)).toBe(true);
    expect(fromOrganizer({ from_email: carla, sender_verified: true }, ev)).toBe(true);
    // The server that received the mail reports a failure, or says nothing (or did before it was kept).
    expect(fromOrganizer({ from_email: carla, sender_verified: false, sender_failed: true }, ev)).toBe(false);
    expect(fromOrganizer({ from_email: carla, sender_verified: false, sender_failed: false }, ev)).toBe(true);
    expect(fromOrganizer({ from_email: carla, sender_verified: false, sender_failed: null }, ev)).toBe(true);
    expect(fromOrganizer({ from_email: SPOOF, sender_email: carla } as never, ev)).toBe(false);
    expect(fromOrganizer({ from_email: SPOOF, sender_verified: true }, ev)).toBe(false);
    expect(fromOrganizer({}, ev)).toBe(false);
    expect(fromOrganizer({ from_email: '' }, { organizer: { email: '', name: null } })).toBe(false);
    const [delegated] = itipObjects(sentBy(REQUEST)).events;
    if (!delegated) throw new Error('no event');
    expect(fromOrganizer({ from_email: SPOOF, sender_verified: true }, delegated)).toBe(false);
  });

  it('a mail that names itself SENT-BY neither replaces nor hides the known meeting', () => {
    const moved = sentBy(revision(REQUEST, 7)).replaceAll('20261203T1', '20261204T1');
    const update = spoofed({ ical: moved, sender_verified: true });
    const withdraw = spoofed({ ical: sentBy(cancel(7)), method: 'CANCEL', sender_verified: true });
    for (const calendar of [[], [copy]]) {
      const list = invitations({ mail: [mailRow(), update, withdraw], calendar, myEmails: ME, nowMs: NOW });
      expect(list).toMatchObject([{ sequence: 0, start: '2026-12-03T09:00:00.000Z', verified: true }]);
      expect(list[0]?.messageIds).toEqual([mailRow().message_id]);
    }
    // Nor does a mail that forges the From, as the receiving server says.
    const forged = mailRow({ message_id: 'f1', ical: cancel(7), method: 'CANCEL', sender_failed: true });
    expect(invitations({ mail: [mailRow(), forged], myEmails: ME, nowMs: NOW })).toHaveLength(1);
  });

  it('a mail in Junk neither lists, changes nor withdraws a meeting; one in the bin still does', () => {
    const forged = (over: Partial<MailInviteRow>) => mailRow({ message_id: 'j1', ...over });
    const change = { ical: revision(REQUEST, 7) };
    const withdraw = { ical: cancel(7), method: 'CANCEL' };
    for (const where of [{ special_use: '\\Junk' }, { special_use: null, junk: true }]) {
      for (const what of [change, withdraw]) {
        const list = invitations({
          mail: [mailRow(), forged({ ...what, ...where })],
          myEmails: ME,
          nowMs: NOW,
        });
        expect(list).toMatchObject([{ sequence: 0, messageIds: [mailRow().message_id] }]);
      }
      // Arrived first, it does not decide who organizes the meeting either.
      const early = { date: '2026-11-01T09:00:00Z', from_email: SPOOF, ...where };
      const own = REQUEST.replaceAll('carla@partner.example.com', SPOOF);
      const list = invitations({
        mail: [forged({ ...early, ical: own }), mailRow()],
        myEmails: ME,
        nowMs: NOW,
      });
      expect(list).toMatchObject([{ organizer: { email: 'carla@partner.example.com' } }]);
      expect(invitations({ mail: [forged(where)], myEmails: ME, nowMs: NOW })).toEqual([]);
    }
    const binned = forged({ ...withdraw, special_use: '\\Trash' });
    expect(invitations({ mail: [mailRow(), binned], myEmails: ME, nowMs: NOW })).toEqual([]);
  });

  it('a sender who names themselves the organizer does not take the UID of an invitation received before', () => {
    const own = (ics: string) => ics.replaceAll('carla@partner.example.com', SPOOF);
    const later = { date: '2026-11-12T09:00:00Z' };
    const list = invitations({
      mail: [
        spoofed({ ...later, ical: own(revision(REQUEST, 9)) }),
        spoofed({ ...later, message_id: 'f2', ical: own(cancel(9)), method: 'CANCEL' }),
        mailRow(),
      ],
      myEmails: ME,
      nowMs: NOW,
    });
    expect(list).toMatchObject([{ sequence: 0, organizer: { email: 'carla@partner.example.com' } }]);
  });

  it('among mails nothing vouches for, the first stays and the next is taken only when named', () => {
    const first = mailRow({ sender_failed: true });
    const again = mailRow({ message_id: 'a2', sender_failed: true, date: '2026-11-10T10:00:00Z' });
    const update = mailRow({
      message_id: 'a3',
      sender_failed: true,
      date: '2026-11-12T09:00:00Z',
      ical: revision(REQUEST, 1).replaceAll('20261203T1', '20261204T1'),
    });
    const sources = { mail: [update, again, first], myEmails: ME, nowMs: NOW };
    expect(invitations(sources)).toMatchObject([
      { sequence: 0, verified: false, messageIds: ['a2', first.message_id] },
    ]);
    expect(invitationOf(sources, UID, null)).toMatchObject({ sequence: 0 });
    expect(invitationOf(sources, UID, null, 'a2')).toMatchObject({ sequence: 0 });
    expect(invitationOf(sources, UID, null, 'a3')).toMatchObject({
      sequence: 1,
      verified: false,
      messageId: 'a3',
      start: '2026-12-04T09:00:00.000Z',
    });
  });

  it('an answer goes to the organizer of the mail it is given from, for the time it says, or nowhere', () => {
    const carl = 'carl@other.example';
    const byCarl = (seq: number, day: string) =>
      revision(REQUEST, seq)
        .replaceAll('carla@partner.example.com', carl)
        .replaceAll('20261203T1', `${day}T1`);
    const second = (seq: number, over: Partial<MailInviteRow> = {}) =>
      mailRow({
        message_id: 'c4',
        from_email: carl,
        date: '2026-11-12T09:00:00Z',
        ical: byCarl(seq, '20261204'),
        ...over,
      });
    const older = mailRow({ message_id: 'o1', date: '2026-11-01T09:00:00Z' });
    const revised = mailRow({
      message_id: 'o2',
      ical: revision(REQUEST, 2).replaceAll('20261203T1', '20261205T1'),
    });
    const cases = [
      { mail: [mailRow(), second(0)] },
      { mail: [mailRow(), second(5)] },
      { mail: [mailRow(), second(5, { junk: true })] },
      { mail: [mailRow(), second(5)], calendar: [copy] },
      { mail: [older, revised, second(1)] },
      { mail: [older, revised], calendar: [copy] },
      { mail: [older, { ...revised, special_use: '\\Trash' }], calendar: [copy] },
    ];
    for (const [n, sources] of cases.entries()) {
      const all = { calendar: [], ...sources, myEmails: ME, nowMs: NOW };
      for (const row of sources.mail) {
        const answered = invitationOf(all, UID, null, row.message_id);
        const [said] = itipObjects(row.ical).events;
        if (answered) expect(answered.organizer.email, `${n} ${row.message_id}`).toBe(said?.organizer?.email);
        // A later revision by the same organizer may stand for an earlier one, never the other way round.
        if (answered) expect(answered.sequence).toBeGreaterThanOrEqual(said?.sequence ?? 0);
      }
    }
    // The organizer's own mails do open the meeting.
    const own = { mail: [older, revised], calendar: [], myEmails: ME, nowMs: NOW };
    expect(invitationOf(own, UID, null, 'o1')).toMatchObject({ sequence: 2 });
    expect(invitationOf(own, UID, null, 'o2')).toMatchObject({ sequence: 2 });
  });

  it('a copy that was forwarded opens the meeting, whichever arrived last and whatever its sender check says', () => {
    const early = '2026-11-01T09:00:00Z';
    const late = '2026-11-12T09:00:00Z';
    for (const [direct, copyDate] of [
      [early, late],
      [late, early],
    ]) {
      for (const over of [{ from_email: SPOOF }, { sender_failed: true }]) {
        const forwarded = mailRow({ message_id: 'w1', date: copyDate, ...over });
        const sources = { mail: [mailRow({ date: direct }), forwarded], myEmails: ME, nowMs: NOW };
        const inv = invitationOf(sources, UID, null, 'w1');
        // The organizer's own copy is what is answered and written.
        expect(inv).toMatchObject({ sequence: 0, verified: true, messageId: mailRow().message_id });
      }
    }
  });

  it('an unverified update is answered only from its own card, and never after or instead of the real one', () => {
    const update = spoofed({ ical: sentBy(revision(REQUEST, 3)).replaceAll('20261203T1', '20261204T1') });
    const id = update.message_id;
    const base = { mail: [mailRow(), update], calendar: [copy], myEmails: ME, nowMs: NOW };
    expect(invitationOf(base, UID, null)).toMatchObject({ source: 'calendar', sequence: 0 });
    expect(invitationOf(base, UID, null, mailRow().message_id)).toMatchObject({ source: 'calendar' });
    expect(invitationOf(base, UID, null, 'not-a-mail-of-the-user')).toBeUndefined();
    expect(invitationOf(base, UID, null, id)).toMatchObject({
      source: 'mail',
      sequence: 3,
      verified: false,
      eventId: copy.id,
    });
    // Taken into the calendar from that mail: the copy, which nothing vouches for either.
    const taken = { ...copy, ical: update.ical.replace('METHOD:REQUEST\r\n', '') };
    const after = { ...base, mail: [update], calendar: [taken] };
    expect(invitationOf(after, UID, null, id)).toMatchObject({ source: 'calendar', verified: false });
    // The known meeting has the same revision and says otherwise.
    const real = { ...copy, ical: revision(copy.ical, 3) };
    expect(invitationOf({ ...base, calendar: [real] }, UID, null, id)).toBeUndefined();
    // Cancelled by its organizer since, or someone else's meeting.
    const cancelled = mailRow({ message_id: 'c1', ical: cancel(4), method: 'CANCEL' });
    expect(
      invitationOf({ ...base, calendar: [], mail: [...base.mail, cancelled] }, UID, null, id),
    ).toBeUndefined();
    const other = { ...copy, ical: copy.ical.replaceAll('carla@partner.example.com', 'zoe@example.org') };
    expect(invitationOf({ ...base, calendar: [other] }, UID, null, id)).toBeUndefined();
  });

  // The list, as the phones read it: they answer by UID alone, without naming a mail.
  describe('the list, when the mail is not from the ORGANIZER itself', () => {
    const DAY3 = '2026-12-03T09:00:00.000Z';
    const DAY4 = '2026-12-04T09:00:00.000Z';
    const DESK = 'desk@partner.example.com';
    const moved = (seq: number, ics = REQUEST) => revision(ics, seq).replaceAll('20261203T1', '20261204T1');
    const later = { date: '2026-11-12T09:00:00Z' };
    const latest = { date: '2026-11-14T09:00:00Z' };
    const desk = (id: string, over: Partial<MailInviteRow> = {}) =>
      mailRow({ message_id: id, from_email: DESK, ...over });
    const answered = {
      uid: UID,
      recurrence_id: '',
      partstat: 'ACCEPTED',
      sequence: 0,
      answered_at: '2026-11-11T08:00:00Z',
    };
    /** The list, and what an answer without `messageId` is about: always the same meeting. */
    const listed = (sources: Omit<InvitationSources, 'myEmails' | 'nowMs'>) => {
      const all = { ...sources, myEmails: ME, nowMs: NOW };
      const list = invitations(all);
      expect(invitationOf(all, UID, null)).toEqual(list[0]);
      return list;
    };

    it.each([
      ['an assistant with SENT-BY', DESK, 'carla@partner.example.com'],
      ['a shared Google calendar', 'ann@partner.example.com', 'c_1a2b3c@group.calendar.google.com'],
      ['a service', 'noreply@booking.example', 'carla@partner.example.com'],
    ])('%s: the update moves the meeting, the cancellation withdraws it', (_, from, organizer) => {
      const of = (ics: string) => ics.replaceAll('carla@partner.example.com', organizer);
      for (const verdict of [{ sender_verified: true, sender_failed: false }, { sender_verified: null }]) {
        const first = desk('d1', { from_email: from, ical: of(REQUEST), ...verdict });
        const update = desk('d2', {
          from_email: from.toUpperCase(),
          ical: of(moved(1)),
          ...later,
          ...verdict,
        });
        const withdraw = desk('d3', {
          from_email: from,
          ical: of(cancel(2)),
          method: 'CANCEL',
          ...latest,
          ...verdict,
        });
        expect(listed({ mail: [first, update] })).toMatchObject([
          { sequence: 1, start: DAY4, verified: false, messageId: 'd2', messageIds: ['d2', 'd1'] },
        ]);
        expect(listed({ mail: [first, update, withdraw] })).toEqual([]);
        // Not from the card of an earlier mail either.
        const all = { mail: [first, update, withdraw], myEmails: ME, nowMs: NOW };
        expect(invitationOf(all, UID, null, 'd2')).toBeUndefined();
      }
    });

    it('a mail that arrived out of order, or an older revision, does not take the meeting back', () => {
      expect(listed({ mail: [desk('d2', { ical: moved(1) }), desk('d1', later)] })).toMatchObject([
        { sequence: 1, start: DAY4 },
      ]);
    });

    it('once answered, the same sender still moves or withdraws the meeting in the calendar', () => {
      const mail = [desk('d1'), desk('d2', { ical: moved(1), ...later })];
      const withdraw = desk('d3', { ical: cancel(2), method: 'CANCEL', ...latest });
      const known = { calendar: [copy], replies: [answered] };
      expect(listed({ mail, ...known })).toMatchObject([
        { source: 'mail', status: 'NEEDS-ACTION', sequence: 1, start: DAY4, eventId: copy.id },
      ]);
      expect(listed({ mail: [...mail, withdraw], ...known })).toEqual([]);
      // Nothing says who brought a copy that was not answered from a mail, or was before this one came.
      expect(listed({ mail, calendar: [copy] })).toMatchObject([{ source: 'calendar', start: DAY3 }]);
      const after = mail.map((m) => ({ ...m, ...later }));
      expect(listed({ mail: after, ...known })).toMatchObject([{ source: 'calendar', start: DAY3 }]);
    });

    it('someone else who knows the UID changes nothing, whatever their server says', () => {
      for (const verdict of [{ sender_verified: true }, { sender_verified: null }]) {
        const update = spoofed({ ical: sentBy(moved(7)), ...later, ...verdict });
        const withdraw = spoofed({
          message_id: 'f2',
          ical: sentBy(cancel(8)),
          method: 'CANCEL',
          ...later,
          ...verdict,
        });
        for (const first of [desk('d1'), mailRow({ message_id: 'd1' })]) {
          for (const known of [{}, { calendar: [copy], replies: [answered] }]) {
            expect(listed({ mail: [first, update, withdraw], ...known })).toMatchObject([
              { sequence: 0, start: DAY3, messageIds: ['d1'] },
            ]);
          }
        }
      }
    });

    it('a forged From of the same sender changes nothing: the server reports it, or files it in Junk', () => {
      for (const forged of [{ sender_failed: true }, { junk: true }, { special_use: '\\Junk' }]) {
        const update = desk('d2', { ical: moved(7), ...later, ...forged });
        const withdraw = desk('d3', { ical: cancel(8), method: 'CANCEL', ...later, ...forged });
        for (const known of [{}, { calendar: [copy], replies: [answered] }]) {
          expect(listed({ mail: [desk('d1'), update, withdraw], ...known })).toMatchObject([
            { sequence: 0, start: DAY3, messageIds: ['d1'] },
          ]);
        }
      }
    });

    it("the organizer's own mail counts before an assistant's", () => {
      const update = desk('d2', { ical: moved(1), ...later });
      expect(listed({ mail: [desk('d1'), mailRow(), update] })).toMatchObject([
        { sequence: 0, start: DAY3, verified: true },
      ]);
    });

    describe('the organizer invites, and an assistant goes on from their own address', () => {
      const naming = (ics: string, who = DESK) =>
        ics.replace('ORGANIZER;CN=', `ORGANIZER;SENT-BY="mailto:${who}";CN=`);
      const vouched = { sender_verified: true, sender_failed: false };
      const named = mailRow({ message_id: 'b1', ical: naming(REQUEST, 'Desk@Partner.example.com') });
      const update = desk('d2', { ical: moved(1), ...later, ...vouched });
      const withdraw = desk('d3', { ical: cancel(2), method: 'CANCEL', ...latest, ...vouched });
      const stays = [{ sequence: 0, start: DAY3, verified: true, messageIds: ['b1'] }];

      it('counts when the organizer named them in their own invitation, and the server vouches for them', () => {
        for (const calendar of [[], [copy]]) {
          expect(listed({ mail: [named, update], calendar })).toMatchObject([
            { source: 'mail', sequence: 1, start: DAY4, verified: false, messageIds: ['d2', 'b1'] },
          ]);
          expect(listed({ mail: [named, update, withdraw], calendar })).toEqual([]);
          expect(listed({ mail: [named, withdraw], calendar })).toEqual([]);
        }
      });

      it('does not count when the server says nothing of them, or reports a failure, or it is Junk', () => {
        for (const verdict of [
          { sender_verified: null },
          { sender_verified: false, sender_failed: false },
          { sender_verified: false, sender_failed: true },
          { junk: true },
        ]) {
          const mail = [named, { ...update, ...verdict }, { ...withdraw, ...verdict }];
          for (const calendar of [[], [copy]]) expect(listed({ mail, calendar })).toMatchObject(stays);
        }
      });

      it('does not count for being named by the new mail, or for writing from the same domain', () => {
        const plain = mailRow({ message_id: 'b1' });
        const own = [
          { ...update, ical: naming(moved(1)) },
          { ...withdraw, ical: naming(cancel(2)) },
        ];
        for (const calendar of [[], [copy]]) {
          expect(listed({ mail: [plain, ...own], calendar })).toMatchObject(stays);
          // Another colleague than the one named, naming themselves.
          const other = 'intern@partner.example.com';
          const theirs = [
            { ...update, from_email: other, ical: naming(moved(1), other) },
            { ...withdraw, from_email: other, ical: naming(cancel(2), other) },
          ];
          expect(listed({ mail: [named, ...theirs], calendar })).toMatchObject(stays);
        }
        // Nor does an assistant hand it on.
        const handed = { ...update, ical: naming(moved(1), SPOOF) };
        const eve = spoofed({ ical: cancel(9), method: 'CANCEL', ...latest, ...vouched });
        expect(listed({ mail: [named, handed, eve] })).toMatchObject([{ sequence: 1, start: DAY4 }]);
      });

      it('stops counting once the organizer no longer names them, and never overrides a newer word of theirs', () => {
        const again = mailRow({ message_id: 'b2', ical: revision(REQUEST, 3), ...latest });
        const after = { ...withdraw, ical: cancel(4) };
        expect(listed({ mail: [named, update, again, after] })).toMatchObject([
          { sequence: 3, start: DAY3, verified: true },
        ]);
        const kept = { ...again, ical: naming(revision(REQUEST, 3)) };
        expect(listed({ mail: [named, update, kept] })).toMatchObject([{ sequence: 3, start: DAY3 }]);
      });

      it('takes no name from a copy in the calendar alone: nothing says who wrote it', () => {
        const calendar = [{ ...copy, ical: naming(copy.ical) }];
        expect(listed({ mail: [update, withdraw], calendar })).toMatchObject([
          { source: 'calendar', start: DAY3 },
        ]);
      });
    });

    it('goes on with the next organizer only once the first one withdrew it', () => {
      const carl = 'carl@other.example';
      const theirs = (over: Partial<MailInviteRow> = {}) =>
        mailRow({
          message_id: 'n1',
          from_email: carl,
          ical: moved(2).replaceAll('carla@partner.example.com', carl),
          ...later,
          ...over,
        });
      const withdraw = mailRow({ message_id: 'c1', ical: cancel(1), method: 'CANCEL', ...later });
      expect(listed({ mail: [mailRow(), withdraw, theirs()] })).toMatchObject([
        { organizer: { email: carl }, start: DAY4, verified: true, messageIds: ['n1'] },
      ]);
      // While it stands, anyone could name themselves: it stays with the first.
      const stays = [{ organizer: { email: 'carla@partner.example.com' }, start: DAY3 }];
      expect(listed({ mail: [mailRow(), theirs({ sender_verified: true })] })).toMatchObject(stays);
      expect(listed({ mail: [mailRow(), theirs()], calendar: [copy] })).toMatchObject(stays);
      // Withdrawn, and nobody the mail is really from took it over.
      for (const other of [{ from_email: SPOOF }, { sender_failed: true }, { junk: true }])
        expect(listed({ mail: [mailRow(), withdraw, theirs(other)] })).toEqual([]);
      // Nor when the withdrawal itself was forged.
      const forged = { ...withdraw, sender_failed: true };
      expect(listed({ mail: [mailRow(), forged, theirs()] })).toMatchObject(stays);
    });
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

  it('an invitation whose ORGANIZER is not exactly one address is none: there is nobody to answer', () => {
    for (const bad of [
      'a@x.example,b@y.example',
      'a@x.example;b@y.example',
      'HR <a@x.example>',
      'a@x',
      'a b@x.example',
    ]) {
      const ical = REQUEST.replace('mailto:carla@partner.example.com\r\n', `mailto:${bad}\r\n`);
      expect(ical).not.toBe(REQUEST);
      expect(itipObjects(ical).events[0]?.organizer).toEqual({ email: null, name: 'Carla Diaz' });
      const sources = { mail: [mailRow({ ical, from_email: bad })], myEmails: ME, nowMs: NOW };
      expect(invitations(sources)).toEqual([]);
      expect(invitationOf(sources, UID, null, mailRow().message_id)).toBeUndefined();
    }
    // A calendar server that writes a path there still has its invitation listed.
    const path = copy.ical.replace('mailto:carla@partner.example.com\r\n', '/principals/carla/\r\n');
    const list = invitations({ calendar: [{ ...copy, ical: path }], myEmails: ME, nowMs: NOW });
    expect(list).toMatchObject([{ organizer: { email: '/principals/carla/' } }]);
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
    expect(replyingAttendee({ from_email: 'theo@example.org', sender_failed: true }, ev)).toBeNull();
    const [forSomeone] = itipObjects(
      reply.replace('PARTSTAT=ACCEPTED', 'PARTSTAT=ACCEPTED;SENT-BY="mailto:delegate@example.org"'),
    ).events;
    if (!forSomeone) throw new Error('no event');
    expect(replyingAttendee({ from_email: 'delegate@example.org' }, forSomeone)).toBeNull();
  });
});
