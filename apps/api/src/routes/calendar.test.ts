import { CALENDAR_COLORS } from '@plimail/contract';
import { encrypt } from '@plimail/core';
import { sql } from 'kysely';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DAV_PER_USER } from '../addressBooks/davSlots.ts';
import { createCaldavDiscovery } from '../calendar/discovery.ts';
import { MAX_PARALLEL_CALENDAR_SYNCS } from '../calendar/runtime.ts';
import { createKit, ics, type Kit } from '../calendar/testKit.ts';

let kit: Kit;
afterEach(async () => {
  vi.unstubAllEnvs();
  await kit?.runtime().idle();
  await kit?.close();
});

// biome-ignore lint/suspicious/noExplicitAny: test helper reading loosely
const json = (res: Response): Promise<any> => res.json();

const WRITE_VERBS = new Set(['PUT', 'DELETE', 'MOVE', 'MKCALENDAR', 'PROPPATCH', 'POST', 'PATCH']);
/** Requests the fake calendar server saw after `from` that would have changed it. */
const writesSince = (k: Kit, from: number) =>
  k.deps.calendar.seen.slice(from).filter((r) => WRITE_VERBS.has(r.method));
const CALDAV_OFF = {
  error: 'Calendar writes are turned off on this server (CALDAV_READ_ONLY).',
  code: 'caldav_read_only',
};

describe('accounts', () => {
  it('adds an account after discovery, starts the first sync and lists it', async () => {
    kit = await createKit();
    kit.dav.addCalendar('Work');
    const res = await kit.call('POST', '/api/calendar/accounts', {
      serverUrl: `${kit.dav.origin}/`,
      username: 'ann',
      password: 'secret',
      name: ' My calendars ',
      intervalMin: 1,
    });
    expect(res.status).toBe(200);
    const acc = await json(res);
    expect(acc).toMatchObject({ name: 'My calendars', username: 'ann', intervalMin: 5, lastError: null });
    expect(acc).not.toHaveProperty('password');
    await kit.runtime().idle();
    const list = await json(await kit.call('GET', '/api/calendar/accounts'));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: acc.id, calendarCount: 1, eventCount: 0 });
    expect(list[0].lastSyncAt).toEqual(expect.any(String));
    const stored = await kit.pg.db.selectFrom('caldav_accounts').select('password').executeTakeFirstOrThrow();
    expect(stored.password).toMatch(/^enc:v1:/);
  });

  it('adding the same login again updates the password instead of conflicting', async () => {
    kit = await createKit();
    kit.dav.addCalendar('Work');
    const body = { serverUrl: `${kit.dav.origin}/`, username: 'ann', password: 'one' };
    const first = await json(await kit.call('POST', '/api/calendar/accounts', body));
    const second = await json(await kit.call('POST', '/api/calendar/accounts', { ...body, password: 'two' }));
    expect(second.id).toBe(first.id);
    expect(await kit.pg.db.selectFrom('caldav_accounts').select('id').execute()).toHaveLength(1);
  });

  it.each([
    [{ serverUrl: 'https://x.example/' }, 'Server URL, username, and password are required'],
    [{ serverUrl: 'ftp://x.example/', username: 'a', password: 'b' }, 'Server URL must be http(s).'],
    [{ serverUrl: 'nope', username: 'a', password: 'b' }, 'Invalid server URL'],
    [{ serverUrl: 'http://x.example/', username: 'a', password: 'b' }, 'Server URL must use HTTPS.'],
    [{ serverUrl: 'https://x.example/', username: 'a', password: 'b', name: 5 }, 'Invalid name'],
  ])('refuses %j with %s', async (body, error) => {
    kit = await createKit();
    const res = await kit.call('POST', '/api/calendar/accounts', body);
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error });
  });

  it('refuses a host the transport refuses, and a server with no calendar', async () => {
    kit = await createKit();
    kit.deps.calendar.dav.blockedHosts.push('blocked.example');
    const blocked = await kit.call('POST', '/api/calendar/accounts', {
      serverUrl: 'https://blocked.example/',
      username: 'a',
      password: 'b',
    });
    expect(blocked.status).toBe(400);
    expect((await json(blocked)).error).toContain('not allowed');
    const empty = await kit.call('POST', '/api/calendar/accounts', {
      serverUrl: `${kit.dav.origin}/`,
      username: 'a',
      password: 'b',
    });
    expect(empty.status).toBe(400);
  });

  it('answers one sentence for a refused, reset or silent server, never the socket reason', async () => {
    kit = await createKit();
    const body = { serverUrl: 'https://dav.example/', username: 'a', password: 'b' };
    for (const reason of ['connect ECONNREFUSED 93.184.216.34:22', 'read ECONNRESET']) {
      kit.deps.calendar.dav.handler = () => {
        throw new TypeError('fetch failed', { cause: new Error(reason) });
      };
      const res = await kit.call('POST', '/api/calendar/accounts', body);
      expect(res.status).toBe(400);
      expect(await json(res)).toEqual({ error: 'Could not reach the CalDAV server' });
    }
    kit.deps.calendar.dav.handler = () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    };
    const slow = await kit.call('POST', '/api/calendar/accounts', body);
    expect(await json(slow)).toEqual({ error: 'Could not reach the CalDAV server' });
  });

  it('switches the reminders of a whole account off and on', async () => {
    kit = await createKit();
    const { accountId, calendarId } = await kit.seedCalendar();
    const off = await kit.call('PATCH', `/api/calendar/accounts/${accountId}`, { reminders: false });
    expect(await json(off)).toMatchObject({ id: accountId, reminders: false });
    expect((await json(await kit.call('GET', '/api/calendar/accounts')))[0]).toMatchObject({
      reminders: false,
    });
    expect(await json(await kit.call('GET', '/api/calendar/calendars'))).toMatchObject([
      { id: calendarId, reminders: true, accountReminders: false },
    ]);
    const on = await kit.call('PATCH', `/api/calendar/accounts/${accountId}`, { reminders: true });
    expect(await json(on)).toMatchObject({ reminders: true });
    expect(await mutes('caldav_account_reminder_mutes')).toEqual([]);
  });

  it('patches the name, interval and password; unknown or malformed ids are 404', async () => {
    kit = await createKit();
    const { accountId } = await kit.seedCalendar();
    const res = await kit.call('PATCH', `/api/calendar/accounts/${accountId}`, {
      name: ' Renamed ',
      intervalMin: 99999,
      password: 'new',
    });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ name: 'Renamed', intervalMin: 1440 });
    const row = await kit.pg.db.selectFrom('caldav_accounts').select('password').executeTakeFirstOrThrow();
    expect(row.password).not.toBe(encrypt('pw', kit.deps.calendar.encryptionKey));
    expect((await kit.call('PATCH', '/api/calendar/accounts/not-a-uuid', {})).status).toBe(404);
    expect(
      (await kit.call('PATCH', '/api/calendar/accounts/00000000-0000-4000-8000-000000000000', {})).status,
    ).toBe(404);
  });

  it('syncs on demand and reports a failing server as ok:false with status 200', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    kit.dav.seed(cal.url, 'a.ics', ics({ uid: 'a' }));
    const res = await kit.call('POST', `/api/calendar/accounts/${cal.accountId}/sync`);
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.ok).toBe(true);
    expect(body.account.eventCount).toBe(1);
    kit.deps.calendar.dav.handler = () => new Response('', { status: 500 });
    const failing = await json(await kit.call('POST', `/api/calendar/accounts/${cal.accountId}/sync`));
    expect(failing.ok).toBe(false);
    expect(failing.error).toEqual(expect.any(String));
    expect(failing.account.lastError).toBe(failing.error);
  });

  it('answers 409 while a sync of the account is running', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    let release: () => void = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    const handler = kit.dav.handler;
    kit.deps.calendar.dav.handler = async (req) => {
      await held;
      return handler(req);
    };
    const first = kit.call('POST', `/api/calendar/accounts/${cal.accountId}/sync`);
    await new Promise((r) => setTimeout(r, 50));
    const second = await kit.call('POST', `/api/calendar/accounts/${cal.accountId}/sync`);
    expect(second.status).toBe(409);
    expect(await json(second)).toEqual({ error: 'A sync is already in progress' });
    release();
    expect((await first).status).toBe(200);
  });

  it('removes an account with its calendars and events', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    await kit.seedEvent(cal, 'a.ics', ics({ uid: 'a' }));
    expect((await kit.call('DELETE', `/api/calendar/accounts/${cal.accountId}`)).status).toBe(200);
    expect(await kit.pg.db.selectFrom('calendar_events').select('id').execute()).toHaveLength(0);
    expect((await kit.call('DELETE', `/api/calendar/accounts/${cal.accountId}`)).status).toBe(404);
  });

  it('another user cannot see or change an account', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    const other = await kit.pg.db
      .insertInto('users')
      .values({ username: 'bob' })
      .returning('id')
      .executeTakeFirstOrThrow();
    kit.deps.users.add(other.id);
    const { loginCookie } = await import('../testing.ts');
    const cookie = await loginCookie(kit.deps, { userId: other.id });
    const res = await kit.app.request(`/api/calendar/accounts/${cal.accountId}`, {
      method: 'DELETE',
      headers: { cookie, 'X-Requested-With': 'Plimail' },
    });
    expect(res.status).toBe(404);
    expect(await json(await kit.app.request('/api/calendar/accounts', { headers: { cookie } }))).toEqual([]);
  });
});

