// calendar.getMessageInvitation and calendar.addInvitation (specs/api/calendar.md
// #calendargetmessageinvitation, #calendaraddinvitation): the invitation card of one mail, and "add to
// calendar" without answering.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addUser } from '../calendar/testDb.ts';
import { createKit, ics, type Kit } from '../calendar/testKit.ts';
import { loginCookie } from '../testing.ts';

let kit: Kit;
afterEach(async () => {
  vi.unstubAllEnvs();
  await kit?.runtime().idle();
  await kit?.close();
});

// biome-ignore lint/suspicious/noExplicitAny: test helper reading loosely
const json = (res: Response): Promise<any> => res.json();
const ME = 'ann@example.org';
let seq = 0;

async function mailAccount(k: Kit) {
  const row = await k.pg.db
    .insertInto('email_accounts')
    .values({ user_id: k.userId, name: 'Ann', email_address: ME, sender_name: 'Ann' })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/**
 * A mailed iTIP object: message row, `mail_invites` row, and the part bytes the engine would read. `from`
 * is the mail's From: by default the organizer, or for a REPLY the attendee answering.
 */
async function mailed(
  k: Kit,
  accountId: string,
  method: string,
  o: Parameters<typeof ics>[0],
  from: string | null = method === 'REPLY' ? (o.attendees?.[0]?.email ?? null) : (o.organizer ?? null),
  verdict: { sender_verified?: boolean; sender_failed?: boolean; sender_email?: string } = {},
) {
  const msg = await k.pg.db
    .insertInto('messages')
    .values({
      account_id: accountId,
      folder: 'INBOX',
      from_email: from,
      ...verdict,
      uid: String(++seq),
      message_id: `<${o.uid}-${seq}@x>`,
      date: new Date(),
    })
    .returning(['id', 'uid'])
    .executeTakeFirstOrThrow();
  await k.pg.db
    .insertInto('mail_invites')
    .values({
      message_id: msg.id,
      account_id: accountId,
      parts: JSON.stringify([
        { part: '1.2', type: 'text/calendar', encoding: '7bit', charset: 'utf-8', method },
      ]),
    })
    .execute();
  k.deps.calendar.partBytes.set(
    `${accountId}/INBOX/${msg.uid}/1.2`,
    new TextEncoder().encode(ics({ method, ...o })),
  );
  return msg.id;
}

const meeting = { uid: 'm1', summary: 'Board', organizer: 'boss@example.org', attendees: [{ email: ME }] };
const card = async (id: string) => json(await kit.call('GET', `/api/calendar/invitations/by-message/${id}`));

describe('calendar.getMessageInvitation', () => {
  it('shows an open request as the list does, with conflicts and no earlier revision', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const cal = await kit.seedCalendar();
    await kit.seedEvent(cal, 'own.ics', ics({ uid: 'own', summary: 'Clash' }));
    const id = await mailed(kit, account, 'REQUEST', meeting);
    const { invitation } = await card(id);
    expect(invitation).toMatchObject({
      uid: 'm1',
      method: 'REQUEST',
      status: 'NEEDS-ACTION',
      summary: 'Board',
      messageIds: [id],
      updated: false,
      previousStart: null,
      replier: null,
      verified: true,
      conflicts: [{ summary: 'Clash' }],
    });
    expect(invitation).not.toHaveProperty('ical');
  });

  it('marks a request with a higher SEQUENCE as updated, with the earlier start', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    await mailed(kit, account, 'REQUEST', meeting);
    await kit.call('GET', '/api/calendar/invitations');
    const id = await mailed(kit, account, 'REQUEST', {
      ...meeting,
      sequence: 1,
      start: '20990302T090000Z',
      end: '20990302T100000Z',
    });
    const { invitation } = await card(id);
    expect(invitation).toMatchObject({
      method: 'REQUEST',
      sequence: 1,
      start: '2099-03-02T09:00:00.000Z',
      updated: true,
      previousStart: '2099-03-01T09:00:00.000Z',
    });
  });

  it('says what the calendar copy still holds when a change was mailed after it was added', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    await kit.seedCalendar();
    const first = await mailed(kit, account, 'REQUEST', { ...meeting, extra: ['LOCATION:Salle A'] });
    await kit.call('GET', '/api/calendar/invitations');
    expect((await kit.call('POST', '/api/calendar/invitations/add', { uid: 'm1' })).status).toBe(200);
    // The copy is the mail's own revision: nothing is behind.
    expect((await card(first)).invitation).toMatchObject({ eventId: expect.any(String), agendaHas: null });
    const id = await mailed(kit, account, 'REQUEST', {
      ...meeting,
      sequence: 1,
      extra: ['LOCATION:Salle B'],
    });
    const { invitation } = await card(id);
    expect(invitation).toMatchObject({
      updated: true,
      location: 'Salle B',
      eventId: expect.any(String),
      agendaHas: { start: '2099-03-01T09:00:00.000Z', end: '2099-03-01T10:00:00.000Z', location: 'Salle A' },
    });
    // Answering writes the change into the copy: the card then has nothing to warn about.
    expect(
      (
        await kit.call('POST', '/api/calendar/invitations/reply', {
          uid: 'm1',
          status: 'ACCEPTED',
          messageId: id,
        })
      ).status,
    ).toBe(200);
    expect((await card(id)).invitation).toMatchObject({ agendaHas: null });
  });

  it('shows a cancellation with what it cancels', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const id = await mailed(kit, account, 'CANCEL', { ...meeting, sequence: 2, extra: ['STATUS:CANCELLED'] });
    const { invitation } = await card(id);
    expect(invitation).toMatchObject({
      method: 'CANCEL',
      summary: 'Board',
      start: '2099-03-01T09:00:00.000Z',
      organizer: { email: 'boss@example.org' },
      updated: false,
      replier: null,
    });
  });

  it('shows who answered in a reply to a meeting of the user', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const id = await mailed(kit, account, 'REPLY', {
      uid: 'mine',
      summary: 'Review',
      organizer: ME,
      attendees: [{ email: 'guest@example.org', partstat: 'ACCEPTED' }],
    });
    const { invitation } = await card(id);
    expect(invitation).toMatchObject({
      method: 'REPLY',
      summary: 'Review',
      replier: { email: 'guest@example.org', status: 'ACCEPTED' },
      verified: true,
    });
  });

  // RFC 5546 3.2 and RFC 6047 3: only the organizer revises or cancels, an attendee answers only for
  // themselves, and a UID in the user's calendar is not taken over by another organizer's mail.
  it('flags a cancellation not sent by the organizer, and the invitation stays open', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const request = await mailed(kit, account, 'REQUEST', meeting);
    const spoof = await mailed(
      kit,
      account,
      'CANCEL',
      { ...meeting, sequence: 5, extra: ['STATUS:CANCELLED'] },
      'mallory@evil.example',
    );
    expect((await card(spoof)).invitation).toMatchObject({ method: 'CANCEL', verified: false });
    const { invitations } = await json(await kit.call('GET', '/api/calendar/invitations'));
    expect(invitations).toMatchObject([{ uid: 'm1', verified: true, sequence: 0, messageIds: [request] }]);
    // The organizer's own cancellation does withdraw it.
    await mailed(kit, account, 'CANCEL', { ...meeting, sequence: 1, extra: ['STATUS:CANCELLED'] });
    expect((await json(await kit.call('GET', '/api/calendar/invitations'))).invitations).toEqual([]);
  });

  it('flags a revision not sent by the organizer and does not show it as the meeting', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    await mailed(kit, account, 'REQUEST', meeting);
    await kit.call('GET', '/api/calendar/invitations');
    const moved = { ...meeting, sequence: 3, start: '20990305T090000Z', end: '20990305T100000Z' };
    const spoof = await mailed(kit, account, 'REQUEST', moved, 'mallory@evil.example');
    const { invitation } = await card(spoof);
    expect(invitation).toMatchObject({ verified: false, sequence: 3, messageIds: [spoof] });
    const { invitations } = await json(await kit.call('GET', '/api/calendar/invitations'));
    expect(invitations).toMatchObject([{ sequence: 0, start: '2099-03-01T09:00:00.000Z', verified: true }]);
  });

  it('flags a mail whose sender only names themselves for the organizer, or whose From failed the check', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const eve = 'mallory@evil.example';
    const delegated = await mailed(kit, account, 'REQUEST', { ...meeting, sentBy: eve }, eve, {
      sender_verified: true,
    });
    const sender = await mailed(kit, account, 'REQUEST', { ...meeting, uid: 'm2' }, eve, {
      sender_verified: true,
      sender_email: 'boss@example.org',
    });
    const forged = await mailed(kit, account, 'REQUEST', { ...meeting, uid: 'm3' }, 'boss@example.org', {
      sender_verified: false,
      sender_failed: true,
    });
    // Between two people of one organisation many servers write no verdict at all.
    const silent = await mailed(kit, account, 'REQUEST', { ...meeting, uid: 'm5' }, 'boss@example.org', {
      sender_verified: false,
      sender_failed: false,
    });
    const real = await mailed(kit, account, 'REQUEST', { ...meeting, uid: 'm4' }, 'boss@example.org', {
      sender_verified: true,
      sender_email: 'assistant@example.org',
    });
    const verified = async (id: string) => (await card(id)).invitation.verified;
    expect(await verified(delegated)).toBe(false);
    expect(await verified(sender)).toBe(false);
    expect(await verified(forged)).toBe(false);
    expect(await verified(real)).toBe(true);
    expect(await verified(silent)).toBe(true);
  });

  it('writes an unverified change over the event only when it is answered from its own card', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const cal = await kit.seedCalendar();
    await kit.seedEvent(cal, 'm1.ics', ics(meeting));
    const eve = 'mallory@evil.example';
    const moved = {
      ...meeting,
      sentBy: eve,
      sequence: 3,
      start: '20990305T090000Z',
      end: '20990305T100000Z',
    };
    const update = await mailed(kit, account, 'REQUEST', moved, eve, { sender_verified: true });
    expect((await card(update)).invitation).toMatchObject({
      verified: false,
      start: '2099-03-05T09:00:00.000Z',
      previousStart: '2099-03-01T09:00:00.000Z',
    });
    const puts = () => kit.deps.calendar.seen.filter((r) => r.method === 'PUT').map((r) => r.body ?? '');
    // An app that does not name the mail answers the meeting it knows.
    const plain = await kit.call('POST', '/api/calendar/invitations/reply', {
      uid: 'm1',
      status: 'TENTATIVE',
    });
    expect(plain.status).toBe(200);
    expect(puts()).toHaveLength(1);
    expect(puts()[0]).not.toContain('20990305');
    // The person read that it is not verified, and takes it.
    const taken = await kit.call('POST', '/api/calendar/invitations/reply', {
      uid: 'm1',
      status: 'ACCEPTED',
      messageId: update,
    });
    expect(taken.status).toBe(200);
    expect(puts()).toHaveLength(2);
    expect(puts()[1]).toContain('20990305');
  });

  it('answers from a forwarded copy of an open invitation, which its card says is not verified', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const forwarded = await mailed(kit, account, 'REQUEST', meeting, 'colleague@example.org');
    const direct = await mailed(kit, account, 'REQUEST', meeting);
    await kit.pg.db
      .updateTable('messages')
      .set({ date: new Date(Date.now() + 60_000) })
      .where('id', '=', direct)
      .execute();
    expect((await card(forwarded)).invitation).toMatchObject({ uid: 'm1', verified: false });
    expect((await card(direct)).invitation).toMatchObject({ verified: true });
    const body = { uid: 'm1', status: 'ACCEPTED', messageId: forwarded };
    expect((await kit.call('POST', '/api/calendar/invitations/reply', body)).status).toBe(200);
    expect(kit.deps.calendar.sent.map((m) => m.to)).toEqual([['boss@example.org']]);
  });

  it('answers an update of the same assistant for its new time, without naming a mail as the phones do', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const cal = await kit.seedCalendar();
    const desk = 'desk@example.org';
    const moved = { ...meeting, sentBy: desk, start: '20990304T090000Z', end: '20990304T100000Z' };
    const verdict = { sender_verified: true, sender_failed: false };
    const list = async () => (await json(await kit.call('GET', '/api/calendar/invitations'))).invitations;
    const accept = () =>
      kit.call('POST', '/api/calendar/invitations/reply', {
        uid: 'm1',
        status: 'ACCEPTED',
        calendarId: cal.calendarId,
      });
    await mailed(kit, account, 'REQUEST', { ...meeting, sentBy: desk }, desk, verdict);
    expect(await list()).toMatchObject([{ start: '2099-03-01T09:00:00.000Z', verified: false }]);
    expect((await accept()).status).toBe(200);
    expect(await list()).toEqual([]);
    // Moved once answered: asked again, for the new time, and answered for it.
    await mailed(kit, account, 'REQUEST', { ...moved, sequence: 1 }, desk, verdict);
    expect(await list()).toMatchObject([{ start: '2099-03-04T09:00:00.000Z', source: 'mail' }]);
    expect((await accept()).status).toBe(200);
    expect(kit.deps.calendar.sent.map((m) => m.to)).toEqual([['boss@example.org'], ['boss@example.org']]);
    expect(kit.deps.calendar.sent.at(-1)?.icalEvent.content).toContain('20990304T090000Z');
    // Someone else who knows the UID is not asked about.
    await mailed(kit, account, 'REQUEST', { ...moved, sequence: 5 }, 'eve@evil.example', verdict);
    expect(await list()).toEqual([]);
  });

  it('answers the update of the assistant the organizer named, for its new time, without naming a mail', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const desk = 'desk@example.org';
    const verdict = { sender_verified: true, sender_failed: false };
    const start = async () =>
      (await json(await kit.call('GET', '/api/calendar/invitations'))).invitations[0].start;
    await mailed(kit, account, 'REQUEST', { ...meeting, sentBy: desk });
    const moved = { ...meeting, sequence: 1, start: '20990304T090000Z', end: '20990304T100000Z' };
    await mailed(kit, account, 'REQUEST', { ...moved, sequence: 2 }, 'intern@example.org', verdict);
    await mailed(kit, account, 'REQUEST', moved, desk);
    expect(await start()).toBe('2099-03-01T09:00:00.000Z');
    await mailed(kit, account, 'REQUEST', moved, desk, verdict);
    expect(await start()).toBe('2099-03-04T09:00:00.000Z');
    const res = await kit.call('POST', '/api/calendar/invitations/reply', { uid: 'm1', status: 'ACCEPTED' });
    expect(res.status).toBe(200);
    expect(kit.deps.calendar.sent.map((m) => m.to)).toEqual([['boss@example.org']]);
    expect(kit.deps.calendar.sent[0]?.icalEvent.content).toContain('20990304T090000Z');
  });

  it('mails nobody when ORGANIZER is a list of addresses', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const list = 'a@x.example,b@y.example';
    const id = await mailed(kit, account, 'REQUEST', { ...meeting, organizer: list }, 'a@x.example');
    expect((await card(id)).invitation).toMatchObject({ organizer: { email: null }, verified: false });
    for (const messageId of [undefined, id]) {
      const body = { uid: 'm1', status: 'DECLINED', messageId };
      expect((await kit.call('POST', '/api/calendar/invitations/reply', body)).status).toBe(404);
    }
    expect(kit.deps.calendar.sent).toEqual([]);
  });

  it('a second organizer with the same UID: the answer goes to the one on the card, never to the first', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    await mailed(kit, account, 'REQUEST', meeting);
    await kit.call('GET', '/api/calendar/invitations');
    const theirs = {
      ...meeting,
      organizer: 'carl@other.example',
      start: '20990304T140000Z',
      end: '20990304T150000Z',
    };
    const second = await mailed(kit, account, 'REQUEST', theirs);
    await kit.pg.db
      .updateTable('messages')
      .set({ date: new Date(Date.now() + 60_000) })
      .where('id', '=', second)
      .execute();
    expect((await card(second)).invitation).toMatchObject({
      organizer: { email: 'carl@other.example' },
      start: '2099-03-04T14:00:00.000Z',
    });
    const body = { uid: 'm1', status: 'ACCEPTED', messageId: second };
    // Not when the server denies who sent it: nothing goes out then, to either.
    const sender = (failed: boolean) =>
      kit.pg.db.updateTable('messages').set({ sender_failed: failed }).where('id', '=', second).execute();
    await sender(true);
    expect((await kit.call('POST', '/api/calendar/invitations/reply', body)).status).toBe(404);
    expect(kit.deps.calendar.sent).toEqual([]);
    await sender(false);
    expect((await kit.call('POST', '/api/calendar/invitations/reply', body)).status).toBe(200);
    expect(kit.deps.calendar.sent.map((m) => m.to)).toEqual([['carl@other.example']]);
  });

  it('refuses a message id that is not a UUID instead of failing in the database', async () => {
    kit = await createKit();
    for (const [path, extra] of [
      ['/api/calendar/invitations/add', {}],
      ['/api/calendar/invitations/reply', { status: 'ACCEPTED' }],
    ] as const) {
      const res = await kit.call('POST', path, { uid: 'm1', messageId: 'John Doe', ...extra });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'Invalid request' });
    }
  });

  it("answers nothing for a mail that is not the user's, as for one that does not exist", async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const bob = await addUser(kit.pg.db, 'bob');
    const other = await kit.pg.db
      .insertInto('email_accounts')
      .values({ user_id: bob, name: 'Same box', email_address: ME })
      .returning('id')
      .executeTakeFirstOrThrow();
    const mine = await mailed(kit, account, 'REQUEST', meeting);
    // The same invitation in another user's copy of the same mailbox.
    const theirs = await mailed(kit, other.id, 'REQUEST', meeting);
    await kit.call('GET', '/api/calendar/invitations');
    const text = new TextDecoder().decode(kit.deps.calendar.partBytes.values().next().value);
    await kit.pg.db
      .updateTable('mail_invites')
      .set({ ical: text, uid: 'm1' })
      .where('message_id', '=', theirs)
      .execute();
    const answers = [];
    for (const messageId of [theirs, '00000000-0000-4000-8000-000000000000']) {
      for (const [path, more] of [
        ['reply', { status: 'ACCEPTED' }],
        ['add', {}],
      ] as const) {
        const res = await kit.call('POST', `/api/calendar/invitations/${path}`, {
          uid: 'm1',
          messageId,
          ...more,
        });
        answers.push([res.status, await json(res)]);
      }
    }
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(answers[0]).toMatchObject([404, { code: 'gone' }]);
    expect(kit.deps.calendar.sent).toEqual([]);
    // An own mail from the organizer, too old for the list, still names the meeting the calendar knows.
    const cal = await kit.seedCalendar();
    await kit.seedEvent(cal, 'm1.ics', ics(meeting));
    await kit.pg.db
      .updateTable('messages')
      .set({ date: new Date('2020-01-01') })
      .where('id', '=', mine)
      .execute();
    const old = { uid: 'm1', messageId: mine, status: 'ACCEPTED' };
    expect((await kit.call('POST', '/api/calendar/invitations/reply', old)).status).toBe(200);
  });

  it('flags a reply in which the sender answers for another attendee', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const id = await mailed(
      kit,
      account,
      'REPLY',
      {
        uid: 'mine',
        summary: 'Review',
        organizer: ME,
        attendees: [{ email: 'guest@example.org', partstat: 'DECLINED' }],
      },
      'other@example.org',
    );
    expect((await card(id)).invitation).toMatchObject({
      method: 'REPLY',
      verified: false,
      replier: { email: 'guest@example.org', status: 'DECLINED' },
    });
  });

  it("never links or lists a mail reusing the UID of the user's own event", async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const cal = await kit.seedCalendar();
    await kit.seedEvent(
      cal,
      'own.ics',
      ics({ uid: 'own', summary: 'Mine', organizer: ME, attendees: [{ email: 'bob@example.org' }] }),
    );
    const hijack = await mailed(kit, account, 'REQUEST', {
      uid: 'own',
      summary: 'Taken over',
      sequence: 9,
      organizer: 'boss@example.org',
      attendees: [{ email: ME }],
    });
    const { invitation } = await card(hijack);
    expect(invitation).toMatchObject({ verified: false, eventId: null, calendarId: null, updated: false });
    expect((await json(await kit.call('GET', '/api/calendar/invitations'))).invitations).toEqual([]);
    const res = await kit.call('POST', '/api/calendar/invitations/reply', { uid: 'own', status: 'ACCEPTED' });
    expect(res.status).toBe(404);
    expect(kit.deps.calendar.seen.filter((r) => r.method === 'PUT')).toEqual([]);
    expect(kit.deps.calendar.sent).toEqual([]);
  });

  it('shows an invitation sent through a service as unverified, still answerable as new', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const id = await mailed(kit, account, 'REQUEST', meeting, 'no-reply@service.example');
    const { invitations } = await json(await kit.call('GET', '/api/calendar/invitations'));
    expect(invitations).toMatchObject([{ uid: 'm1', verified: false, eventId: null, messageIds: [id] }]);
    expect((await card(id)).invitation).toMatchObject({ verified: false });
  });

  it('answers null for a mail without an invitation, 404 for an unknown or foreign mail', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const plain = await kit.pg.db
      .insertInto('messages')
      .values({ account_id: account, folder: 'INBOX', uid: '999', message_id: '<p@x>', date: new Date() })
      .returning('id')
      .executeTakeFirstOrThrow();
    expect(await card(plain.id)).toEqual({ invitation: null });
    expect((await kit.call('GET', '/api/calendar/invitations/by-message/nope')).status).toBe(404);
    expect(
      (await kit.call('GET', '/api/calendar/invitations/by-message/00000000-0000-4000-8000-000000000000'))
        .status,
    ).toBe(404);
    const id = await mailed(kit, account, 'REQUEST', meeting);
    const bob = await addUser(kit.pg.db, 'bob');
    kit.deps.users.add(bob);
    const res = await kit.app.request(`/api/calendar/invitations/by-message/${id}`, {
      headers: { cookie: await loginCookie(kit.deps, { userId: bob }) },
    });
    expect(res.status).toBe(404);
  });
});

