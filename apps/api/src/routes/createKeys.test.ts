// The key of a creation (specs/api/calendar.md#create-keys) on calendar.createEvent, contacts.create and
// addressBooks.createContact. PGlite, or a real PostgreSQL with PLIMAIL_TEST_DATABASE_URL.
import { randomUUID } from 'node:crypto';
import { encrypt } from '@plimail/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type FakeRemoteDav, fakeRemoteDav } from '../addressBooks/fakeRemoteDav.ts';
import { hashPassword } from '../auth/password.ts';
import type { DavHandler } from '../calendar/fakes.ts';
import { addUser } from '../calendar/testDb.ts';
import { createKit, type Kit } from '../calendar/testKit.ts';
import { createTestApp, createTestDeps, loginCookie } from '../testing.ts';

const ME = 'ann@example.org';
const GUEST = { attendees: [{ email: 'bob@example.com', name: 'Bob' }] };
const LOST = { status: 502 };

let kit: Kit;
beforeEach(async () => {
  kit = await createKit();
});
afterEach(async () => {
  await kit.runtime().idle();
  await kit.close();
});

// biome-ignore lint/suspicious/noExplicitAny: test helper reading loosely
const json = (res: Response): Promise<any> => res.json();
const withKey = (key: string) => ({ 'X-Idempotency-Key': key });
const q = async (text: string, values: unknown[] = []) => (await kit.pg.pool.query(text, values)).rows;
const count = async (table: string) => (await q(`SELECT count(*)::int AS n FROM ${table}`))[0].n;
const keyRow = async () => (await q('SELECT * FROM create_keys'))[0];

type Cal = { calendarId: string };
const event = (cal: Cal, over: Record<string, unknown> = {}) => ({
  calendarId: cal.calendarId,
  summary: 'Planning',
  start: '2099-03-01T09:00:00.000Z',
  end: '2099-03-01T10:00:00.000Z',
  ...over,
});
const post = (key: string, cal: Cal, over: Record<string, unknown> = {}) =>
  kit.call('POST', '/api/calendar/events', event(cal, over), withKey(key));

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
    return new Response('', LOST);
  };
}

/** The app of another person, or of another server process, on the same database and calendar server. */
async function appOf(userId: string, remoteDav?: FakeRemoteDav['clients']) {
  const deps = createTestDeps();
  if (remoteDav) deps.remoteDav = remoteDav;
  deps.db = kit.pg.db;
  deps.users.add(userId);
  deps.calendar.dav.handler = (req) => kit.deps.calendar.dav.handler(req);
  const cookie = await loginCookie(deps, { userId });
  const { app } = createTestApp(deps);
  const send = (path: string, body: unknown, key: string, method = 'POST') =>
    app.request(path, {
      method,
      headers: { cookie, 'content-type': 'application/json', 'X-Requested-With': 'test', ...withKey(key) },
      body: JSON.stringify(body),
    });
  return { deps, send };
}

const events = async () => {
  const res = await kit.call('GET', '/api/calendar/events?from=2099-02-01T00:00:00Z&to=2099-04-01T00:00:00Z');
  return (await json(res)).events as { eventId: string; summary: string }[];
};

describe('auth.me', () => {
  it('says that this server takes the key of a creation', async () => {
    expect((await json(await kit.call('GET', '/api/auth/me'))).user.createKeys).toBe(true);
  });
});