describe('mail accounts', () => {
  async function mailAccount(over: Record<string, unknown> = {}) {
    const row = await kit.pg.db
      .insertInto('email_accounts')
      .values({
        user_id: kit.userId,
        name: 'Ann',
        email_address: 'ann@example.org',
        imap_host: 'dav.example.org',
        smtp_host: 'smtp.example.org',
        auth_user: 'ann',
        auth_pass: encrypt('mailpw', kit.deps.calendar.encryptionKey) as string,
        ...over,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  }

  it('lists the accounts whose password can open a calendar', async () => {
    kit = await createKit();
    const id = await mailAccount();
    await mailAccount({ name: 'oauth', email_address: 'o@example.org', oauth_provider: 'google' });
    await mailAccount({ name: 'nopass', email_address: 'n@example.org', auth_pass: null });
    const list = await json(await kit.call('GET', '/api/calendar/mail-accounts'));
    expect(list).toEqual([
      { id, email: 'ann@example.org', host: 'dav.example.org', username: 'ann', connected: false },
    ]);
  });

  it('adds an account from a mail account on its own host and names it after the address', async () => {
    kit = await createKit();
    kit.dav.addCalendar('Work');
    const id = await mailAccount();
    const res = await kit.call('POST', '/api/calendar/accounts/from-mail', { accountId: id });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ name: 'ann@example.org', username: 'ann' });
    expect(kit.deps.calendar.seen.every((r) => r.url.startsWith('https://dav.example.org'))).toBe(true);
    const list = await json(await kit.call('GET', '/api/calendar/mail-accounts'));
    expect(list[0].connected).toBe(true);
  });

  it('answers no_caldav when no mail host serves CalDAV, and 404 for a foreign or malformed id', async () => {
    kit = await createKit();
    const id = await mailAccount();
    kit.deps.calendar.dav.handler = () => new Response('', { status: 404 });
    const res = await kit.call('POST', '/api/calendar/accounts/from-mail', { accountId: id });
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('no_caldav');
    expect((await kit.call('POST', '/api/calendar/accounts/from-mail', { accountId: 'nope' })).status).toBe(
      404,
    );
  });

  it('sends a mail password only to the mail account hosts', async () => {
    kit = await createKit();
    const id = await mailAccount();
    const res = await kit.call('POST', '/api/calendar/accounts', {
      serverUrl: 'https://elsewhere.example/',
      mailAccountId: id,
    });
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('mail_password_host');
    expect(kit.deps.calendar.seen).toHaveLength(0);
    const both = await kit.call('POST', '/api/calendar/accounts', {
      serverUrl: 'https://dav.example.org/',
      mailAccountId: id,
      password: 'x',
    });
    expect((await json(both)).error).toBe('Send either a password or a mail account, not both');
  });

  it('finds the CalDAV host through the real discovery (SRV), with a fake DNS and no network', async () => {
    kit = await createKit();
    kit.dav.addCalendar('Work');
    const id = await mailAccount({ imap_host: 'imap.example.org' });
    const dav = new URL(kit.dav.origin);
    kit.deps.calendar.caldavUrlFor = createCaldavDiscovery(
      {
        ...kit.deps.mailAccounts,
        discoveryDns: {
          ...kit.deps.mailAccounts.discoveryDns,
          resolveSrv: async (n) =>
            n === '_caldavs._tcp.example.org'
              ? [{ name: dav.hostname, port: Number(dav.port) || 443, priority: 0, weight: 0 }]
              : [],
          resolveTxt: async () => [],
        },
      },
      kit.deps.calendar.transport.validateHost,
    );
    const res = await kit.call('POST', '/api/calendar/accounts', {
      serverUrl: `${kit.dav.origin}/`,
      mailAccountId: id,
    });
    expect(res.status).toBe(200);
    const other = await kit.call('POST', '/api/calendar/accounts', {
      serverUrl: 'https://elsewhere.example/',
      mailAccountId: id,
    });
    expect((await json(other)).code).toBe('mail_password_host');
  });

  it('knows a CalDAV host the address publishes (looked up server-side)', async () => {
    kit = await createKit();
    kit.dav.addCalendar('Work');
    const id = await mailAccount({ imap_host: 'imap.example.org' });
    kit.deps.calendar.caldavUrlFor = async () => `${kit.dav.origin}/dav/`;
    const res = await kit.call('POST', '/api/calendar/accounts', {
      serverUrl: `${kit.dav.origin}/`,
      mailAccountId: id,
    });
    expect(res.status).toBe(200);
  });
});

/** The rows of a reminder mute table (not in the generated database types: written with raw SQL). */
const mutes = async (table: 'calendar_reminder_mutes' | 'caldav_account_reminder_mutes') =>
  (await sql<Record<string, string>>`SELECT * FROM ${sql.table(table)}`.execute(kit.pg.db)).rows;

describe('calendars', () => {
  it('lists calendars with the fallback colour, and ignored ones only with all=1', async () => {
    kit = await createKit();
    const a = await kit.seedCalendar({ name: 'Work' });
    const b = await kit.seedCalendar({ name: 'Home', accountId: a.accountId });
    await kit.pg.db.updateTable('calendars').set({ ignored: true }).where('id', '=', b.calendarId).execute();
    const visible = await json(await kit.call('GET', '/api/calendar/calendars'));
    expect(visible).toEqual([
      {
        id: a.calendarId,
        accountId: a.accountId,
        accountName: 'Account',
        name: 'Work',
        serverName: 'Work',
        displayName: null,
        ignored: false,
        color: '#6366f1',
        visible: true,
        readOnly: false,
        reminders: true,
        accountReminders: true,
        // The fallback colour is not in the palette: an event may wear any palette colour.
        eventColors: [...CALENDAR_COLORS],
      },
    ]);
    expect(await json(await kit.call('GET', '/api/calendar/calendars?all=1'))).toHaveLength(2);
  });

  it('updates colour, visibility and display name; refuses a bad colour', async () => {
    kit = await createKit();
    const a = await kit.seedCalendar();
    const res = await kit.call('PATCH', `/api/calendar/calendars/${a.calendarId}`, {
      color: '#00ff00',
      visible: false,
      displayName: ' Team\r\nplan ',
    });
    expect(await json(res)).toMatchObject({
      color: '#00ff00',
      visible: false,
      name: 'Team plan',
      displayName: 'Team plan',
    });
    const cleared = await json(
      await kit.call('PATCH', `/api/calendar/calendars/${a.calendarId}`, { displayName: '' }),
    );
    expect(cleared).toMatchObject({ name: 'Work', displayName: null });
    const bad = await kit.call('PATCH', `/api/calendar/calendars/${a.calendarId}`, { color: 'red' });
    expect(bad.status).toBe(400);
    expect(await json(bad)).toEqual({ error: 'Invalid color' });
    expect((await kit.call('PATCH', '/api/calendar/calendars/zzz', {})).status).toBe(404);
  });

  it('switches the reminders of a calendar off and on, without touching its other settings', async () => {
    kit = await createKit();
    const a = await kit.seedCalendar({ name: 'Work' });
    const b = await kit.seedCalendar({ name: 'Home', accountId: a.accountId });
    const patch = (id: string, body: object) => kit.call('PATCH', `/api/calendar/calendars/${id}`, body);
    const off = await patch(a.calendarId, { reminders: false });
    expect(off.status).toBe(200);
    expect(await json(off)).toMatchObject({ reminders: false, accountReminders: true, visible: true });
    // Switching it off twice keeps one mute; the other calendar of the account is not touched.
    await patch(a.calendarId, { reminders: false });
    expect(await mutes('calendar_reminder_mutes')).toMatchObject([{ calendar_id: a.calendarId }]);
    const list = await json(await kit.call('GET', '/api/calendar/calendars'));
    expect(list.map((c: { name: string; reminders: boolean }) => [c.name, c.reminders])).toEqual(
      expect.arrayContaining([
        ['Work', false],
        ['Home', true],
      ]),
    );
    expect(await json(await patch(a.calendarId, { visible: false }))).toMatchObject({ reminders: false });
    expect(await json(await patch(a.calendarId, { reminders: true }))).toMatchObject({ reminders: true });
    expect(await mutes('calendar_reminder_mutes')).toEqual([]);
    expect((await patch(b.calendarId, { reminders: 'no' })).status).toBe(400);
  });

  it('does not mute the calendar of another user', async () => {
    kit = await createKit();
    const a = await kit.seedCalendar();
    const other = await kit.pg.db
      .insertInto('users')
      .values({ username: 'eve' })
      .returning('id')
      .executeTakeFirstOrThrow();
    kit.deps.users.add(other.id);
    const { loginCookie } = await import('../testing.ts');
    const cookie = await loginCookie(kit.deps, { userId: other.id });
    const headers = { cookie, 'X-Requested-With': 'Plimail', 'content-type': 'application/json' };
    const body = JSON.stringify({ reminders: false });
    const res = await kit.app.request(`/api/calendar/calendars/${a.calendarId}`, {
      method: 'PATCH',
      headers,
      body,
    });
    expect(res.status).toBe(404);
    const acc = await kit.app.request(`/api/calendar/accounts/${a.accountId}`, {
      method: 'PATCH',
      headers,
      body,
    });
    expect(acc.status).toBe(404);
    expect(await mutes('caldav_account_reminder_mutes')).toEqual([]);
    expect(await mutes('calendar_reminder_mutes')).toEqual([]);
  });

  it('ignoring a calendar deletes its local events; un-ignoring syncs the account again', async () => {
    kit = await createKit();
    const a = await kit.seedCalendar();
    await kit.seedEvent(a, 'a.ics', ics({ uid: 'a' }));
    await kit.pg.db.updateTable('calendars').set({ ctag: 'old' }).execute();
    await kit.call('PATCH', `/api/calendar/calendars/${a.calendarId}`, { ignored: true });
    expect(await kit.pg.db.selectFrom('calendar_events').select('id').execute()).toHaveLength(0);
    const row = await kit.pg.db.selectFrom('calendars').select(['ignored', 'ctag']).executeTakeFirstOrThrow();
    expect(row).toEqual({ ignored: true, ctag: null });
    kit.dav.seed(a.url, 'a.ics', ics({ uid: 'a' }));
    await kit.call('PATCH', `/api/calendar/calendars/${a.calendarId}`, { ignored: false });
    await kit.runtime().idle();
    expect(await kit.pg.db.selectFrom('calendar_events').select('id').execute()).toHaveLength(1);
  });
});

