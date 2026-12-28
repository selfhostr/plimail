// calendar.replyEvent: the answer an event holds already (specs/api/calendar.md#calendarreplyevent).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createKit, ics, type Kit } from '../calendar/testKit.ts';

const ME = 'ann@example.org';

let kit: Kit;
beforeEach(async () => {
  kit = await createKit();
});
afterEach(async () => {
  await kit.runtime().idle();
  await kit.close();
});

const json = (res: Response): Promise<unknown> => res.json();

const mailAccount = () =>
  kit.pg.db
    .insertInto('email_accounts')
    .values({ user_id: kit.userId, name: 'Ann', email_address: ME, sender_name: 'Ann' })
    .execute();

/** The next PUT reaches the server and is stored; its answer is lost. */
function loseNextPut() {
  const real = kit.deps.calendar.dav.handler;
  let armed = true;
  kit.deps.calendar.dav.handler = async (req) => {
    const res = await real(req);
    if (req.method !== 'PUT' || !armed) return res;
    armed = false;
    return new Response('', { status: 502 });
  };
}

describe('calendar.replyEvent, the same answer again', () => {
  const invited = async () => {
    await mailAccount();
    const cal = await kit.seedCalendar();
    const ical = ics({ uid: 'a', organizer: 'boss@example.com', attendees: [{ email: ME }] });
    const { eventId } = await kit.seedEvent(cal, 'a.ics', ical);
    const reply = (status: string) => kit.call('POST', `/api/calendar/events/${eventId}/reply`, { status });
    return { cal, eventId, reply };
  };

  it('is unchanged and mails nothing; another answer goes', async () => {
    const { reply } = await invited();
    expect(await json(await reply('ACCEPTED'))).toEqual({ ok: true, invitesSent: 1 });
    expect(await json(await reply('ACCEPTED'))).toEqual({ ok: true, unchanged: true });
    expect(kit.deps.calendar.sent).toHaveLength(1);
    expect(await json(await reply('DECLINED'))).toEqual({ ok: true, invitesSent: 1 });
    expect(await json(await reply('ACCEPTED'))).toEqual({ ok: true, invitesSent: 1 });
  });

  it('is mailed again when the first mail failed', async () => {
    const { reply } = await invited();
    kit.deps.calendar.mail.failWith = 'SMTP is down';
    expect(await json(await reply('ACCEPTED'))).toMatchObject({ inviteError: 'SMTP is down' });
    kit.deps.calendar.mail.failWith = null;
    expect(await json(await reply('ACCEPTED'))).toEqual({ ok: true, invitesSent: 1 });
    expect(await json(await reply('ACCEPTED'))).toEqual({ ok: true, unchanged: true });
  });

  it('after a lost answer of the server the organizer is told once', async () => {
    const { cal, reply } = await invited();
    loseNextPut();
    expect((await reply('ACCEPTED')).status).toBe(502);
    expect(kit.deps.calendar.sent).toHaveLength(0);
    await kit.runtime().sync.syncAccount(cal.accountId);
    expect(await json(await reply('ACCEPTED'))).toEqual({ ok: true, invitesSent: 1 });
    expect(await json(await reply('ACCEPTED'))).toEqual({ ok: true, unchanged: true });
    expect(kit.deps.calendar.sent).toHaveLength(1);
  });
});