describe('calendar.createEvent with a key', () => {
  it('sent twice makes one event, one invitation, and the same answer', async () => {
    await mailAccount();
    const cal = await kit.seedCalendar();
    const key = randomUUID();
    const first = await json(await post(key, cal, GUEST));
    // Swift writes a UUID in capitals.
    const again = await post(key.toUpperCase(), cal, GUEST);
    expect(again.status).toBe(200);
    expect(await json(again)).toEqual(first);
    expect(first).toMatchObject({ ok: true, invitesSent: 1 });
    expect(kit.dav.events.size).toBe(1);
    expect(await events()).toHaveLength(1);
    expect(kit.deps.calendar.sent).toHaveLength(1);
  });

  it('without a key, as before: two calls make two events', async () => {
    const cal = await kit.seedCalendar();
    for (let i = 0; i < 2; i++) {
      expect((await kit.call('POST', '/api/calendar/events', event(cal))).status).toBe(200);
    }
    expect(kit.dav.events.size).toBe(2);
    expect(await count('create_keys')).toBe(0);
  });

  it('refuses a key that is not a UUID, and puts nothing of the key in the address or the text', async () => {
    const cal = await kit.seedCalendar();
    for (const bad of ['../x', 'a\tb', `${randomUUID()}/..`, 'x'.repeat(500)]) {
      expect((await post(bad, cal)).status, bad).toBe(400);
    }
    expect(kit.dav.events.size).toBe(0);
    const key = randomUUID();
    await post(key, cal);
    const [[path, stored] = ['', { ical: '' }]] = [...kit.dav.events];
    expect(path).toMatch(/^\/cal\/ann\/work\/[0-9a-f-]{36}\.ics$/);
    expect(path + stored.ical).not.toContain(key);
  });

  it('a 502 after the server stored it: the retry finds it, and invites the guests once', async () => {
    await mailAccount();
    const cal = await kit.seedCalendar();
    const key = randomUUID();
    loseNextPut();
    expect((await post(key, cal, GUEST)).status).toBe(502);
    expect(kit.dav.events.size).toBe(1);
    expect(kit.deps.calendar.sent).toHaveLength(0);
    const again = await post(key, cal, GUEST);
    expect(await json(again)).toMatchObject({ ok: true, invitesSent: 1 });
    expect(kit.dav.events.size).toBe(1);
    expect(await events()).toHaveLength(1);
    expect(kit.deps.calendar.sent).toHaveLength(1);
    expect(kit.deps.calendar.sent[0]?.icalEvent.method).toBe('REQUEST');
    await post(key, cal, GUEST);
    expect(kit.deps.calendar.sent).toHaveLength(1);
  });

  it('a 502 with nothing stored: the retry makes it', async () => {
    const cal = await kit.seedCalendar();
    const key = randomUUID();
    const real = kit.deps.calendar.dav.handler;
    kit.deps.calendar.dav.handler = (req) => (req.method === 'PUT' ? new Response('', LOST) : real(req));
    expect((await post(key, cal)).status).toBe(502);
    kit.deps.calendar.dav.handler = real;
    expect((await post(key, cal)).status).toBe(200);
    expect(kit.dav.events.size).toBe(1);
  });

  it('a server that names the file itself: found by its UID after a lost answer', async () => {
    const cal = await kit.seedCalendar();
    const key = randomUUID();
    const real = kit.deps.calendar.dav.handler;
    const renaming: DavHandler = async (req) => {
      if (req.method !== 'PUT') return real(req);
      await real({ ...req, url: `${cal.url}server-name-${kit.dav.events.size}.ics` });
      return new Response('', LOST);
    };
    kit.deps.calendar.dav.handler = renaming;
    expect((await post(key, cal)).status).toBe(502);
    const again = await post(key, cal);
    expect(again.status).toBe(200);
    expect(kit.dav.events.size).toBe(1);
    expect((await events()).map((e) => e.eventId)).toEqual([(await json(again)).eventId]);
  });

  /** The server refuses to list the events of this calendar. */
  const unlisted = (url: string): DavHandler => {
    const real = kit.deps.calendar.dav.handler;
    const path = new URL(url).pathname;
    kit.deps.calendar.dav.handler = (req) =>
      new URL(req.url).pathname === path && (req.method === 'REPORT' || req.method === 'PROPFIND')
        ? new Response('', { status: 500 })
        : real(req);
    return real;
  };

  it('a sync that fails does not say that the event is missing: no second one, and the key is kept', async () => {
    const cal = await kit.seedCalendar();
    const key = randomUUID();
    const real = kit.deps.calendar.dav.handler;
    kit.deps.calendar.dav.handler = async (req) => {
      if (req.method !== 'PUT') return real(req);
      await real({ ...req, url: `${cal.url}server-name-${kit.dav.events.size}.ics` });
      return new Response('', LOST);
    };
    expect((await post(key, cal)).status).toBe(502);
    unlisted(cal.url);
    expect((await post(key, cal)).status).toBe(502);
    expect(kit.dav.events.size).toBe(1);
    expect((await keyRow()).state).toBe('sent');
    kit.deps.calendar.dav.handler = real;
    expect((await post(key, cal)).status).toBe(200);
    expect(kit.dav.events.size).toBe(1);
    // Made and known, then renamed by another program: a failed sync does not make it `create_gone` either.
    const [[path, stored] = ['', { etag: '', ical: '' }]] = [...kit.dav.events];
    kit.dav.events.delete(path);
    kit.dav.seed(cal.url, 'other-name.ics', stored.ical);
    await q('DELETE FROM calendar_events');
    await q('UPDATE calendars SET ctag = NULL');
    unlisted(cal.url);
    expect((await post(key, cal)).status).toBe(502);
    kit.deps.calendar.dav.handler = real;
    expect((await post(key, cal)).status).toBe(200);
    expect(kit.dav.events.size).toBe(1);
  });

  it('another calendar that fails, or a broken event beside it, does not hold the key', async () => {
    const cal = await kit.seedCalendar();
    const home = await kit.seedCalendar({ name: 'Home', accountId: cal.accountId });
    kit.dav.seed(cal.url, 'broken.ics', 'not a calendar');
    const real = kit.deps.calendar.dav.handler;
    const key = randomUUID();
    kit.deps.calendar.dav.handler = (req) => (req.method === 'PUT' ? new Response('', LOST) : real(req));
    expect((await post(key, cal)).status).toBe(502);
    kit.deps.calendar.dav.handler = real;
    unlisted(home.url);
    expect((await post(key, cal)).status).toBe(200);
    expect(kit.dav.events.size).toBe(2);
  });

  it('the event under another row since (another name, another calendar) is still the one of the key', async () => {
    const cal = await kit.seedCalendar();
    const key = randomUUID();
    const { eventId: first } = await json(await post(key, cal));
    // Moved by another program: the sync drops the row and makes another.
    const [[path, stored] = ['', { etag: '', ical: '' }]] = [...kit.dav.events];
    kit.dav.events.delete(path);
    const home = await kit.seedCalendar({ name: 'Home', accountId: cal.accountId });
    kit.dav.seed(home.url, 'other-name.ics', stored.ical);
    await kit.runtime().sync.syncAccount(cal.accountId);
    const [now] = await events();
    const again = await json(await post(key, cal));
    expect(again.eventId).toBe(now?.eventId);
    expect(again.eventId).not.toBe(first);
  });

  it('two requests at the same moment, in two processes: one event, one invitation', async () => {
    await mailAccount();
    const cal = await kit.seedCalendar();
    const key = randomUUID();
    const other = await appOf(kit.userId);
    const body = event(cal, GUEST);
    const answers = await Promise.all([
      post(key, cal, GUEST),
      other.send('/api/calendar/events', body, key),
      post(key, cal, GUEST),
      other.send('/api/calendar/events', body, key),
    ]);
    const statuses = answers.map((a) => a.status);
    expect(statuses.filter((s) => s !== 200 && s !== 409)).toEqual([]);
    expect(statuses).toContain(200);
    for (const a of answers) if (a.status === 409) expect((await json(a)).code).toBe('busy');
    expect(kit.dav.events.size).toBe(1);
    expect(kit.deps.calendar.sent.length + other.deps.calendar.sent.length).toBe(1);
    expect((await post(key, cal, GUEST)).status).toBe(200);
  });

  it('a request while the first one runs is told so, and changes nothing', async () => {
    const cal = await kit.seedCalendar();
    const key = randomUUID();
    const real = kit.deps.calendar.dav.handler;
    const other = await appOf(kit.userId);
    let asked = false;
    let during: Response | undefined;
    kit.deps.calendar.dav.handler = async (req) => {
      if (req.method === 'PUT' && !asked) {
        asked = true;
        during = await other.send('/api/calendar/events', event(cal), key);
      }
      return real(req);
    };
    expect((await post(key, cal)).status).toBe(200);
    expect(during?.status).toBe(409);
    expect(await json(during as Response)).toMatchObject({ code: 'busy' });
    expect(kit.dav.events.size).toBe(1);
  });

  it('another content is refused with the id of the first, which is left as it is', async () => {
    const cal = await kit.seedCalendar();
    const key = randomUUID();
    const { eventId } = await json(await post(key, cal));
    const res = await post(key, cal, { summary: 'Planning, corrected' });
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({
      error: 'This was already created, without your latest changes.',
      code: 'create_changed',
      id: eventId,
    });
    expect(await events()).toMatchObject([{ summary: 'Planning' }]);
    expect((await post(key, cal)).status).toBe(200);
  });

  it('what two tries may write differently is the same content', async () => {
    const cal = await kit.seedCalendar();
    await mailAccount();
    const key = randomUUID();
    const two = [{ email: 'bob@example.com' }, { email: 'eve@example.com' }];
    await post(key, cal, { attendees: two, timezone: 'Europe/Zurich', location: null });
    const again = await post(key, cal, {
      attendees: [{ email: 'Eve@example.com', name: 'Eve' }, two[0]],
      timezone: 'UTC',
      start: '2099-03-01T10:00:00+01:00',
      lang: 'fr',
      location: '',
    });
    expect(again.status).toBe(200);
    // For a series the zone says when it comes back.
    const series = randomUUID();
    const weekly = { recurrence: { freq: 'WEEKLY' }, timezone: 'Europe/Zurich' };
    await post(series, cal, weekly);
    expect((await post(series, cal, { ...weekly, timezone: 'UTC' })).status).toBe(409);
  });

  it('corrected after a lost answer: the first is ended, its guests told, and the app gets its id', async () => {
    await mailAccount();
    const cal = await kit.seedCalendar();
    const key = randomUUID();
    loseNextPut();
    await post(key, cal, GUEST);
    const res = await post(key, cal, { ...GUEST, summary: 'Corrected' });
    expect(res.status).toBe(409);
    const { code, id } = await json(res);
    expect(code).toBe('create_changed');
    expect((await events()).map((e) => [e.eventId, e.summary])).toEqual([[id, 'Planning']]);
    expect(kit.deps.calendar.sent).toHaveLength(1);
    expect((await kit.call('PATCH', `/api/calendar/events/${id}`, { summary: 'Corrected' })).status).toBe(
      200,
    );
    expect(kit.dav.events.size).toBe(1);
  });

  it('corrected after a try that stored nothing: made with the new content', async () => {
    const cal = await kit.seedCalendar();
    const key = randomUUID();
    const real = kit.deps.calendar.dav.handler;
    kit.deps.calendar.dav.handler = (req) => (req.method === 'PUT' ? new Response('', LOST) : real(req));
    await post(key, cal);
    kit.deps.calendar.dav.handler = real;
    const other = await kit.seedCalendar({ name: 'Home', accountId: cal.accountId });
    expect((await post(key, other, { summary: 'Corrected' })).status).toBe(200);
    expect((await post(key, other, { summary: 'Corrected' })).status).toBe(200);
    expect(await events()).toMatchObject([{ summary: 'Corrected', calendarId: other.calendarId }]);
  });

  it('the same key on another calendar is the first event, not a second one', async () => {
    const cal = await kit.seedCalendar();
    const other = await kit.seedCalendar({ name: 'Home', accountId: cal.accountId });
    const key = randomUUID();
    const { eventId } = await json(await post(key, cal));
    const res = await post(key, other);
    expect(await json(res)).toMatchObject({ code: 'create_changed', id: eventId });
    expect(kit.dav.events.size).toBe(1);
  });

  it('a refusal of the server frees the key; a colour refused too', async () => {
    const cal = await kit.seedCalendar();
    const key = randomUUID();
    const real = kit.deps.calendar.dav.handler;
    kit.deps.calendar.dav.handler = (req) =>
      req.method === 'PUT' ? new Response('', { status: 403 }) : real(req);
    expect((await post(key, cal)).status).toBe(403);
    expect(await count('create_keys')).toBe(0);
    kit.deps.calendar.dav.handler = real;
    expect((await post(key, cal, { color: '#123456' })).status).toBe(400);
    expect(await count('create_keys')).toBe(0);
    expect((await post(key, cal)).status).toBe(200);
  });

  it('deleted before the second call: said so, and not made again', async () => {
    await mailAccount();
    const cal = await kit.seedCalendar();
    const key = randomUUID();
    const { eventId } = await json(await post(key, cal, GUEST));
    expect((await kit.call('DELETE', `/api/calendar/events/${eventId}`)).status).toBe(200);
    const mails = kit.deps.calendar.sent.length;
    const res = await post(key, cal, GUEST);
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('create_gone');
    expect(kit.dav.events.size).toBe(0);
    expect(kit.deps.calendar.sent).toHaveLength(mails);
  });

  it('stored without an answer, shown by a sync, then deleted by the user: not made again', async () => {
    const cal = await kit.seedCalendar();
    const key = randomUUID();
    loseNextPut();
    await post(key, cal);
    await kit.runtime().sync.syncAccount(cal.accountId);
    const [shown] = await events();
    await kit.call('DELETE', `/api/calendar/events/${shown?.eventId}`);
    expect((await json(await post(key, cal))).code).toBe('create_gone');
    expect(kit.dav.events.size).toBe(0);
  });

  it('a key belongs to its user: the same one from another person makes their own event', async () => {
    const cal = await kit.seedCalendar();
    const key = randomUUID();
    const { eventId } = await json(await post(key, cal));
    const eve = await addUser(kit.pg.db, 'eve');
    const them = await appOf(eve);
    // On a calendar of ours: unknown to them.
    expect((await them.send('/api/calendar/events', event(cal), key)).status).toBe(404);
    // The same shared calendar of the server, under their own account.
    const [acc] = await q(
      `INSERT INTO caldav_accounts (user_id, name, server_url, username, password)
       SELECT $1, name, server_url, username, password FROM caldav_accounts RETURNING id`,
      [eve],
    );
    const [theirs] = await q(
      "INSERT INTO calendars (account_id, user_id, url, name) VALUES ($1, $2, $3, 'Work') RETURNING id",
      [acc.id, eve, cal.url],
    );
    const res = await them.send(
      '/api/calendar/events',
      event({ calendarId: theirs.id }, { summary: 'Eve' }),
      key,
    );
    expect(res.status).toBe(200);
    expect((await json(res)).eventId).not.toBe(eventId);
    expect(kit.dav.events.size).toBe(2);
    expect(await events()).toMatchObject([{ eventId, summary: 'Planning' }]);
  });

  it('a server that stopped after storing, before the mail: the retry invites the guests', async () => {
    await mailAccount();
    const cal = await kit.seedCalendar();
    const key = randomUUID();
    const { eventId } = await json(await post(key, cal, GUEST));
    kit.deps.calendar.sent.length = 0;
    await q("UPDATE create_keys SET state = 'stored', answer = NULL, claimed_until = now()");
    expect(await json(await post(key, cal, GUEST))).toEqual({ ok: true, eventId, invitesSent: 1 });
    expect(kit.deps.calendar.sent).toHaveLength(1);
  });

  it('a server that stopped while mailing: no second mail, and the answer says it', async () => {
    await mailAccount();
    const cal = await kit.seedCalendar();
    const key = randomUUID();
    const { eventId } = await json(await post(key, cal, GUEST));
    // Still held by the try that mails.
    await q(
      "UPDATE create_keys SET state = 'mailing', answer = NULL, claimed_until = now() + interval '1 minute'",
    );
    expect((await json(await post(key, cal, GUEST))).code).toBe('busy');
    await q('UPDATE create_keys SET claimed_until = now()');
    for (let i = 0; i < 2; i++) {
      expect(await json(await post(key, cal, GUEST))).toMatchObject({
        ok: true,
        eventId,
        inviteErrorCode: 'check_sent',
      });
    }
    expect(kit.deps.calendar.sent).toHaveLength(1);
  });

  it('a mail that failed is said again by the retry', async () => {
    await mailAccount();
    const cal = await kit.seedCalendar();
    const key = randomUUID();
    kit.deps.calendar.mail.failWith = 'SMTP is down';
    const first = await json(await post(key, cal, GUEST));
    expect(first).toMatchObject({ inviteError: 'SMTP is down' });
    expect(await json(await post(key, cal, GUEST))).toEqual(first);
  });

  it('a key forgotten since: the server refuses the second event by itself, the guests get nothing', async () => {
    await mailAccount();
    const cal = await kit.seedCalendar();
    const key = randomUUID();
    const { eventId } = await json(await post(key, cal, GUEST));
    await q("UPDATE create_keys SET created_at = now() - interval '31 days'");
    const res = await post(key, cal, GUEST);
    expect(await json(res)).toMatchObject({ code: 'create_changed', id: eventId });
    expect(kit.dav.events.size).toBe(1);
    expect(kit.deps.calendar.sent).toHaveLength(1);
  });

  it('forgets the old keys of the user with each new one, and keeps no text', async () => {
    const cal = await kit.seedCalendar();
    await post(randomUUID(), cal, { summary: 'Secret plan' });
    expect(JSON.stringify(await keyRow())).not.toContain('Secret');
    await q("UPDATE create_keys SET created_at = now() - interval '31 days'");
    await post(randomUUID(), cal);
    expect(await count('create_keys')).toBe(1);
  });
});