const range = '?from=2099-03-01T00:00:00Z&to=2099-03-08T00:00:00Z';

describe('listing and searching events', () => {
  it('expands occurrences, with the user as organizer or invitee', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    await kit.pg.db
      .insertInto('email_accounts')
      .values({ user_id: kit.userId, name: 'Ann', email_address: 'ann@example.org' })
      .execute();
    await kit.seedEvent(
      cal,
      'a.ics',
      ics({
        uid: 'a',
        summary: 'Weekly',
        extra: ['RRULE:FREQ=DAILY;COUNT=3'],
        organizer: 'ann@example.org',
        attendees: [{ email: 'bob@example.org' }],
      }),
    );
    await kit.seedEvent(
      cal,
      'b.ics',
      ics({
        uid: 'b',
        summary: 'Lunch',
        start: '20990302T120000Z',
        end: '20990302T130000Z',
        organizer: 'bob@example.org',
        attendees: [{ email: 'ann@example.org', partstat: 'TENTATIVE' }],
      }),
    );
    const res = await kit.call('GET', `/api/calendar/events${range}&tz=Europe/Zurich`);
    expect(res.status).toBe(200);
    const { events } = await json(res);
    expect(events).toHaveLength(4);
    const weekly = events.filter((e: { summary: string }) => e.summary === 'Weekly');
    expect(weekly.map((e: { start: string }) => e.start)).toEqual([
      '2099-03-01T09:00:00.000Z',
      '2099-03-02T09:00:00.000Z',
      '2099-03-03T09:00:00.000Z',
    ]);
    expect(weekly[0]).toMatchObject({
      organizerIsMe: true,
      myStatus: null,
      isRecurring: true,
      recurrence: { freq: 'DAILY', interval: 1, until: null, count: 3 },
      calendarId: cal.calendarId,
      readOnly: false,
    });
    expect(weekly[0].id).toBe(`${weekly[0].eventId}:${weekly[0].recurrenceId}`);
    const lunch = events.find((e: { summary: string }) => e.summary === 'Lunch');
    expect(lunch).toMatchObject({ organizerIsMe: false, myStatus: 'TENTATIVE', recurrenceId: null });
  });

  it('leaves out hidden and ignored calendars and events outside the window', async () => {
    kit = await createKit();
    const a = await kit.seedCalendar({ name: 'A' });
    const b = await kit.seedCalendar({ name: 'B', accountId: a.accountId });
    const c = await kit.seedCalendar({ name: 'C', accountId: a.accountId });
    await kit.seedEvent(a, 'a.ics', ics({ uid: 'a' }));
    await kit.seedEvent(b, 'b.ics', ics({ uid: 'b' }));
    await kit.seedEvent(c, 'c.ics', ics({ uid: 'c' }));
    await kit.seedEvent(
      a,
      'late.ics',
      ics({ uid: 'late', start: '20991201T090000Z', end: '20991201T100000Z' }),
    );
    await kit.pg.db.updateTable('calendars').set({ visible: false }).where('id', '=', b.calendarId).execute();
    await kit.pg.db.updateTable('calendars').set({ ignored: true }).where('id', '=', c.calendarId).execute();
    const { events } = await json(await kit.call('GET', `/api/calendar/events${range}`));
    expect(events.map((e: { calendarId: string }) => e.calendarId)).toEqual([a.calendarId]);
  });

  it('says so when an answer cannot hold every occurrence, and keeps the ordinary events', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    const upTo = (n: number) => Array.from({ length: n }, (_, i) => i).join(',');
    const everyMinute = `RRULE:FREQ=DAILY;BYHOUR=${upTo(24)};BYMINUTE=${upTo(60)}`;
    for (let i = 0; i < 8; i++) {
      await kit.seedEvent(cal, `dense${i}.ics`, ics({ uid: `dense${i}`, extra: [everyMinute] }));
    }
    await kit.seedEvent(cal, 'plain.ics', ics({ uid: 'plain', summary: 'Plain' }));
    const body = await json(await kit.call('GET', `/api/calendar/events${range}`));
    expect(body.truncated).toBe(true);
    expect(body.events.length).toBeLessThanOrEqual(24_500);
    expect(body.events.some((e: { summary: string }) => e.summary === 'Plain')).toBe(true);
  });

  it('skips a resource it cannot parse instead of failing', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    await kit.seedEvent(cal, 'a.ics', ics({ uid: 'a' }));
    const ok = await kit.seedEvent(cal, 'b.ics', ics({ uid: 'b' }));
    await kit.pg.db
      .updateTable('calendar_events')
      .set({ ical: 'garbage' })
      .where('id', '=', ok.eventId)
      .execute();
    const res = await kit.call('GET', `/api/calendar/events${range}`);
    expect(res.status).toBe(200);
    expect((await json(res)).events).toHaveLength(1);
  });

  it.each([
    ['', 'Invalid date range'],
    ['?from=2099-03-08T00:00:00Z&to=2099-03-01T00:00:00Z', 'Invalid date range'],
    ['?from=x&to=y', 'Invalid date range'],
    ['?from=2099-01-01T00:00:00Z&to=2100-03-01T00:00:00Z', 'Date range too large'],
  ])('refuses the range %s', async (qs, error) => {
    kit = await createKit();
    const res = await kit.call('GET', `/api/calendar/events${qs}`);
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error });
  });

  it('searches without regard to case or accents, upcoming first, one hit per event', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    const at = (days: number) =>
      `${new Date(Date.now() + days * 86400000).toISOString().slice(0, 10).replaceAll('-', '')}T090000Z`;
    await kit.seedEvent(
      cal,
      'a.ics',
      ics({
        uid: 'a',
        summary: 'Réunion équipe',
        start: at(2),
        end: at(2).replace('09', '10'),
        extra: ['RRULE:FREQ=DAILY'],
      }),
    );
    await kit.seedEvent(
      cal,
      'b.ics',
      ics({ uid: 'b', summary: 'Dentist', start: at(5), end: at(5).replace('09', '10') }),
    );
    const res = await kit.call('GET', `/api/calendar/events/search?q=${encodeURIComponent('REUNION')}`);
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.truncated).toBe(false);
    expect(body.events).toHaveLength(1);
    expect(body.events[0]).toMatchObject({ summary: 'Réunion équipe', upcoming: true });
    const none = await json(await kit.call('GET', '/api/calendar/events/search?q=zzzz'));
    expect(none.events).toEqual([]);
  });

  it('refuses a short search and limits to 60 a minute', async () => {
    kit = await createKit();
    for (const q of ['', 'a', ' a ']) {
      const res = await kit.call('GET', `/api/calendar/events/search?q=${encodeURIComponent(q)}`);
      expect(res.status).toBe(400);
      expect(await json(res)).toEqual({ error: 'Invalid search' });
    }
    // Trimmed before the length check: padding does not count.
    const padded = await kit.call(
      'GET',
      `/api/calendar/events/search?q=${encodeURIComponent(`zz${' '.repeat(250)}`)}`,
    );
    expect(padded.status).toBe(200);
    let last: Response | undefined;
    for (let i = 0; i < 61; i++) last = await kit.call('GET', '/api/calendar/events/search?q=zzzz');
    expect(last?.status).toBe(429);
    expect(Number(last?.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await json(last as Response)).toEqual({ error: 'Too many searches, try again in a minute' });
  });
});

const ME = 'ann@example.org';
async function mailAccount(k: Kit, email = ME) {
  const row = await k.pg.db
    .insertInto('email_accounts')
    .values({ user_id: k.userId, name: 'Ann', email_address: email, sender_name: 'Ann' })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}
const create = (cal: { calendarId: string }, over: Record<string, unknown> = {}) => ({
  calendarId: cal.calendarId,
  summary: 'Planning',
  start: '2099-03-01T09:00:00.000Z',
  end: '2099-03-01T10:00:00.000Z',
  ...over,
});