describe('what the sender of an invitation wrote beside it', () => {
  it('an invitation in Junk neither withdraws nor changes a real one', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    await kit.pg.db
      .insertInto('folders')
      // No role: the server only gives it its name.
      .values({ account_id: account, name: 'Junk', path: 'Junk', delimiter: '/', special_use: null })
      .execute();
    const real = await mailed(kit, account, 'REQUEST', meeting);
    const withdraw = await mailed(kit, account, 'CANCEL', { ...meeting, sequence: 4 });
    const change = await mailed(kit, account, 'REQUEST', { ...meeting, sequence: 5 });
    for (const id of [withdraw, change]) {
      await kit.call('GET', `/api/calendar/invitations/by-message/${id}`);
      await kit.pg.db.updateTable('messages').set({ folder: 'Junk' }).where('id', '=', id).execute();
    }
    const { invitations } = await json(await kit.call('GET', '/api/calendar/invitations'));
    expect(invitations).toMatchObject([{ sequence: 0, messageIds: [real] }]);
    for (const id of [withdraw, change])
      expect((await card(id)).invitation, id).toMatchObject({ verified: false });
    expect((await card(real)).invitation).toMatchObject({ verified: true });
  });

  it('answers from the address the mail came to, whatever the order of the guest list', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const alias = 'shop-alias@example.org';
    await kit.pg.db
      .insertInto('account_aliases')
      .values({ account_id: account, name: 'Shop', email: alias })
      .execute();
    const id = await mailed(kit, account, 'REQUEST', {
      ...meeting,
      attendees: [{ email: ME }, { email: alias }],
    });
    await kit.pg.db
      .updateTable('messages')
      .set({ delivery_addresses: JSON.stringify([ME, alias]) })
      .where('id', '=', id)
      .execute();
    await kit.call('GET', '/api/calendar/invitations');
    const res = await kit.call('POST', '/api/calendar/invitations/reply', { uid: 'm1', status: 'DECLINED' });
    expect(res.status).toBe(200);
    expect(kit.deps.calendar.sent).toMatchObject([{ from: { address: alias } }]);
    expect(JSON.stringify(kit.deps.calendar.sent)).not.toContain(ME);
  });

  it("drops the sender's alarms, keeps the user's, and names the file by a hash when the UID is no name", async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const cal = await kit.seedCalendar();
    const alarm = (min: number) => ['BEGIN:VALARM', 'ACTION:DISPLAY', `TRIGGER:-PT${min}M`, 'END:VALARM'];
    await kit.seedEvent(cal, 'm1.ics', ics({ ...meeting, extra: alarm(7) }));
    const id = await mailed(kit, account, 'REQUEST', { ...meeting, sequence: 1, extra: alarm(99) });
    await kit.call('GET', '/api/calendar/invitations');
    const res = await kit.call('POST', '/api/calendar/invitations/reply', {
      uid: 'm1',
      status: 'ACCEPTED',
      messageId: id,
    });
    expect(res.status).toBe(200);
    const puts = () => kit.deps.calendar.seen.filter((r) => r.method === 'PUT');
    expect(puts()[0]?.body).toContain('-PT7M');
    expect(puts()[0]?.body).not.toContain('PT99M');
    const uid = '../../other/x';
    await mailed(kit, account, 'REQUEST', { ...meeting, uid, extra: alarm(99) });
    await kit.call('GET', '/api/calendar/invitations');
    expect((await kit.call('POST', '/api/calendar/invitations/add', { uid })).status).toBe(200);
    expect(puts()[1]?.url).toMatch(/\/[0-9a-f]{40}\.ics$/);
    expect(puts()[1]?.body).not.toContain('VALARM');
  });
});