describe('contacts.create with a key', () => {
  const ann = { displayName: 'Ann Lee', emails: [{ value: 'ann.lee@example.com', type: 'work' }] };
  const add = (key: string, body: unknown) => kit.call('POST', '/api/contacts', body, withKey(key));

  it('sent twice makes one contact and gives it back', async () => {
    const key = randomUUID();
    const first = await add(key, ann);
    expect(first.status).toBe(201);
    const again = await add(key, {
      emails: [{ type: 'work', value: 'ann.lee@example.com' }],
      displayName: 'Ann Lee ',
    });
    expect(again.status).toBe(201);
    expect(await json(again)).toEqual(await json(first));
    // Without an address nothing else would have refused the second one.
    const named = randomUUID();
    await add(named, { displayName: 'No address' });
    await add(named, { displayName: 'No address' });
    expect(await count('contacts')).toBe(2);
  });

  it('refuses a bad key, another content (with the id) and a contact deleted since', async () => {
    expect((await add('nope', ann)).status).toBe(400);
    const key = randomUUID();
    const { id } = await json(await add(key, ann));
    const changed = await add(key, { ...ann, notes: 'new' });
    expect(changed.status).toBe(409);
    expect(await json(changed)).toMatchObject({ code: 'create_changed', id });
    await kit.call('DELETE', `/api/contacts/${id}`);
    expect((await json(await add(key, ann))).code).toBe('create_gone');
    expect(await count('contacts')).toBe(0);
  });

  it('an address already there is refused as before, and the key stays free', async () => {
    await kit.call('POST', '/api/contacts', ann);
    const key = randomUUID();
    const res = await add(key, ann);
    expect(await json(res)).toEqual({ error: 'A contact with that email already exists' });
    expect((await add(key, { displayName: 'Other' })).status).toBe(201);
  });

  it('two requests at the same moment make one', async () => {
    const key = randomUUID();
    const other = await appOf(kit.userId);
    const body = { displayName: 'No address' };
    const answers = await Promise.all([
      add(key, body),
      other.send('/api/contacts', body, key),
      add(key, body),
      other.send('/api/contacts', body, key),
    ]);
    expect(answers.map((a) => a.status)).toContain(201);
    expect(answers.filter((a) => a.status !== 201 && a.status !== 409)).toEqual([]);
    expect(await count('contacts')).toBe(1);
  });

  it('the same key of another person, or for an event, touches nothing of the first', async () => {
    const key = randomUUID();
    const { id } = await json(await add(key, ann));
    const them = await appOf(await addUser(kit.pg.db, 'eve'));
    const theirs = await json(await them.send('/api/contacts', ann, key));
    expect(theirs.id).not.toBe(id);
    const res = await post(key, await kit.seedCalendar());
    expect(await json(res)).toEqual({
      error: 'This was already created, without your latest changes.',
      code: 'create_changed',
    });
    expect(kit.dav.events.size).toBe(0);
  });

  const deleteOverCarddav = async (id: string) => {
    await q('UPDATE users SET password_hash = $1', [await hashPassword('s3cret', 4)]);
    const [row] = await q('SELECT uid, address_book_id FROM contacts WHERE id = $1', [id]);
    const auth = { authorization: `Basic ${Buffer.from('ann:s3cret').toString('base64')}` };
    const path = `/carddav/${kit.userId}/${row.address_book_id}/${row.uid}.vcf`;
    expect((await kit.call('DELETE', path, undefined, auth)).status).toBe(204);
  };

  // The answer was lost after the row was made: the key is still at `sent`.
  it.each(['web', 'CardDAV'])('made without an answer, then deleted (%s): not made again', async (by) => {
    const key = randomUUID();
    const { id } = await json(await add(key, ann));
    await q("UPDATE create_keys SET state = 'sent', item_id = NULL, answer = NULL, claimed_until = now()");
    if (by === 'web') await kit.call('DELETE', `/api/contacts/${id}`);
    else await deleteOverCarddav(id);
    expect(await count('contacts')).toBe(0);
    expect((await json(await add(key, ann))).code).toBe('create_gone');
    expect(await count('contacts')).toBe(0);
  });

  it('a key forgotten since still makes no second one', async () => {
    const key = randomUUID();
    const { id } = await json(await add(key, { displayName: 'No address' }));
    await q('DELETE FROM create_keys');
    const res = await add(key, { displayName: 'No address' });
    expect(await json(res)).toMatchObject({ code: 'create_changed', id });
    expect(await count('contacts')).toBe(1);
  });
});