describe('due reminders', () => {
  const window = (from: string, to: string, tz?: string) =>
    `/api/calendar/reminders/due?from=${from}&to=${to}${tz ? `&tz=${tz}` : ''}`;
  const alarm = (trigger: string) => ['BEGIN:VALARM', 'ACTION:DISPLAY', trigger, 'END:VALARM'];
  // The VALARMs alone: the default reminder (60 min unless set) is tested in calendarReminders.test.ts.
  const alarmsOnly = () => kit.call('PATCH', '/api/auth/preferences', { eventReminderMinutes: 0 });

  it('lists the reminders due in the window, series expanded, sorted, with their keys', async () => {
    kit = await createKit();
    await alarmsOnly();
    const cal = await kit.seedCalendar();
    const one = await kit.seedEvent(
      cal,
      'a.ics',
      ics({ uid: 'a', summary: 'Dentist', extra: ['LOCATION:Bern', ...alarm('TRIGGER:-PT15M')] }),
    );
    const daily = await kit.seedEvent(
      cal,
      'b.ics',
      ics({
        uid: 'b',
        summary: 'Standup',
        start: '20990228T080000Z',
        end: '20990228T081500Z',
        extra: ['RRULE:FREQ=DAILY;COUNT=5', ...alarm('TRIGGER:-PT5M')],
      }),
    );
    await kit.seedEvent(cal, 'c.ics', ics({ uid: 'c', summary: 'No alarm' }));
    const res = await kit.call('GET', window('2099-03-01T00:00:00Z', '2099-03-02T00:00:00Z'));
    expect(res.status).toBe(200);
    const { reminders } = await json(res);
    expect(reminders).toEqual([
      {
        key: `${daily.eventId}|2099-03-01T08:00:00Z|${Date.parse('2099-03-01T07:55:00Z') / 60_000}`,
        eventId: daily.eventId,
        calendarId: cal.calendarId,
        recurrenceId: '2099-03-01T08:00:00Z',
        summary: 'Standup',
        location: null,
        allDay: false,
        start: '2099-03-01T08:00:00.000Z',
        end: '2099-03-01T08:15:00.000Z',
        at: '2099-03-01T07:55:00.000Z',
      },
      {
        key: `${one.eventId}||${Date.parse('2099-03-01T08:45:00Z') / 60_000}`,
        eventId: one.eventId,
        calendarId: cal.calendarId,
        recurrenceId: null,
        summary: 'Dentist',
        location: 'Bern',
        allDay: false,
        start: '2099-03-01T09:00:00.000Z',
        end: '2099-03-01T10:00:00.000Z',
        at: '2099-03-01T08:45:00.000Z',
      },
    ]);
  });

  it('finds a reminder days before its event, and starts an all-day event at midnight of tz', async () => {
    kit = await createKit();
    await alarmsOnly();
    const cal = await kit.seedCalendar();
    await kit.seedEvent(cal, 'a.ics', ics({ uid: 'a', extra: alarm('TRIGGER:-P20D') }));
    await kit.seedEvent(
      cal,
      'b.ics',
      ics({ uid: 'b', start: '20990209', end: '20990210', extra: alarm('TRIGGER:-PT1H') }).replace(
        /DTSTART:(\d+)\r\nDTEND:(\d+)/,
        'DTSTART;VALUE=DATE:$1\r\nDTEND;VALUE=DATE:$2',
      ),
    );
    const { reminders } = await json(
      await kit.call('GET', window('2099-02-08T00:00:00Z', '2099-02-10T00:00:00Z', 'Europe/Zurich')),
    );
    expect(reminders.map((r: { at: string }) => r.at)).toEqual([
      '2099-02-08T22:00:00.000Z',
      '2099-02-09T09:00:00.000Z',
    ]);
    expect(reminders[0]).toMatchObject({ allDay: true, start: '2099-02-09', end: '2099-02-10' });
  });

  it('reads only the user’s events in visible calendars, and skips what it cannot parse', async () => {
    kit = await createKit();
    await alarmsOnly();
    const a = await kit.seedCalendar({ name: 'A' });
    const hidden = await kit.seedCalendar({ name: 'B', accountId: a.accountId });
    await kit.seedEvent(a, 'a.ics', ics({ uid: 'a', extra: alarm('TRIGGER:-PT15M') }));
    const broken = await kit.seedEvent(a, 'x.ics', ics({ uid: 'x', extra: alarm('TRIGGER:-PT15M') }));
    await kit.pg.db
      .updateTable('calendar_events')
      .set({ ical: 'BEGIN:VALARM garbage' })
      .where('id', '=', broken.eventId)
      .execute();
    await kit.seedEvent(hidden, 'b.ics', ics({ uid: 'b', extra: alarm('TRIGGER:-PT15M') }));
    await kit.pg.db
      .updateTable('calendars')
      .set({ visible: false })
      .where('id', '=', hidden.calendarId)
      .execute();

    // Bob has the same event in his own calendar: Ann never sees it, and Bob sees only his.
    const bob = await kit.pg.db
      .insertInto('users')
      .values({ username: 'bob', preferences: sql`'{"eventReminderMinutes":0}'::jsonb` })
      .returning('id')
      .executeTakeFirstOrThrow();
    kit.deps.users.add(bob.id);
    const bobAccount = await kit.pg.db
      .insertInto('caldav_accounts')
      .values({
        user_id: bob.id,
        name: 'Bob',
        server_url: `${kit.dav.origin}/`,
        username: 'bob',
        password: 'x',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const bobCal = await kit.pg.db
      .insertInto('calendars')
      .values({ account_id: bobAccount.id, user_id: bob.id, url: `${kit.dav.origin}/bob/`, name: 'Bob' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const { upsertEvent } = await import('../calendar/store.ts');
    const bobEvent = await upsertEvent(kit.pg.db, {
      calendarId: bobCal.id,
      userId: bob.id,
      href: `${kit.dav.origin}/bob/a.ics`,
      etag: null,
      ical: ics({ uid: 'a', extra: alarm('TRIGGER:-PT15M') }),
    });

    const path = window('2099-03-01T00:00:00Z', '2099-03-02T00:00:00Z');
    const ann = (await json(await kit.call('GET', path))).reminders;
    expect(ann.map((r: { calendarId: string }) => r.calendarId)).toEqual([a.calendarId]);
    const { loginCookie } = await import('../testing.ts');
    const cookie = await loginCookie(kit.deps, { userId: bob.id });
    const theirs = (await json(await kit.app.request(path, { headers: { cookie } }))).reminders;
    expect(theirs.map((r: { eventId: string }) => r.eventId)).toEqual([bobEvent]);
  });

  it.each([
    ['', 'Invalid date range'],
    ['?from=2099-03-08T00:00:00Z&to=2099-03-01T00:00:00Z', 'Invalid date range'],
    ['?from=x&to=y', 'Invalid date range'],
    ['?from=2099-01-01T00:00:00Z&to=2099-03-01T00:00:00Z', 'Date range too large'],
  ])('refuses the range %s', async (qs, error) => {
    kit = await createKit();
    const res = await kit.call('GET', `/api/calendar/reminders/due${qs}`);
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error });
  });
});

describe('creating events', () => {
  it('creates on the server first, stores what it holds and returns the id', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    const res = await kit.call(
      'POST',
      '/api/calendar/events',
      create(cal, { timezone: 'Europe/Zurich', reminderMinutes: 10 }),
    );
    expect(res.status).toBe(200);
    const { eventId, ...rest } = await json(res);
    expect(rest).toEqual({ ok: true });
    const put = kit.deps.calendar.seen.find((r) => r.method === 'PUT');
    expect(put?.headers['If-None-Match']).toBe('*');
    expect(put?.url).toMatch(/\/work\/[0-9a-f-]+\.ics$/);
    expect(put?.body).toContain('BEGIN:VTIMEZONE');
    const row = await kit.pg.db.selectFrom('calendar_events').selectAll().executeTakeFirstOrThrow();
    expect(row.id).toBe(eventId);
    expect(row.etag).toBe('"v1"');
    const { events } = await json(await kit.call('GET', `/api/calendar/events${range}`));
    expect(events[0]).toMatchObject({ summary: 'Planning', timezone: 'Europe/Zurich', reminderMinutes: 10 });
  });

  it('answers 404 for an unknown, ignored or malformed calendar and 403 for a read-only one', async () => {
    kit = await createKit();
    const ro = await kit.seedCalendar({ readOnly: true });
    expect((await kit.call('POST', '/api/calendar/events', create({ calendarId: 'nope' }))).status).toBe(404);
    const ro403 = await kit.call('POST', '/api/calendar/events', create(ro));
    expect(ro403.status).toBe(403);
    expect(await json(ro403)).toEqual({ error: 'This calendar is read-only', code: 'read_only' });
    await kit.pg.db.updateTable('calendars').set({ read_only: false, ignored: true }).execute();
    const ignored = await kit.call('POST', '/api/calendar/events', create(ro));
    expect(await json(ignored)).toEqual({ error: 'Calendar not found' });
  });

  it.each([
    [{ summary: 5 }, 'Invalid title'],
    [{ start: 'x' }, 'Invalid dates'],
    [{ end: '2099-02-01T00:00:00Z' }, 'The end must be after the start'],
    [{ allDay: true, start: '2099-03-01', end: '2099-03-01' }, 'The end must be after the start'],
    [{ allDay: true, start: '2099-03-01T00:00:00Z', end: '2099-03-02' }, 'Invalid dates'],
    [{ timezone: 'Mars/Base' }, 'Invalid time zone'],
    [{ recurrence: { freq: 'HOURLY' } }, 'Invalid recurrence'],
    [{ recurrence: { freq: 'DAILY', until: '2099/01/01' } }, 'Invalid recurrence'],
    [{ attendees: 'bob' }, 'Invalid attendees'],
    [{ reminderMinutes: -1 }, 'Invalid reminder'],
  ])('refuses %j with %s', async (over, error) => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    const res = await kit.call('POST', '/api/calendar/events', create(cal, over));
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error });
    expect(kit.deps.calendar.seen.filter((r) => r.method === 'PUT')).toHaveLength(0);
  });

  it.each([[[{ email: 5 }]], [[{ name: 'No address' }]], [['bob@example.org']], [[null]]])(
    'flags an attendee that is not an object with an email, %j, as the old route did',
    async (attendees) => {
      kit = await createKit();
      const cal = await kit.seedCalendar();
      const res = await kit.call('POST', '/api/calendar/events', create(cal, { attendees }));
      expect(res.status).toBe(400);
      expect(await json(res)).toEqual({ error: 'Invalid attendee address', code: 'bad_attendee' });
      const name = await kit.call(
        'POST',
        '/api/calendar/events',
        create(cal, { attendees: [{ email: 'bob@example.org', name: 5 }] }),
      );
      expect(await json(name)).toEqual({ error: 'Invalid attendees' });
    },
  );

  it('answers 404 for a malformed id before it reads the body, on every route with an :id', async () => {
    kit = await createKit();
    const bad = 'not-a-uuid';
    const cases: [string, string, unknown][] = [
      ['PATCH', `/api/calendar/accounts/${bad}`, { name: 5 }],
      ['PATCH', `/api/calendar/calendars/${bad}`, { visible: 'no' }],
      ['PATCH', `/api/calendar/events/${bad}`, { summary: 5 }],
      ['DELETE', `/api/calendar/events/${bad}`, { timezone: 5 }],
      ['POST', `/api/calendar/events/${bad}/reply`, { status: 'NO' }],
    ];
    for (const [method, path, body] of cases) {
      const res = await kit.call(method, path, body);
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(await json(res)).toEqual({ error: 'Not found' });
    }
  });

  it('flags a bad attendee address with its code, and drops duplicates', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    const bad = await kit.call(
      'POST',
      '/api/calendar/events',
      create(cal, { attendees: [{ email: 'not an address' }] }),
    );
    expect(await json(bad)).toEqual({ error: 'Invalid attendee address', code: 'bad_attendee' });
  });

  it('mails a REQUEST to the attendees when the server does not schedule', async () => {
    kit = await createKit();
    await mailAccount(kit);
    const cal = await kit.seedCalendar();
    const res = await kit.call(
      'POST',
      '/api/calendar/events',
      create(cal, {
        attendees: [{ email: ' Bob@Example.org ', name: 'Bob' }, { email: 'bob@example.org' }],
        timezone: 'Europe/Zurich',
        lang: 'en',
      }),
    );
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ ok: true, invitesSent: 1 });
    const [mail] = kit.deps.calendar.sent;
    expect(mail).toMatchObject({
      to: ['bob@example.org'],
      from: { address: ME },
      icalEvent: { method: 'REQUEST', filename: 'invite.ics' },
    });
    expect(mail?.icalEvent.content).toContain('ORGANIZER');
    expect(mail?.text).toContain('Planning');
    expect(mail?.icalEvent.content).not.toContain('VALARM');
  });

  it('mails no REQUEST while sending is off: the event stands, the code says why', async () => {
    kit = await createKit();
    await mailAccount(kit);
    const cal = await kit.seedCalendar();
    vi.stubEnv('SMTP_DISABLED', '1');
    const res = await kit.call(
      'POST',
      '/api/calendar/events',
      create(cal, { attendees: [{ email: 'bob@example.org' }] }),
    );
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({
      ok: true,
      inviteError: 'Sending mail is turned off on this server (SMTP_DISABLED).',
      inviteErrorCode: 'smtp_disabled',
    });
    expect(kit.deps.calendar.sent).toHaveLength(0);
  });

  it('answers 503 while calendar writes are off: nothing sent to the server, nothing stored', async () => {
    kit = await createKit();
    await mailAccount(kit);
    const cal = await kit.seedCalendar();
    const seen = kit.deps.calendar.seen.length;
    vi.stubEnv('CALDAV_READ_ONLY', '1');
    const res = await kit.call(
      'POST',
      '/api/calendar/events',
      create(cal, { attendees: [{ email: 'bob@example.org' }] }),
    );
    expect(res.status).toBe(503);
    expect(await json(res)).toEqual(CALDAV_OFF);
    expect(writesSince(kit, seen)).toEqual([]);
    expect(kit.deps.calendar.seen).toHaveLength(seen);
    expect(await kit.pg.db.selectFrom('calendar_events').selectAll().execute()).toEqual([]);
    expect(kit.deps.calendar.sent).toHaveLength(0);
  });

  it('leaves invitations to a scheduling server', async () => {
    kit = await createKit({ schedules: [ME] });
    await mailAccount(kit);
    const cal = await kit.seedCalendar();
    const res = await kit.call(
      'POST',
      '/api/calendar/events',
      create(cal, { attendees: [{ email: 'bob@example.org' }] }),
    );
    expect(await json(res)).toMatchObject({ ok: true });
    expect(kit.deps.calendar.sent).toHaveLength(0);
    const put = kit.deps.calendar.seen.find((r) => r.method === 'PUT');
    expect(put?.body).toContain('ORGANIZER');
  });

  it('refuses with no_sender when no mail account sends for the organizer, and reports a mail failure beside the success', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    const res = await kit.call(
      'POST',
      '/api/calendar/events',
      create(cal, { attendees: [{ email: 'bob@example.org' }] }),
    );
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('no_sender');
    await mailAccount(kit);
    kit.deps.calendar.mail.failWith = 'SMTP is down';
    const failed = await json(
      await kit.call(
        'POST',
        '/api/calendar/events',
        create(cal, { attendees: [{ email: 'bob@example.org' }] }),
      ),
    );
    expect(failed).toMatchObject({ ok: true, inviteError: 'SMTP is down' });
    expect(failed.invitesSent).toBeUndefined();
  });

  it('answers 502 with the server refusal, and 403 read_only when the server says forbidden', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    const real = kit.dav.handler;
    kit.deps.calendar.dav.handler = (req) =>
      req.method === 'PUT' ? new Response('', { status: 500, statusText: 'Boom' }) : real(req);
    const res = await kit.call('POST', '/api/calendar/events', create(cal));
    expect(res.status).toBe(502);
    expect((await json(res)).error).toContain('refused the event');
    kit.deps.calendar.dav.handler = (req) =>
      req.method === 'PUT' ? new Response('', { status: 403 }) : real(req);
    const forbidden = await kit.call('POST', '/api/calendar/events', create(cal));
    expect(forbidden.status).toBe(403);
    expect((await json(forbidden)).code).toBe('read_only');
  });
});

