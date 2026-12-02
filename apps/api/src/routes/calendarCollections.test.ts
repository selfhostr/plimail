// calendar.createCalendar and calendar.deleteCalendar (specs/api/calendar.md#calendarcreatecalendar,
// #calendardeletecalendar): MKCALENDAR and DELETE of a collection on the fake CalDAV server.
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
const writes = (k: Kit) =>
  k.deps.calendar.seen.filter((r) => ['MKCALENDAR', 'DELETE', 'PUT', 'PROPPATCH'].includes(r.method));

describe('calendar.createCalendar', () => {
  it('creates the calendar in the home and lists it with the chosen color', async () => {
    kit = await createKit();
    const { accountId } = await kit.seedCalendar({ name: 'Work' });
    const res = await kit.call('POST', '/api/calendar/calendars', {
      accountId,
      name: '  Sport\nclub ',
      color: '#AA3300',
    });
    expect(res.status).toBe(200);
    const cal = await json(res);
    expect(cal).toMatchObject({ accountId, name: 'Sport club', color: '#aa3300', readOnly: false });
    const mk = kit.deps.calendar.seen.find((r) => r.method === 'MKCALENDAR');
    expect(mk?.url).toMatch(/^https:\/\/dav\.example\.org\/cal\/ann\/[0-9a-f-]{36}\/$/);
    expect(mk?.body).toContain('<D:displayname>Sport club</D:displayname>');
    expect(mk?.body).toContain('<C:comp name="VEVENT"/>');
    expect(kit.dav.calendars.has(new URL(mk?.url ?? '').pathname)).toBe(true);

    const list = await json(await kit.call('GET', '/api/calendar/calendars'));
    expect(list.map((c: { name: string }) => c.name).sort()).toEqual(['Sport club', 'Work']);
    // The next sync finds the same calendar and keeps one row for it.
    await kit.runtime().sync.syncAccount(accountId);
    const again = await json(await kit.call('GET', '/api/calendar/calendars'));
    expect(again).toHaveLength(2);
  });

  it('checks the input, the owner and CALDAV_READ_ONLY before any request', async () => {
    kit = await createKit();
    const { accountId } = await kit.seedCalendar();
    const before = writes(kit).length;
    const post = (body: unknown) => kit.call('POST', '/api/calendar/calendars', body);
    expect((await post({ accountId, name: '  ' })).status).toBe(400);
    expect((await post({ accountId, name: 'x'.repeat(201) })).status).toBe(400);
    expect(await json(await post({ accountId, name: 'A', color: 'red' }))).toEqual({
      error: 'Invalid color',
    });
    expect((await post({ accountId: 'nope', name: 'A' })).status).toBe(404);
    expect((await post({ accountId: '00000000-0000-4000-8000-000000000000', name: 'A' })).status).toBe(404);

    // Another user's account is not found.
    const bob = await addUser(kit.pg.db, 'bob');
    kit.deps.users.add(bob);
    const bobCookie = await loginCookie(kit.deps, { userId: bob });
    const asBob = await kit.app.request('/api/calendar/calendars', {
      method: 'POST',
      headers: { cookie: bobCookie, 'X-Requested-With': 'Plimail', 'content-type': 'application/json' },
      body: JSON.stringify({ accountId, name: 'A' }),
    });
    expect(asBob.status).toBe(404);

    vi.stubEnv('CALDAV_READ_ONLY', '1');
    const off = await post({ accountId, name: 'A' });
    expect(off.status).toBe(503);
    expect((await json(off)).code).toBe('caldav_read_only');
    expect(writes(kit).length).toBe(before);
  });

  it('answers 403 read_only when the server forbids it, 502 on another refusal', async () => {
    kit = await createKit({ refuseCollections: 403 });
    const { accountId } = await kit.seedCalendar();
    const res = await kit.call('POST', '/api/calendar/calendars', { accountId, name: 'A' });
    expect(res.status).toBe(403);
    expect((await json(res)).code).toBe('read_only');
    await kit.runtime().idle();
    await kit.close();

    kit = await createKit({ refuseCollections: 507 });
    const other = await kit.seedCalendar();
    const failed = await kit.call('POST', '/api/calendar/calendars', {
      accountId: other.accountId,
      name: 'A',
    });
    expect(failed.status).toBe(502);
    expect((await json(await kit.call('GET', '/api/calendar/calendars'))).length).toBe(1);
  });
});

describe('calendar.deleteCalendar', () => {
  it('deletes the collection on the server, then the row and its events', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar({ name: 'Old' });
    await kit.seedEvent(cal, 'e1.ics', ics({ uid: 'e1' }));
    const res = await kit.call('DELETE', `/api/calendar/calendars/${cal.calendarId}`);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ ok: true });
    expect(kit.dav.calendars.size).toBe(0);
    expect(kit.dav.events.size).toBe(0);
    const left = await kit.pg.db.selectFrom('calendar_events').select('id').execute();
    expect(left).toEqual([]);
    expect(await json(await kit.call('GET', '/api/calendar/calendars?all=1'))).toEqual([]);
  });

  it('counts a calendar already gone on the server as deleted', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar({ name: 'Gone' });
    kit.dav.calendars.clear();
    expect((await kit.call('DELETE', `/api/calendar/calendars/${cal.calendarId}`)).status).toBe(200);
  });

  it('refuses a read-only calendar locally, and keeps the row when the server refuses', async () => {
    kit = await createKit({ refuseCollections: 403 });
    const ro = await kit.seedCalendar({ name: 'Shared', readOnly: true });
    const before = writes(kit).length;
    const r1 = await kit.call('DELETE', `/api/calendar/calendars/${ro.calendarId}`);
    expect(r1.status).toBe(403);
    expect(writes(kit).length).toBe(before);

    const main = await kit.seedCalendar({ name: 'Main', accountId: ro.accountId });
    const r2 = await kit.call('DELETE', `/api/calendar/calendars/${main.calendarId}`);
    expect(r2.status).toBe(403);
    expect((await json(r2)).code).toBe('read_only');
    expect((await json(await kit.call('GET', '/api/calendar/calendars'))).length).toBe(2);
  });

  it('answers 404 for an unknown, malformed or foreign id, and 503 under CALDAV_READ_ONLY', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    expect((await kit.call('DELETE', '/api/calendar/calendars/nope')).status).toBe(404);
    expect(
      (await kit.call('DELETE', '/api/calendar/calendars/00000000-0000-4000-8000-000000000000')).status,
    ).toBe(404);
    const bob = await addUser(kit.pg.db, 'bob');
    kit.deps.users.add(bob);
    const bobCookie = await loginCookie(kit.deps, { userId: bob });
    const asBob = await kit.app.request(`/api/calendar/calendars/${cal.calendarId}`, {
      method: 'DELETE',
      headers: { cookie: bobCookie, 'X-Requested-With': 'Plimail' },
    });
    expect(asBob.status).toBe(404);
    vi.stubEnv('CALDAV_READ_ONLY', '1');
    expect((await kit.call('DELETE', `/api/calendar/calendars/${cal.calendarId}`)).status).toBe(503);
    expect(kit.dav.calendars.size).toBe(1);
  });
});