describe('calendar.addInvitation', () => {
  it('writes the mailed object into a calendar without answering or mailing', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const cal = await kit.seedCalendar();
    await mailed(kit, account, 'REQUEST', meeting);
    await kit.call('GET', '/api/calendar/invitations');
    const res = await kit.call('POST', '/api/calendar/invitations/add', { uid: 'm1' });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body).toMatchObject({ ok: true, calendarId: cal.calendarId });
    const put = kit.deps.calendar.seen.find((r) => r.method === 'PUT');
    expect(put?.body).toContain('PARTSTAT=NEEDS-ACTION');
    expect(put?.body).not.toContain('METHOD:');
    expect(kit.deps.calendar.sent).toEqual([]);
    const replies = await kit.pg.db.selectFrom('calendar_invite_replies').selectAll().execute();
    expect(replies).toEqual([]);
    // Added twice: the copy already there is returned.
    const again = await json(await kit.call('POST', '/api/calendar/invitations/add', { uid: 'm1' }));
    expect(again.eventId).toBe(body.eventId);
    expect(kit.deps.calendar.seen.filter((r) => r.method === 'PUT')).toHaveLength(1);
  });

  it('answers 404 gone, 404 no_calendar, and 503 under CALDAV_READ_ONLY', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const gone = await kit.call('POST', '/api/calendar/invitations/add', { uid: 'none' });
    expect(gone.status).toBe(404);
    expect((await json(gone)).code).toBe('gone');
    await mailed(kit, account, 'REQUEST', meeting);
    await kit.call('GET', '/api/calendar/invitations');
    const none = await kit.call('POST', '/api/calendar/invitations/add', { uid: 'm1' });
    expect(none.status).toBe(404);
    expect((await json(none)).code).toBe('no_calendar');
    vi.stubEnv('CALDAV_READ_ONLY', '1');
    const off = await kit.call('POST', '/api/calendar/invitations/add', { uid: 'm1' });
    expect(off.status).toBe(503);
  });
});
