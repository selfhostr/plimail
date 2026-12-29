// calendar.replyEvent: the answer an event holds already (specs/api/calendar.md#calendarreplyevent).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createKit, ics, type Kit } from '../calendar/testKit.ts';
import { createTestApp, createTestDeps, loginCookie } from '../testing.ts';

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

/** The next mail waits for `release`; the ones after it do not. `reached` resolves once it is at the mail server. */
function holdNextMail() {
  const { mailer } = kit.deps.calendar;
  const real = mailer.sendItip;
  let release = () => {};
  let arrived = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  const reached = new Promise<void>((r) => {
    arrived = r;
  });
  let armed = true;
  mailer.sendItip = async (m) => {
    if (armed) {
      armed = false;
      arrived();
      await held;
    }
    return real(m);
  };
  return { reached, release: () => release() };
}

const MEETING = { uid: 'a', organizer: 'boss@example.com', attendees: [{ email: ME }] };

/** A weekly meeting whose occurrences of 8 and 15 March were moved, so that each is answered by itself. */
const series = () => {
  const [head = '', first = ''] = ics({ ...MEETING, extra: ['RRULE:FREQ=WEEKLY;COUNT=4'] }).split(
    /(?=BEGIN:VEVENT)/,
  );
  const moved = (day: string) =>
    ics({
      ...MEETING,
      start: `209903${day}T120000Z`,
      end: `209903${day}T130000Z`,
      extra: [`RECURRENCE-ID:209903${day}T090000Z`],
    })
      .split(/(?=BEGIN:VEVENT)/)[1]
      ?.replace('END:VCALENDAR\r\n', '');
  return `${head}${first.replace('END:VCALENDAR\r\n', '')}${moved('08')}${moved('15')}END:VCALENDAR\r\n`;
};

const invited = async (ical = ics(MEETING)) => {
  await mailAccount();
  const cal = await kit.seedCalendar();
  const { eventId } = await kit.seedEvent(cal, 'a.ics', ical);
  const reply = (status: string) => kit.call('POST', `/api/calendar/events/${eventId}/reply`, { status });
  const invitation = (status: string, recurrenceId?: string) =>
    kit.call('POST', '/api/calendar/invitations/reply', { uid: 'a', status, recurrenceId });
  return { cal, eventId, reply, invitation };
};
const notes = async () => (await kit.pg.pool.query('SELECT uid FROM calendar_untold_replies')).rows.length;

describe('calendar.replyEvent, the same answer again', () => {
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

  it('while the first mail is slow: busy, and one mail', async () => {
    const { reply } = await invited();
    const mail = holdNextMail();
    const first = reply('ACCEPTED');
    await mail.reached;
    const second = await reply('ACCEPTED');
    mail.release();
    expect(await json(await first)).toEqual({ ok: true, invitesSent: 1 });
    expect(second.status).toBe(409);
    expect(await json(second)).toEqual({ error: 'This invitation is being answered', code: 'busy' });
    expect(kit.deps.calendar.sent).toHaveLength(1);
    expect(await json(await reply('ACCEPTED'))).toEqual({ ok: true, unchanged: true });
  });

  it('is mailed again when nobody got the first mail', async () => {
    const { reply } = await invited();
    kit.deps.calendar.mail.rejected = ['boss@example.com'];
    expect(await json(await reply('ACCEPTED'))).toEqual({
      ok: true,
      inviteError: 'The organizer address was refused',
    });
    kit.deps.calendar.mail.rejected = [];
    expect(await json(await reply('ACCEPTED'))).toEqual({ ok: true, invitesSent: 1 });
    expect(await json(await reply('ACCEPTED'))).toEqual({ ok: true, unchanged: true });
  });

  it('a server that sends the answers itself leaves no note', async () => {
    await kit.close();
    kit = await createKit({ schedules: [ME] });
    const { reply } = await invited();
    expect(await json(await reply('ACCEPTED'))).toEqual({ ok: true });
    expect(await notes()).toBe(0);
    expect(await json(await reply('ACCEPTED'))).toEqual({ ok: true, unchanged: true });
  });

  it('the end of a slow answer does not strike off the note of the next one', async () => {
    const { eventId, reply } = await invited();
    // Another server process: the lock of the first is not its own.
    const deps = createTestDeps();
    deps.db = kit.pg.db;
    deps.users.add(kit.userId);
    deps.calendar.dav.handler = (req) => kit.deps.calendar.dav.handler(req);
    deps.calendar.mail.failWith = 'SMTP is down';
    const cookie = await loginCookie(deps, { userId: kit.userId });
    const mail = holdNextMail();
    const accepted = reply('ACCEPTED');
    await mail.reached;
    const declined = await createTestApp(deps).app.request(`/api/calendar/events/${eventId}/reply`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', 'X-Requested-With': 'test' },
      body: JSON.stringify({ status: 'DECLINED' }),
    });
    expect(await json(declined)).toEqual({ ok: true, inviteError: 'SMTP is down' });
    mail.release();
    expect(await json(await accepted)).toEqual({ ok: true, invitesSent: 1 });
    expect(await json(await reply('DECLINED'))).toEqual({ ok: true, invitesSent: 1 });
    expect(await notes()).toBe(0);
  });

  it('a note of an older image is one for the whole series', async () => {
    const { reply } = await invited();
    await reply('ACCEPTED');
    await kit.pg.pool.query("INSERT INTO calendar_untold_replies (user_id, uid) VALUES ($1, 'a')", [
      kit.userId,
    ]);
    expect(await json(await reply('ACCEPTED'))).toEqual({ ok: true, invitesSent: 1 });
    expect(await notes()).toBe(0);
  });
});