describe('editing and deleting events', () => {
  async function withEvent(over: Parameters<typeof ics>[0] = { uid: 'a' }) {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    const ev = await kit.seedEvent(cal, 'a.ics', ics(over));
    return { cal, ...ev };
  }

  it('changes the series, guarded by the stored etag', async () => {
    const { eventId, href } = await withEvent({ uid: 'a', summary: 'Old' });
    const res = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
      summary: 'New',
      location: 'Room 1',
    });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ ok: true });
    const put = kit.deps.calendar.seen.find((r) => r.method === 'PUT');
    expect(put?.headers['If-Match']).toBe('"v1"');
    expect(kit.dav.events.get(new URL(href).pathname)?.ical).toContain('SUMMARY:New');
    const row = await kit.pg.db
      .selectFrom('calendar_events')
      .select(['ical', 'etag'])
      .executeTakeFirstOrThrow();
    expect(row.ical).toContain('LOCATION:Room 1');
    expect(row.etag).toBe('"v2"');
  });

  it('answers 409 conflict after syncing when the server version moved', async () => {
    const { eventId, href } = await withEvent({ uid: 'a', summary: 'Old' });
    kit.dav.events.set(new URL(href).pathname, {
      etag: '"other"',
      ical: ics({ uid: 'a', summary: 'Elsewhere' }),
    });
    const res = await kit.call('PATCH', `/api/calendar/events/${eventId}`, { summary: 'Mine' });
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: 'This event changed on the server', code: 'conflict' });
    const row = await kit.pg.db.selectFrom('calendar_events').select('ical').executeTakeFirstOrThrow();
    expect(row.ical).toContain('SUMMARY:Elsewhere');
  });

  it('re-reads a row stored without an etag and refuses when the server text differs', async () => {
    const { eventId, href } = await withEvent({ uid: 'a' });
    await kit.pg.db.updateTable('calendar_events').set({ etag: null }).execute();
    const ok = await kit.call('PATCH', `/api/calendar/events/${eventId}`, { summary: 'Same' });
    expect(ok.status).toBe(200);
    await kit.pg.db.updateTable('calendar_events').set({ etag: null }).execute();
    kit.dav.events.set(new URL(href).pathname, { etag: '"z"', ical: ics({ uid: 'a', summary: 'Changed' }) });
    const conflict = await kit.call('PATCH', `/api/calendar/events/${eventId}`, { summary: 'Mine' });
    expect(conflict.status).toBe(409);
  });

  it('edits one occurrence with scope this, which needs its id and dates', async () => {
    const { eventId } = await withEvent({ uid: 'a', summary: 'Daily', extra: ['RRULE:FREQ=DAILY;COUNT=3'] });
    const missing = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
      scope: 'this',
      summary: 'x',
    });
    expect(await json(missing)).toEqual({ error: 'Editing one occurrence needs its id and dates' });
    const badId = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
      scope: 'this',
      recurrenceId: 'tomorrow',
      start: '2099-03-02T10:00:00Z',
      end: '2099-03-02T11:00:00Z',
    });
    expect(await json(badId)).toEqual({ error: 'Invalid occurrence' });
    const res = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
      scope: 'this',
      recurrenceId: '2099-03-02T09:00:00Z',
      summary: 'Moved one',
      start: '2099-03-02T14:00:00.000Z',
      end: '2099-03-02T15:00:00.000Z',
    });
    expect(res.status).toBe(200);
    const { events } = await json(await kit.call('GET', `/api/calendar/events${range}`));
    expect(events).toHaveLength(3);
    const moved = events.find((e: { summary: string }) => e.summary === 'Moved one');
    expect(moved.start).toBe('2099-03-02T14:00:00.000Z');
  });

  it('moves an event to another calendar of the same account with MOVE', async () => {
    const { cal, eventId } = await withEvent({ uid: 'a' });
    const other = await kit.seedCalendar({ name: 'Other', accountId: cal.accountId });
    const res = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
      calendarId: other.calendarId,
      summary: 'Moved',
    });
    expect(res.status).toBe(200);
    expect(kit.deps.calendar.seen.some((r) => r.method === 'MOVE')).toBe(true);
    const rows = await kit.pg.db.selectFrom('calendar_events').select(['calendar_id', 'ical']).execute();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.calendar_id).toBe(other.calendarId);
    expect(rows[0]?.ical).toContain('SUMMARY:Moved');
    expect([...kit.dav.events.keys()].every((p) => p.includes('/other/'))).toBe(true);
  });

  it('falls back to copy and guarded delete when the server refuses MOVE', async () => {
    kit = await createKit({ refuseMove: 501 });
    const cal = await kit.seedCalendar();
    const other = await kit.seedCalendar({ name: 'Other', accountId: cal.accountId });
    const { eventId } = await kit.seedEvent(cal, 'a.ics', ics({ uid: 'a' }));
    const res = await kit.call('PATCH', `/api/calendar/events/${eventId}`, { calendarId: other.calendarId });
    expect(res.status).toBe(200);
    expect([...kit.dav.events.keys()].every((p) => p.includes('/other/'))).toBe(true);
    const rows = await kit.pg.db.selectFrom('calendar_events').select('calendar_id').execute();
    expect(rows.map((r) => r.calendar_id)).toEqual([other.calendarId]);
  });

  it('refuses a move to another account, to a read-only calendar and with scope this', async () => {
    const { cal, eventId } = await withEvent({ uid: 'a', extra: ['RRULE:FREQ=DAILY'] });
    const otherAccount = await kit.seedCalendar({ name: 'Far', username: 'x' });
    const far = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
      calendarId: otherAccount.calendarId,
    });
    expect(far.status).toBe(400);
    expect(await json(far)).toEqual({
      error: 'An event cannot move to a calendar on another account',
      code: 'other_account',
    });
    const ro = await kit.seedCalendar({ name: 'RO', accountId: cal.accountId, readOnly: true });
    expect(
      (await kit.call('PATCH', `/api/calendar/events/${eventId}`, { calendarId: ro.calendarId })).status,
    ).toBe(403);
    const unknown = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
      calendarId: '00000000-0000-4000-8000-000000000000',
    });
    expect(await json(unknown)).toEqual({ error: 'Calendar not found' });
    const this_ = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
      scope: 'this',
      recurrenceId: '2099-03-02T09:00:00Z',
      start: '2099-03-02T10:00:00Z',
      end: '2099-03-02T11:00:00Z',
      calendarId: otherAccount.calendarId,
    });
    expect(this_.status).toBe(400);
  });

  it('refuses a scope it does not know rather than read it as the whole series', async () => {
    const { eventId, href } = await withEvent({ uid: 'scope', extra: ['RRULE:FREQ=DAILY;COUNT=3'] });
    const from = kit.deps.calendar.seen.length;
    const unknown = { error: 'Unknown scope', code: 'scope_unsupported' };
    const res = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
      scope: 'series',
      summary: 'Renamed',
    });
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual(unknown);
    for (const scope of ['everything', 'Following', '']) {
      const del = await kit.call('DELETE', `/api/calendar/events/${eventId}?scope=${scope}`);
      expect(del.status).toBe(400);
      expect(await json(del)).toEqual(unknown);
    }
    expect(writesSince(kit, from)).toEqual([]);
    expect(kit.dav.events.has(new URL(href).pathname)).toBe(true);
    // `all` said out loud is the whole series, as no scope is.
    const all = await kit.call('PATCH', `/api/calendar/events/${eventId}`, { scope: 'all', summary: 'All' });
    expect(all.status).toBe(200);
    expect(await json(all)).toEqual({ ok: true });
  });

  it('404s for an unknown event and 403s for a read-only calendar', async () => {
    const { cal, eventId } = await withEvent({ uid: 'a' });
    expect(
      await json(await kit.call('PATCH', '/api/calendar/events/00000000-0000-4000-8000-000000000000', {})),
    ).toEqual({ error: 'Event not found' });
    expect((await kit.call('DELETE', '/api/calendar/events/nope')).status).toBe(404);
    // A malformed id is the generic 404 (a body of the wrong type is a 400 first, see the spec's decision).
    for (const method of ['PATCH', 'DELETE'] as const) {
      expect(await json(await kit.call(method, '/api/calendar/events/nope', {}))).toEqual({
        error: 'Not found',
      });
    }
    expect(
      await json(await kit.call('POST', '/api/calendar/events/nope/reply', { status: 'ACCEPTED' })),
    ).toEqual({ error: 'Not found' });
    await kit.pg.db
      .updateTable('calendars')
      .set({ read_only: true })
      .where('id', '=', cal.calendarId)
      .execute();
    const res = await kit.call('PATCH', `/api/calendar/events/${eventId}`, { summary: 'x' });
    expect(res.status).toBe(403);
    expect((await json(res)).code).toBe('read_only');
  });

  it('only the organizer changes the guest list, and an attendee cannot change the time', async () => {
    const { eventId } = await withEvent({
      uid: 'a',
      organizer: 'boss@example.org',
      attendees: [{ email: ME }],
    });
    await mailAccount(kit);
    const guests = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
      attendees: [{ email: 'x@example.org' }],
    });
    expect(guests.status).toBe(403);
    expect((await json(guests)).code).toBe('not_organizer');
    const time = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
      start: '2099-03-01T11:00:00.000Z',
      end: '2099-03-01T12:00:00.000Z',
    });
    expect(time.status).toBe(403);
    expect((await json(time)).code).toBe('not_organizer_time');
    const local = await kit.call('PATCH', `/api/calendar/events/${eventId}`, { reminderMinutes: 15 });
    expect(local.status).toBe(200);
    expect(kit.deps.calendar.sent).toHaveLength(0);
  });

  it('as organizer, cancels removed guests and updates the others', async () => {
    const { eventId } = await withEvent({
      uid: 'a',
      organizer: ME,
      attendees: [{ email: 'bob@example.org' }, { email: 'cy@example.org' }],
    });
    await mailAccount(kit);
    const res = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
      attendees: [{ email: 'bob@example.org' }],
      start: '2099-03-01T10:00:00.000Z',
      end: '2099-03-01T11:00:00.000Z',
    });
    expect(await json(res)).toMatchObject({ ok: true, invitesSent: 2 });
    expect(kit.deps.calendar.sent.map((m) => [m.icalEvent.method, m.to])).toEqual([
      ['CANCEL', ['cy@example.org']],
      ['REQUEST', ['bob@example.org']],
    ]);
  });

  it('sends no update for a change attendees do not see', async () => {
    const { eventId } = await withEvent({
      uid: 'a',
      organizer: ME,
      attendees: [{ email: 'bob@example.org' }],
    });
    await mailAccount(kit);
    const res = await kit.call('PATCH', `/api/calendar/events/${eventId}`, { reminderMinutes: 5 });
    expect(await json(res)).toEqual({ ok: true });
    expect(kit.deps.calendar.sent).toHaveLength(0);
  });

  it('deletes the resource, tombstones it and mails a CANCEL when the user organizes', async () => {
    const { eventId, href } = await withEvent({
      uid: 'a',
      organizer: ME,
      attendees: [{ email: 'bob@example.org' }],
    });
    await mailAccount(kit);
    const res = await kit.call('DELETE', `/api/calendar/events/${eventId}`, { timezone: 'Europe/Zurich' });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ ok: true, invitesSent: 1 });
    expect(kit.dav.events.has(new URL(href).pathname)).toBe(false);
    expect(await kit.pg.db.selectFrom('calendar_events').select('id').execute()).toHaveLength(0);
    expect(kit.deps.calendar.sent[0]?.icalEvent.method).toBe('CANCEL');
    expect(kit.deps.calendar.sent[0]?.icalEvent.content).toContain('STATUS:CANCELLED');
  });

  it('mails no CANCEL while sending is off', async () => {
    const { eventId } = await withEvent({
      uid: 'a',
      organizer: ME,
      attendees: [{ email: 'bob@example.org' }],
    });
    await mailAccount(kit);
    vi.stubEnv('SMTP_DISABLED', '1');
    const res = await kit.call('DELETE', `/api/calendar/events/${eventId}`, { timezone: 'Europe/Zurich' });
    expect(await json(res)).toMatchObject({ ok: true, inviteErrorCode: 'smtp_disabled' });
    expect(kit.deps.calendar.sent).toHaveLength(0);
  });

  describe('with calendar writes off (CALDAV_READ_ONLY)', () => {
    const storedIcal = async () =>
      (await kit.pg.db.selectFrom('calendar_events').select('ical').executeTakeFirstOrThrow()).ical;

    it('refuses an edit, before the server or the local copy is touched', async () => {
      const { eventId } = await withEvent({ uid: 'a', summary: 'Old' });
      const seen = kit.deps.calendar.seen.length;
      const before = await storedIcal();
      vi.stubEnv('CALDAV_READ_ONLY', '1');
      const res = await kit.call('PATCH', `/api/calendar/events/${eventId}`, { summary: 'New' });
      expect(res.status).toBe(503);
      expect(await json(res)).toEqual(CALDAV_OFF);
      expect(kit.deps.calendar.seen).toHaveLength(seen);
      expect(await storedIcal()).toBe(before);
    });

    it('refuses a move to another calendar (MOVE)', async () => {
      const { eventId, cal } = await withEvent({ uid: 'a' });
      const other = await kit.seedCalendar({ name: 'Other', accountId: cal.accountId });
      const seen = kit.deps.calendar.seen.length;
      vi.stubEnv('CALDAV_READ_ONLY', '1');
      const res = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
        calendarId: other.calendarId,
      });
      expect(res.status).toBe(503);
      expect(writesSince(kit, seen)).toEqual([]);
      const row = await kit.pg.db
        .selectFrom('calendar_events')
        .select('calendar_id')
        .executeTakeFirstOrThrow();
      expect(row.calendar_id).toBe(cal.calendarId);
    });

    it('refuses a deletion, and the event stays', async () => {
      const { eventId } = await withEvent({ uid: 'a' });
      const seen = kit.deps.calendar.seen.length;
      vi.stubEnv('CALDAV_READ_ONLY', '1');
      const res = await kit.call('DELETE', `/api/calendar/events/${eventId}`, { timezone: 'Europe/Zurich' });
      expect(res.status).toBe(503);
      expect(await json(res)).toEqual(CALDAV_OFF);
      expect(kit.deps.calendar.seen).toHaveLength(seen);
      expect(await kit.pg.db.selectFrom('calendar_events').selectAll().execute()).toHaveLength(1);
    });

    it('refuses to answer an invitation of the calendar, mailing nothing', async () => {
      const { eventId } = await withEvent({
        uid: 'a',
        organizer: 'boss@example.org',
        attendees: [{ email: ME }],
      });
      await mailAccount(kit);
      const seen = kit.deps.calendar.seen.length;
      const before = await storedIcal();
      vi.stubEnv('CALDAV_READ_ONLY', '1');
      const res = await kit.call('POST', `/api/calendar/events/${eventId}/reply`, { status: 'ACCEPTED' });
      expect(res.status).toBe(503);
      expect(await json(res)).toEqual(CALDAV_OFF);
      expect(kit.deps.calendar.seen).toHaveLength(seen);
      expect(kit.deps.calendar.sent).toHaveLength(0);
      expect(await storedIcal()).toBe(before);
    });

    it('still reads: the calendar list works', async () => {
      await withEvent({ uid: 'a' });
      vi.stubEnv('CALDAV_READ_ONLY', '1');
      const res = await kit.call('GET', '/api/calendar/calendars');
      expect(res.status).toBe(200);
    });
  });

  it('treats an event already gone on the server as deleted', async () => {
    const { eventId, href } = await withEvent({ uid: 'a' });
    kit.dav.events.delete(new URL(href).pathname);
    expect((await kit.call('DELETE', `/api/calendar/events/${eventId}`)).status).toBe(200);
  });

  it('deletes one occurrence with scope this and keeps the series', async () => {
    const { eventId } = await withEvent({ uid: 'a', extra: ['RRULE:FREQ=DAILY;COUNT=3'] });
    const bad = await kit.call('DELETE', `/api/calendar/events/${eventId}?scope=this`);
    expect(await json(bad)).toEqual({ error: 'Invalid occurrence' });
    const res = await kit.call(
      'DELETE',
      `/api/calendar/events/${eventId}?scope=this&recurrenceId=2099-03-02T09:00:00Z`,
    );
    expect(res.status).toBe(200);
    const { events } = await json(await kit.call('GET', `/api/calendar/events${range}`));
    expect(events.map((e: { start: string }) => e.start)).toEqual([
      '2099-03-01T09:00:00.000Z',
      '2099-03-03T09:00:00.000Z',
    ]);
    const zone = await kit.call('DELETE', `/api/calendar/events/${eventId}`, { timezone: 'Mars/Base' });
    expect(await json(zone)).toEqual({ error: 'Invalid time zone' });
  });

  it('answers an invitation on the calendar copy and mails the REPLY', async () => {
    const { eventId } = await withEvent({
      uid: 'a',
      organizer: 'boss@example.org',
      attendees: [{ email: ME }],
    });
    await mailAccount(kit);
    const bad = await kit.call('POST', `/api/calendar/events/${eventId}/reply`, { status: 'MAYBE' });
    expect(await json(bad)).toEqual({ error: 'Invalid answer' });
    const res = await kit.call('POST', `/api/calendar/events/${eventId}/reply`, { status: 'ACCEPTED' });
    expect(await json(res)).toMatchObject({ ok: true, invitesSent: 1 });
    const row = await kit.pg.db.selectFrom('calendar_events').select('ical').executeTakeFirstOrThrow();
    expect(row.ical).toContain('PARTSTAT=ACCEPTED');
    expect(row.ical).not.toContain('RSVP');
    const [mail] = kit.deps.calendar.sent;
    expect(mail).toMatchObject({ to: ['boss@example.org'], icalEvent: { method: 'REPLY' } });
  });

  it('refuses to answer your own event or one you are not invited to', async () => {
    const { eventId } = await withEvent({
      uid: 'a',
      organizer: ME,
      attendees: [{ email: 'bob@example.org' }],
    });
    await mailAccount(kit);
    const own = await kit.call('POST', `/api/calendar/events/${eventId}/reply`, { status: 'ACCEPTED' });
    expect(own.status).toBe(400);
    expect(await json(own)).toEqual({ error: 'This is not an invitation from someone else' });
    await kit.pg.db.updateTable('email_accounts').set({ email_address: 'someone@else.org' }).execute();
    const other = await kit.call('POST', `/api/calendar/events/${eventId}/reply`, { status: 'ACCEPTED' });
    expect(other.status).toBe(400);
  });
});