describe('addressBooks.createContact with a key', () => {
  const card = { formattedName: 'Ann Lee', emails: [{ value: 'ann.lee@example.com' }] };

  async function book() {
    const dav = fakeRemoteDav();
    const mine = await appOf(kit.userId, dav.clients);
    const url = dav.addBook('Friends');
    const [account] = await q(
      `INSERT INTO carddav_accounts (user_id, name, server_url, username, password)
       VALUES ($1, 'dav', $2, 'ann', $3) RETURNING id`,
      [kit.userId, `${dav.origin}/`, encrypt('pw', kit.deps.calendar.encryptionKey)],
    );
    const [row] = await q(
      'INSERT INTO carddav_books (account_id, user_id, url, name) VALUES ($1, $2, $3, $4) RETURNING id',
      [account.id, kit.userId, url, 'Friends'],
    );
    const add = (key: string, body: unknown = card) =>
      mine.send(`/api/address-books/${row.id}/contacts`, body, key);
    return { dav, mine, add, url, cards: () => dav.books.get(url)?.cards.size };
  }

  it('sent twice makes one card and gives it back with its etag', async () => {
    const { add, cards } = await book();
    const key = randomUUID();
    const first = await add(key);
    expect(first.status).toBe(201);
    const again = await add(key);
    expect(again.status).toBe(201);
    expect(await json(again)).toEqual(await json(first));
    expect(cards()).toBe(1);
    expect((await add('nope')).status).toBe(400);
  });

  // The second as a server that names its files itself: found by its UID.
  it.each([false, true])('a lost answer: the retry finds the card (renamed: %s)', async (renameCards) => {
    const { dav, add, cards } = await book();
    Object.assign(dav.state, { renameCards, losePut: true });
    const key = randomUUID();
    expect((await add(key)).status).toBe(502);
    const again = await add(key);
    expect(again.status).toBe(201);
    expect((await json(again)).formattedName).toBe('Ann Lee');
    expect(cards()).toBe(1);
  });

  it('a sync that fails does not say that the card is missing: no second one, and the key is kept', async () => {
    const { dav, add, cards, url } = await book();
    Object.assign(dav.state, { renameCards: true, losePut: true });
    const key = randomUUID();
    expect((await add(key)).status).toBe(502);
    dav.state.failBooks.add(url);
    expect((await add(key)).status).toBe(502);
    expect(cards()).toBe(1);
    dav.state.failBooks.clear();
    // Another book that fails does not hold the key.
    dav.state.failBooks.add(dav.addBook('Family'));
    expect((await add(key)).status).toBe(201);
    expect(cards()).toBe(1);
    // Known, then under another row: a failed sync does not make it `create_gone` either.
    await q('DELETE FROM carddav_cards');
    dav.state.failBooks.add(url);
    expect((await add(key)).status).toBe(502);
  });

  it('another content is refused with the id; deleted since is said so', async () => {
    const { mine, add, cards } = await book();
    const key = randomUUID();
    const { id, etag } = await json(await add(key));
    const changed = await add(key, { ...card, note: 'new' });
    expect(changed.status).toBe(409);
    expect(await json(changed)).toMatchObject({ code: 'create_changed', id });
    const path = `/api/address-books/contacts/${id}?etag=${encodeURIComponent(etag)}`;
    const gone = await mine.send(path, undefined, key, 'DELETE');
    expect(gone.status).toBe(200);
    expect((await json(await add(key))).code).toBe('create_gone');
    expect(cards()).toBe(0);
  });

  it('a key forgotten since: the server refuses the second card by itself', async () => {
    const { add, cards } = await book();
    const key = randomUUID();
    const { id } = await json(await add(key));
    await q('DELETE FROM create_keys');
    expect(await json(await add(key))).toMatchObject({ code: 'create_changed', id });
    expect(cards()).toBe(1);
  });

  it('two requests at the same moment make one card', async () => {
    const { add, cards } = await book();
    const key = randomUUID();
    const statuses = (await Promise.all([add(key), add(key), add(key)])).map((r) => r.status);
    expect(statuses).toContain(201);
    expect(statuses.filter((s) => s !== 201 && s !== 409)).toEqual([]);
    expect(cards()).toBe(1);
  });
});