describe('calendar.replyInvitation beside it', () => {
  it('sends the answer of the calendar again when its first mail failed, then not any more', async () => {
    const { invitation } = await invited();
    kit.deps.calendar.mail.failWith = 'SMTP is down';
    expect(await json(await invitation('ACCEPTED'))).toEqual({ ok: true, inviteError: 'SMTP is down' });
    kit.deps.calendar.mail.failWith = null;
    expect(await json(await invitation('ACCEPTED'))).toEqual({ ok: true, invitesSent: 1 });
    expect(kit.deps.calendar.sent).toHaveLength(1);
    expect(await notes()).toBe(0);
  });

  it('one answer at a time, whichever of the two calls gives it', async () => {
    const { reply, invitation } = await invited(series());
    const mail = holdNextMail();
    const first = reply('ACCEPTED');
    await mail.reached;
    const others = [await invitation('DECLINED'), await invitation('DECLINED', '2099-03-08T09:00:00.000Z')];
    mail.release();
    expect((await first).status).toBe(200);
    for (const res of others) {
      expect(res.status).toBe(409);
      expect(await json(res)).toMatchObject({ code: 'busy' });
    }
    expect(kit.deps.calendar.sent).toHaveLength(1);
  });

  it('keeps apart the notes of two occurrences', async () => {
    const { reply, invitation } = await invited(series());
    kit.deps.calendar.mail.failWith = 'SMTP is down';
    const [one, two] = ['2099-03-08T09:00:00.000Z', '2099-03-15T09:00:00.000Z'];
    expect(await json(await invitation('ACCEPTED', one))).toEqual({ ok: true, inviteError: 'SMTP is down' });
    expect(await json(await invitation('ACCEPTED', two))).toEqual({ ok: true, inviteError: 'SMTP is down' });
    kit.deps.calendar.mail.failWith = null;
    expect(await json(await invitation('ACCEPTED', one))).toEqual({ ok: true, invitesSent: 1 });
    // The first is told, the second still not.
    expect(await json(await invitation('ACCEPTED', one))).toEqual({ ok: true, unchanged: true });
    expect(await json(await invitation('ACCEPTED', two))).toEqual({ ok: true, invitesSent: 1 });
    expect(await notes()).toBe(0);
    // An answer to the series takes over what was noted for its occurrences.
    kit.deps.calendar.mail.failWith = 'SMTP is down';
    await invitation('DECLINED', two);
    kit.deps.calendar.mail.failWith = null;
    expect(await json(await reply('DECLINED'))).toEqual({ ok: true, invitesSent: 1 });
    expect(await notes()).toBe(0);
  });
});