describe('invitations', () => {
  /** A mailed invitation: message row, `mail_invites` row, and the part bytes the engine would read. */
  async function mailedInvite(accountId: string, o: Parameters<typeof ics>[0]) {
    const msg = await kit.pg.db
      .insertInto('messages')
      .values({
        account_id: accountId,
        folder: 'INBOX',
        from_email: o.organizer ?? null,
        uid: String(Math.floor(Math.random() * 1e6)),
        message_id: `<${o.uid}@x>`,
        date: new Date(),
      })
      .returning(['id', 'uid'])
      .executeTakeFirstOrThrow();
    await kit.pg.db
      .insertInto('mail_invites')
      .values({
        message_id: msg.id,
        account_id: accountId,
        parts: JSON.stringify([
          { part: '1.2', type: 'text/calendar', encoding: '7bit', charset: 'utf-8', method: 'REQUEST' },
        ]),
      })
      .execute();
    kit.deps.calendar.partBytes.set(
      `${accountId}/INBOX/${msg.uid}/1.2`,
      new TextEncoder().encode(ics({ method: 'REQUEST', ...o })),
    );
    return msg.id;
  }
  /** The front lists invitations before answering, which is what reads the mailed objects. */
  const opened = () => kit.call('GET', '/api/calendar/invitations');
  const meeting = { uid: 'm1', summary: 'Board', organizer: 'boss@example.org', attendees: [{ email: ME }] };

  it('lists a mailed invitation (reading the part first) with conflicts from the calendar', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const cal = await kit.seedCalendar();
    await kit.seedEvent(cal, 'own.ics', ics({ uid: 'own', summary: 'Clash' }));
    const messageId = await mailedInvite(account, meeting);
    const res = await kit.call('GET', '/api/calendar/invitations');
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.answered).toEqual([]);
    expect(body.invitations).toHaveLength(1);
    expect(body.invitations[0]).toMatchObject({
      uid: 'm1',
      source: 'mail',
      status: 'NEEDS-ACTION',
      summary: 'Board',
      invitedAs: ME,
      messageIds: [messageId],
      accountEmail: ME,
      eventId: null,
      organizer: { email: 'boss@example.org' },
      conflicts: [{ summary: 'Clash', start: '2099-03-01T09:00:00.000Z', end: '2099-03-01T10:00:00.000Z' }],
    });
    expect(body.invitations[0]).not.toHaveProperty('ical');
  });

  it('answers a mailed invitation: REPLY first, answer recorded, event written to a calendar', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const cal = await kit.seedCalendar();
    await mailedInvite(account, meeting);
    await opened();
    const res = await kit.call('POST', '/api/calendar/invitations/reply', { uid: 'm1', status: 'ACCEPTED' });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body).toMatchObject({ ok: true, invitesSent: 1, calendarId: cal.calendarId });
    expect(body.eventId).toEqual(expect.any(String));
    expect(kit.deps.calendar.sent[0]).toMatchObject({
      to: ['boss@example.org'],
      icalEvent: { method: 'REPLY' },
    });
    const put = kit.deps.calendar.seen.find((r) => r.method === 'PUT');
    expect(put?.headers['Schedule-Reply']).toBe('F');
    expect(put?.body).toContain('PARTSTAT=ACCEPTED');
    const replies = await kit.pg.db.selectFrom('calendar_invite_replies').selectAll().execute();
    expect(replies).toMatchObject([{ uid: 'm1', partstat: 'ACCEPTED', recurrence_id: '', sequence: 0 }]);
    // Asked again with the same answer: nothing is sent twice.
    const again = await json(
      await kit.call('POST', '/api/calendar/invitations/reply', { uid: 'm1', status: 'ACCEPTED' }),
    );
    expect(again).toEqual({ ok: true, unchanged: true });
    expect(kit.deps.calendar.sent).toHaveLength(1);
    const listed = await json(await kit.call('GET', '/api/calendar/invitations'));
    expect(listed.invitations).toEqual([]);
    // The answer now lives on the calendar copy, which is what the list reads from.
    expect(listed.answered).toEqual([]);
  });

  it('an answer mailed for a revision, and what the calendar copy still says of the one before', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    const cal = await kit.seedCalendar();
    const { eventId } = await kit.seedEvent(cal, 'm1.ics', ics(meeting));
    const onEvent = async (status: string) =>
      json(await kit.call('POST', `/api/calendar/events/${eventId}/reply`, { status }));
    const onMail = async (status: string) =>
      json(await kit.call('POST', '/api/calendar/invitations/reply', { uid: 'm1', status }));
    expect(await onEvent('ACCEPTED')).toEqual({ ok: true, invitesSent: 1 });
    await mailedInvite(account, { ...meeting, sequence: 1 });
    await opened();
    // The refusal reaches the organizer, the calendar does not take it: its copy says accepted, which is no news to skip.
    vi.stubEnv('CALDAV_READ_ONLY', '1');
    expect(await onMail('DECLINED')).toMatchObject({ invitesSent: 1, calendarError: expect.any(String) });
    expect(await onMail('DECLINED')).toEqual({ ok: true, unchanged: true });
    vi.unstubAllEnvs();
    expect(await onEvent('ACCEPTED')).toEqual({ ok: true, invitesSent: 1 });
    // Written this time: nothing is left to say again.
    expect(await onMail('TENTATIVE')).toMatchObject({ invitesSent: 1, eventId });
    expect(await onEvent('TENTATIVE')).toEqual({ ok: true, unchanged: true });
  });

  it('answers a mailed invitation with 503 while sending is off, recording nothing', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    await kit.seedCalendar();
    await mailedInvite(account, meeting);
    await opened();
    vi.stubEnv('SMTP_DISABLED', '1');
    const res = await kit.call('POST', '/api/calendar/invitations/reply', { uid: 'm1', status: 'ACCEPTED' });
    expect(res.status).toBe(503);
    expect(await json(res)).toEqual({
      error: 'Sending mail is turned off on this server (SMTP_DISABLED).',
      code: 'smtp_disabled',
    });
    expect(kit.deps.calendar.sent).toHaveLength(0);
    expect(await kit.pg.db.selectFrom('calendar_invite_replies').selectAll().execute()).toEqual([]);
    expect(kit.deps.calendar.seen.filter((r) => r.method === 'PUT')).toEqual([]);
  });

  it('answers an invitation of the calendar with 503 while calendar writes are off', async () => {
    kit = await createKit();
    await mailAccount(kit);
    const cal = await kit.seedCalendar();
    await kit.seedEvent(cal, 'inv.ics', ics(meeting));
    await kit.call('GET', '/api/calendar/invitations');
    const seen = kit.deps.calendar.seen.length;
    vi.stubEnv('CALDAV_READ_ONLY', '1');
    const res = await kit.call('POST', '/api/calendar/invitations/reply', { uid: 'm1', status: 'ACCEPTED' });
    expect(res.status).toBe(503);
    expect(await json(res)).toEqual(CALDAV_OFF);
    expect(kit.deps.calendar.seen).toHaveLength(seen);
    expect(kit.deps.calendar.sent).toHaveLength(0);
    const row = await kit.pg.db.selectFrom('calendar_events').select('ical').executeTakeFirstOrThrow();
    expect(row.ical).not.toContain('PARTSTAT=ACCEPTED');
  });

  it('a mailed invitation is answered by mail only while calendar writes are off', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    await kit.seedCalendar();
    await mailedInvite(account, meeting);
    await opened();
    const seen = kit.deps.calendar.seen.length;
    vi.stubEnv('CALDAV_READ_ONLY', '1');
    const res = await kit.call('POST', '/api/calendar/invitations/reply', { uid: 'm1', status: 'ACCEPTED' });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({
      ok: true,
      invitesSent: 1,
      calendarError: 'Calendar writes are turned off on this server (CALDAV_READ_ONLY).',
    });
    expect(writesSince(kit, seen)).toEqual([]);
    expect(await kit.pg.db.selectFrom('calendar_events').selectAll().execute()).toEqual([]);
  });

  it('a declined mailed invitation is recorded but not added to a calendar', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    await kit.seedCalendar();
    await mailedInvite(account, meeting);
    await opened();
    const res = await json(
      await kit.call('POST', '/api/calendar/invitations/reply', { uid: 'm1', status: 'DECLINED' }),
    );
    expect(res).toMatchObject({ ok: true, invitesSent: 1 });
    expect(res.eventId).toBeUndefined();
    expect([...kit.dav.events.keys()]).toEqual([]);
  });

  it('answers with noCalendar when the user has none, and no_sender without a sending account', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    await mailedInvite(account, meeting);
    await opened();
    const res = await json(
      await kit.call('POST', '/api/calendar/invitations/reply', { uid: 'm1', status: 'TENTATIVE' }),
    );
    expect(res).toMatchObject({ ok: true, noCalendar: true });
    await kit.pg.db.updateTable('email_accounts').set({ email_address: 'other@example.org' }).execute();
    // The invitation was for ann@example.org, which is no longer one of the user's addresses.
    const gone = await kit.call('POST', '/api/calendar/invitations/reply', { uid: 'm1', status: 'ACCEPTED' });
    expect(gone.status).toBe(404);
    expect((await json(gone)).code).toBe('gone');
  });

  it('is 404 gone for an unknown invitation, 400 for bad input, and busy while one is being answered', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    await kit.seedCalendar();
    await mailedInvite(account, meeting);
    await opened();
    const unknown = await kit.call('POST', '/api/calendar/invitations/reply', {
      uid: 'nope',
      status: 'ACCEPTED',
    });
    expect(unknown.status).toBe(404);
    expect(await json(unknown)).toEqual({ error: 'This invitation is no longer open', code: 'gone' });
    const cases: [Record<string, unknown>, string][] = [
      [{ uid: '', status: 'ACCEPTED' }, 'Invalid invitation'],
      [{ uid: 'm1', status: 'NO' }, 'Invalid answer'],
      [{ uid: 'm1', status: 'ACCEPTED', calendarId: 'x' }, 'Invalid calendar'],
      [{ uid: 'm1', status: 'ACCEPTED', timezone: 'Mars/Base' }, 'Invalid time zone'],
      [{ uid: 'm1', status: 'ACCEPTED', recurrenceId: 'x'.repeat(41) }, 'Invalid occurrence'],
    ];
    for (const [body, error] of cases) {
      const res = await kit.call('POST', '/api/calendar/invitations/reply', body);
      expect(res.status).toBe(400);
      expect(await json(res)).toEqual({ error });
    }
    let release: () => void = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    const original = kit.deps.calendar.mailer.sendItip;
    kit.deps.calendar.mailer.sendItip = async (m) => {
      await held;
      return original(m);
    };
    const first = kit.call('POST', '/api/calendar/invitations/reply', { uid: 'm1', status: 'ACCEPTED' });
    await new Promise((r) => setTimeout(r, 300));
    const second = await kit.call('POST', '/api/calendar/invitations/reply', {
      uid: 'm1',
      status: 'DECLINED',
    });
    expect(second.status).toBe(409);
    expect((await json(second)).code).toBe('busy');
    release();
    expect((await first).status).toBe(200);
  });

  it('a mail failure on the answer is a 502 and records nothing', async () => {
    kit = await createKit();
    const account = await mailAccount(kit);
    await kit.seedCalendar();
    await mailedInvite(account, meeting);
    await opened();
    kit.deps.calendar.mail.failWith = 'Relay denied';
    const res = await kit.call('POST', '/api/calendar/invitations/reply', { uid: 'm1', status: 'ACCEPTED' });
    expect(res.status).toBe(502);
    expect(await json(res)).toEqual({ error: 'Relay denied' });
    expect(await kit.pg.db.selectFrom('calendar_invite_replies').select('uid').execute()).toEqual([]);
  });

  it('lists and answers an invitation a scheduling server put in the calendar', async () => {
    kit = await createKit();
    await mailAccount(kit);
    const cal = await kit.seedCalendar();
    await kit.seedEvent(cal, 'inv.ics', ics(meeting));
    const listed = await json(await kit.call('GET', '/api/calendar/invitations'));
    expect(listed.invitations).toHaveLength(1);
    expect(listed.invitations[0]).toMatchObject({ source: 'calendar', calendarId: cal.calendarId });
    const res = await kit.call('POST', '/api/calendar/invitations/reply', { uid: 'm1', status: 'ACCEPTED' });
    expect(await json(res)).toMatchObject({ ok: true, invitesSent: 1 });
    const row = await kit.pg.db.selectFrom('calendar_events').select('ical').executeTakeFirstOrThrow();
    expect(row.ical).toContain('PARTSTAT=ACCEPTED');
  });
});

