import { encrypt } from '@plimail/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createKit, ics, type Kit } from '../calendar/testKit.ts';

let kit: Kit;
afterEach(async () => {
  await kit?.runtime().idle();
  await kit?.close();
});

// biome-ignore lint/suspicious/noExplicitAny: test helper reading loosely
const json = (res: Response): Promise<any> => res.json();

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