describe('limits on remote CalDAV work', () => {
  /** Holds every request of the fake server until `open()`, and counts how many wait at once. */
  function holdServer(k: Kit, only: (method: string) => boolean) {
    const real = k.deps.calendar.dav.handler;
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const state = { inFlight: 0, most: 0, open: () => open() };
    k.deps.calendar.dav.handler = async (req) => {
      if (!only(req.method)) return real(req);
      state.inFlight++;
      state.most = Math.max(state.most, state.inFlight);
      try {
        await gate;
        return await real(req);
      } finally {
        state.inFlight--;
      }
    };
    return state;
  }

  it('runs at most DAV_PER_USER event writes of one user against the server at once', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    const held = holdServer(kit, (m) => m === 'PUT');
    const pending = Array.from({ length: 5 }, (_, i) =>
      kit.call('POST', '/api/calendar/events', create(cal, { summary: `Event ${i}` })),
    );
    await vi.waitFor(() => expect(held.inFlight).toBe(DAV_PER_USER));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(held.most).toBe(DAV_PER_USER);
    held.open();
    const statuses = await Promise.all(pending.map(async (p) => (await p).status));
    expect(statuses).toEqual([200, 200, 200, 200, 200]);
    expect(held.most).toBe(DAV_PER_USER);
  });

  it('runs at most MAX_PARALLEL_CALENDAR_SYNCS account syncs at once in the process', async () => {
    kit = await createKit();
    const accounts = [];
    for (let i = 0; i < 5; i++)
      accounts.push(await kit.seedCalendar({ name: `Cal ${i}`, username: `u${i}` }));
    const held = holdServer(kit, () => true);
    const syncs = accounts.map((a) => kit.runtime().sync.syncAccount(a.accountId, { discover: true }));
    await vi.waitFor(() => expect(held.inFlight).toBe(MAX_PARALLEL_CALENDAR_SYNCS));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(held.most).toBe(MAX_PARALLEL_CALENDAR_SYNCS);
    // A waiting sync already counts as running.
    expect(kit.runtime().sync.isSyncing(accounts[4]?.accountId as string)).toBe(true);
    held.open();
    const results = await Promise.all(syncs);
    expect(results.map((r) => r.ok)).toEqual([true, true, true, true, true]);
    expect(held.most).toBe(MAX_PARALLEL_CALENDAR_SYNCS);
  });
});
