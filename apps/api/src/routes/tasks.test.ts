import { CaldavError, CaldavReadOnlyError } from '@plimail/calendar';
import { encrypt } from '@plimail/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DAV_PER_USER } from '../addressBooks/davSlots.ts';
import { type FakeRemoteDav, fakeRemoteDav } from '../addressBooks/fakeRemoteDav.ts';
import { addUser, createPgliteDb, type PgliteDb } from '../calendar/testDb.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';
import { decodeRef, encodeRef, isCaldavReadOnly } from './tasks.ts';

const XRW = { 'X-Requested-With': 'Plimail' };

const vtodo = (uid: string, summary: string, extra = '') =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Test//EN',
    'BEGIN:VTODO',
    `UID:${uid}`,
    'DTSTAMP:20261201T080000Z',
    `SUMMARY:${summary}`,
    ...(extra ? [extra] : []),
    'END:VTODO',
    'END:VCALENDAR',
    '',
  ].join('\r\n');

let pg: PgliteDb;
beforeAll(async () => {
  pg = await createPgliteDb();
});
afterAll(() => pg.close());

describe('/api/tasks', () => {
  let deps: TestDeps;
  let dav: FakeRemoteDav;
  let ann: string;
  let accountId: string;
  let call: (
    method: string,
    path: string,
    body?: unknown,
    as?: 'ann' | 'bob',
  ) => Response | Promise<Response>;

  beforeEach(async () => {
    await pg.pool.query('DELETE FROM caldav_accounts');
    deps = createTestDeps();
    deps.db = pg.db;
    dav = fakeRemoteDav();
    deps.remoteDav = dav.clients;
    ann = await addUser(pg.db);
    const bob = await addUser(pg.db);
    deps.users.add(ann);
    deps.users.add(bob);
    const cookies = {
      ann: await loginCookie(deps, { userId: ann }),
      bob: await loginCookie(deps, { userId: bob }),
    };
    const { app } = createTestApp(deps);
    call = (method, path, body, as = 'ann') =>
      app.request(path, {
        method,
        headers: {
          cookie: cookies[as],
          ...(method === 'GET' ? {} : XRW),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const row = await pg.db
      .insertInto('caldav_accounts')
      .values({
        user_id: ann,
        name: 'Home',
        server_url: `${dav.origin}/dav/`,
        username: 'ann',
        password: encrypt('pw', deps.calendar.encryptionKey) as string,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    accountId = row.id;
  });
  afterEach(() => {
    delete process.env.CALDAV_READ_ONLY;
  });

  async function seeded() {
    const listUrl = dav.addList('Chores');
    const taskUrl = dav.addTask(listUrl, vtodo('t1', 'Call the garage', 'X-OTHER-CLIENT:keep me'));
    dav.addTask(listUrl, vtodo('t2', 'Buy milk', 'RRULE:FREQ=DAILY\r\nDTSTART;VALUE=DATE:20261201'));
    const { lists } = await jsonOf(await call('GET', '/api/tasks/lists'));
    const { tasks } = await jsonOf(await call('GET', `/api/tasks/lists/${lists[0].id}/tasks`));
    return { list: lists[0], tasks, listUrl, taskUrl };
  }

  it('ids round-trip and refuse anything else', () => {
    const id = encodeRef(accountId, 'https://dav.example.org/dav/a b/');
    expect(decodeRef(id)).toEqual({ accountId, url: 'https://dav.example.org/dav/a%20b/' });
    expect(decodeRef('nope')).toBeNull();
    expect(decodeRef(`${accountId}.!!`)).toBeNull();
    expect(decodeRef(`not-a-uuid.${Buffer.from('https://x/').toString('base64url')}`)).toBeNull();
  });

  it('lists the task lists of every CalDAV account and their tasks', async () => {
    const { list, tasks } = await seeded();
    expect(list).toMatchObject({ accountId, accountName: 'Home', name: 'Chores', readOnly: false });
    expect(tasks.map((t: { summary: string }) => t.summary)).toEqual(['Buy milk', 'Call the garage']);
    expect(tasks[1]).toMatchObject({ uid: 't1', status: 'NEEDS-ACTION', listId: list.id });
  });

  it('a failing account goes to errors, the others still answer', async () => {
    dav.state.failWith = 'Authentication failed, check the username and app password';
    const res = await jsonOf(await call('GET', '/api/tasks/lists'));
    expect(res).toEqual({
      lists: [],
      errors: [
        {
          accountId,
          accountName: 'Home',
          error: 'Authentication failed, check the username and app password',
        },
      ],
    });
  });

  it('creates, updates, completes and deletes, keeping what Plimail does not model', async () => {
    const { list, tasks, taskUrl } = await seeded();
    const created = await call('POST', `/api/tasks/lists/${list.id}/tasks`, {
      summary: 'Renew the passport',
      due: { value: '2026-12-24', dateOnly: true },
      priority: 1,
      messageId: '<abc@example.org>',
    });
    expect(created.status).toBe(201);
    expect(await jsonOf(created)).toMatchObject({
      summary: 'Renew the passport',
      due: { value: '2026-12-24', dateOnly: true, tzid: null },
      priority: 1,
      messageId: 'abc@example.org',
    });

    const garage = tasks.find((t: { uid: string }) => t.uid === 't1');
    const updated = await jsonOf(
      await call('PUT', `/api/tasks/items/${garage.id}`, { etag: garage.etag, status: 'IN-PROCESS' }),
    );
    expect(updated).toMatchObject({ summary: 'Call the garage', status: 'IN-PROCESS' });
    expect([
      ...(dav.lists.values().next().value?.tasks.get(taskUrl)?.ical ?? '').matchAll(/X-OTHER-CLIENT/g),
    ]).toHaveLength(1);

    const stale = await call('PUT', `/api/tasks/items/${garage.id}`, { etag: garage.etag, summary: 'x' });
    expect(stale.status).toBe(409);
    expect((await jsonOf(stale)).code).toBe('conflict');

    const done = await jsonOf(
      await call('POST', `/api/tasks/items/${garage.id}/complete`, { etag: updated.etag }),
    );
    expect(done).toMatchObject({ status: 'COMPLETED', advanced: false });
    expect(done.completed).toMatch(/Z$/);

    const del = await call('DELETE', `/api/tasks/items/${garage.id}?etag=${encodeURIComponent(done.etag)}`);
    expect(del.status).toBe(200);
    expect((await call('PUT', `/api/tasks/items/${garage.id}`, { etag: done.etag })).status).toBe(404);
  });

  it('completing a recurring task moves it to the next instance', async () => {
    const { tasks } = await seeded();
    const milk = tasks.find((t: { uid: string }) => t.uid === 't2');
    const done = await jsonOf(
      await call('POST', `/api/tasks/items/${milk.id}/complete`, { etag: milk.etag }),
    );
    expect(done).toMatchObject({ advanced: true, status: 'NEEDS-ACTION', start: { value: '2026-12-02' } });
  });

  it('refuses an UNTIL whose type does not match the start or due date', async () => {
    const { list } = await seeded();
    const make = (due: object, rrule: string) =>
      call('POST', `/api/tasks/lists/${list.id}/tasks`, { summary: 'x', due, rrule });
    const day = { value: '2026-12-04', dateOnly: true };
    const time = { value: '2026-12-04T09:00:00Z', dateOnly: false };
    for (const res of [
      await make(day, 'FREQ=DAILY;UNTIL=20261231T090000Z'),
      await make(time, 'FREQ=DAILY;UNTIL=20261231'),
    ]) {
      expect(res.status).toBe(400);
      expect((await jsonOf(res)).error).toMatch(/UNTIL must be a date/);
    }
    expect((await make(day, 'FREQ=DAILY;UNTIL=20261231')).status).toBe(201);
    expect((await make(time, 'FREQ=DAILY;UNTIL=20261231T090000Z')).status).toBe(201);

    // Turning the date into a date-time under an UNTIL of the old kind is refused too.
    const made = await jsonOf(await make(day, 'FREQ=DAILY;UNTIL=20261231'));
    const res = await call('PUT', `/api/tasks/items/${made.id}`, { etag: made.etag, due: time });
    expect(res.status).toBe(400);
  });

  it('takes an UNTIL in UTC under a time zone and a floating one under a floating time (RFC 5545 3.3.10)', async () => {
    const { list } = await seeded();
    const make = (due: object, rrule: string) =>
      call('POST', `/api/tasks/lists/${list.id}/tasks`, { summary: 'x', due, rrule });
    // winter (UTC+1) and summer (UTC+2) in Zurich
    for (const value of ['2026-12-04T09:00:00', '2027-07-04T09:00:00']) {
      const zurich = { value, dateOnly: false, tzid: 'Europe/Zurich' };
      const floating = { value, dateOnly: false };
      const bad = await make(zurich, 'FREQ=DAILY;UNTIL=20271231T090000');
      expect([bad.status, (await jsonOf(bad)).error]).toEqual([
        400,
        'UNTIL must be in UTC (ending in Z), as the start or due date has a time zone',
      ]);
      expect((await make(zurich, 'FREQ=DAILY;UNTIL=20271231T080000Z')).status).toBe(201);
      const wrong = await make(floating, 'FREQ=DAILY;UNTIL=20271231T080000Z');
      expect([wrong.status, (await jsonOf(wrong)).error]).toEqual([
        400,
        'UNTIL must be a floating time (no Z), like the start or due date',
      ]);
      expect((await make(floating, 'FREQ=DAILY;UNTIL=20271231T090000')).status).toBe(201);
    }
    // giving a floating due date a time zone under a floating UNTIL is refused too
    const made = await jsonOf(
      await make({ value: '2026-12-04T09:00:00', dateOnly: false }, 'FREQ=DAILY;UNTIL=20271231T090000'),
    );
    const res = await call('PUT', `/api/tasks/items/${made.id}`, {
      etag: made.etag,
      due: { value: '2026-12-04T09:00:00', dateOnly: false, tzid: 'Europe/Zurich' },
    });
    expect(res.status).toBe(400);
  });

  it('writes the repeat, the reminder and the order, and reads them back', async () => {
    const { list, tasks, taskUrl } = await seeded();
    const created = await call('POST', `/api/tasks/lists/${list.id}/tasks`, {
      summary: 'Water the plants',
      due: { value: '2026-12-04', dateOnly: true },
      rrule: 'FREQ=WEEKLY;BYDAY=MO',
      reminderMinutes: 15,
      sortOrder: 1024,
    });
    expect(created.status).toBe(201);
    expect(await jsonOf(created)).toMatchObject({
      rrule: 'FREQ=WEEKLY;BYDAY=MO',
      reminderMinutes: 15,
      sortOrder: 1024,
    });

    const garage = tasks.find((t: { uid: string }) => t.uid === 't1');
    expect(garage).toMatchObject({ rrule: null, reminderMinutes: null, sortOrder: null });
    const updated = await jsonOf(
      await call('PUT', `/api/tasks/items/${garage.id}`, {
        etag: garage.etag,
        due: { value: '2026-12-06T09:00:00Z', dateOnly: false },
        rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH',
        reminderMinutes: 90,
        sortOrder: 2048,
      }),
    );
    expect(updated).toMatchObject({
      rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH',
      reminderMinutes: 90,
      sortOrder: 2048,
    });
    const stored = dav.lists.values().next().value?.tasks.get(taskUrl)?.ical ?? '';
    expect(stored).toContain('X-OTHER-CLIENT:keep me');
    expect(stored).toContain('TRIGGER;RELATED=END:-PT1H30M');
    expect(stored).toContain('X-APPLE-SORT-ORDER:2048');

    // Left out: kept. Null: removed.
    const kept = await jsonOf(
      await call('PUT', `/api/tasks/items/${garage.id}`, { etag: updated.etag, summary: 'Call' }),
    );
    expect(kept).toMatchObject({
      rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH',
      reminderMinutes: 90,
      sortOrder: 2048,
    });
    const cleared = await jsonOf(
      await call('PUT', `/api/tasks/items/${garage.id}`, {
        etag: kept.etag,
        rrule: null,
        reminderMinutes: null,
        sortOrder: null,
      }),
    );
    expect(cleared).toMatchObject({ rrule: null, reminderMinutes: null, sortOrder: null });
    expect(dav.lists.values().next().value?.tasks.get(taskUrl)?.ical).not.toMatch(/VALARM|RRULE|SORT-ORDER/);
  });

  it('a due date removed takes the reminder and an unanchored repeat with it', async () => {
    const { list } = await seeded();
    const made = await jsonOf(
      await call('POST', `/api/tasks/lists/${list.id}/tasks`, {
        summary: 'Rent',
        due: { value: '2026-12-25', dateOnly: true },
        rrule: 'FREQ=MONTHLY',
        reminderMinutes: 60,
      }),
    );
    const after = await jsonOf(
      await call('PUT', `/api/tasks/items/${made.id}`, { etag: made.etag, due: null }),
    );
    expect(after).toMatchObject({ due: null, rrule: null, reminderMinutes: null });
  });

  it('refuses a repeat or a reminder it cannot write, before any write', async () => {
    const { list, tasks } = await seeded();
    const garage = tasks.find((t: { uid: string }) => t.uid === 't1');
    const before = dav.calls.length;
    const cases: [unknown, string][] = [
      [{ summary: 'x', rrule: 'FREQ=DAILY' }, 'A repeating task needs a start or due date'],
      [{ summary: 'x', reminderMinutes: 10 }, 'A reminder needs a due date'],
      [
        { summary: 'x', due: { value: '2026-12-25', dateOnly: true }, rrule: 'FREQ=HOURLY' },
        'A task repeats daily, weekly, monthly or yearly',
      ],
      [
        { summary: 'x', due: { value: '2026-12-25', dateOnly: true }, rrule: 'FREQ=DAILY;X-EVIL=1' },
        'Invalid repeat rule',
      ],
    ];
    for (const [body, error] of cases) {
      const res = await call('POST', `/api/tasks/lists/${list.id}/tasks`, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await jsonOf(res)).toEqual({ error });
    }
    for (const body of [
      { reminderMinutes: -1 },
      { reminderMinutes: 600_000 },
      { sortOrder: 1.5 },
      { rrule: 'FREQ=DAILY\nX:1' },
    ]) {
      const res = await call('POST', `/api/tasks/lists/${list.id}/tasks`, { summary: 'x', ...body });
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(dav.calls.length).toBe(before);
    const upd = await call('PUT', `/api/tasks/items/${garage.id}`, {
      etag: garage.etag,
      rrule: 'FREQ=DAILY',
    });
    expect(upd.status).toBe(400);
    expect(dav.calls.slice(before).map((c) => c.method)).not.toContain('PUT');
  });

  it('renames a list and sets or removes its color', async () => {
    const { list, listUrl } = await seeded();
    const res = await call('PUT', `/api/tasks/lists/${list.id}`, { name: '  House  ', color: '#112233' });
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toEqual({ ...list, name: 'House', color: '#112233' });
    expect(dav.calls.filter((c) => c.method === 'PROPPATCH').map((c) => c.url)).toEqual([listUrl]);
    const bare = await jsonOf(
      await call('PUT', `/api/tasks/lists/${list.id}`, { name: 'House', color: null }),
    );
    expect(bare.color).toBeNull();
    const kept = await jsonOf(await call('PUT', `/api/tasks/lists/${list.id}`, { name: 'Home' }));
    expect(kept).toMatchObject({ name: 'Home', color: null });
    expect((await call('PUT', `/api/tasks/lists/${list.id}`, { name: '' })).status).toBe(400);
    expect((await call('PUT', `/api/tasks/lists/${list.id}`, { name: 'a\u0007' })).status).toBe(400);
  });

  it('deletes a list with its tasks; its id is then not found', async () => {
    const { list, listUrl } = await seeded();
    const res = await call('DELETE', `/api/tasks/lists/${list.id}`);
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toEqual({ ok: true });
    expect(dav.calls.filter((c) => c.method === 'DELETE').map((c) => c.url)).toEqual([listUrl]);
    expect(dav.lists.has(listUrl)).toBe(false);
    expect((await call('GET', `/api/tasks/lists/${list.id}/tasks`)).status).toBe(404);
    expect((await call('DELETE', `/api/tasks/lists/${list.id}`)).status).toBe(404);
  });

  it('refuses to delete a list that is also a calendar, and to change a read-only one', async () => {
    dav.addList('Personal', { components: ['VEVENT', 'VTODO'] });
    dav.addList('Everything', { components: [] });
    dav.addList('Shared', { readOnly: true });
    const { lists } = await jsonOf(await call('GET', '/api/tasks/lists'));
    const byName = (n: string) => lists.find((l: { name: string }) => l.name === n);
    for (const name of ['Personal', 'Everything']) {
      const res = await call('DELETE', `/api/tasks/lists/${byName(name).id}`);
      expect(res.status).toBe(409);
      expect((await jsonOf(res)).code).toBe('calendar_list');
    }
    // A calendar may still be renamed.
    expect((await call('PUT', `/api/tasks/lists/${byName('Personal').id}`, { name: 'Me' })).status).toBe(200);
    for (const res of [
      await call('DELETE', `/api/tasks/lists/${byName('Shared').id}`),
      await call('PUT', `/api/tasks/lists/${byName('Shared').id}`, { name: 'Mine' }),
    ]) {
      expect(res.status).toBe(409);
      expect((await jsonOf(res)).code).toBe('read_only_list');
    }
    expect(dav.calls.filter((c) => c.method === 'DELETE')).toEqual([]);
    expect(dav.calls.filter((c) => c.method === 'PROPPATCH')).toHaveLength(1);
  });

  it('a repeat rule no day satisfies is a 400, never a hang, and nothing is written', async () => {
    const { list, listUrl } = await seeded();
    const never = 'FREQ=DAILY;BYMONTHDAY=31;BYMONTH=2';
    const created = await call('POST', `/api/tasks/lists/${list.id}/tasks`, {
      summary: 'Never',
      due: { value: '2026-12-25', dateOnly: true },
      rrule: 'FREQ=YEARLY;BYMONTHDAY=31;BYMONTH=2',
    });
    expect(created.status).toBe(400);
    expect(await jsonOf(created)).toEqual({ error: 'This repeat rule gives no date to repeat on' });
    // BYMONTH is YEARLY only: ical.js does not keep to it in other rules.
    const daily = await call('POST', `/api/tasks/lists/${list.id}/tasks`, {
      summary: 'Never',
      due: { value: '2026-12-25', dateOnly: true },
      rrule: never,
    });
    expect(daily.status).toBe(400);
    expect(await jsonOf(daily)).toEqual({ error: 'A daily rule cannot use BYMONTH' });
    // A rule whose walk is dear is refused within the time bound, not after seconds of a blocked loop.
    const t1 = Date.now();
    const dear = await call('POST', `/api/tasks/lists/${list.id}/tasks`, {
      summary: 'Dear',
      due: { value: '2026-01-06', dateOnly: true },
      rrule: 'FREQ=YEARLY;BYSETPOS=-366;BYDAY=MO,TU,WE,TH,FR,SA,SU;BYMONTH=1,2,3,4,5,6,7,8,9,10,11,12',
    });
    expect(Date.now() - t1).toBeLessThan(1000);
    expect(dear.status).toBe(400);
    expect(await jsonOf(dear)).toEqual({ error: 'This repeat rule takes too long to work out' });
    // Another client wrote it: completing answers 400 at once and leaves the task as it was.
    const url = dav.addTask(listUrl, vtodo('t9', 'Foreign', `DTSTART;VALUE=DATE:20261201\r\nRRULE:${never}`));
    const before = dav.lists.get(listUrl)?.tasks.get(url)?.ical;
    const { tasks } = await jsonOf(await call('GET', `/api/tasks/lists/${list.id}/tasks`));
    const foreign = tasks.find((t: { uid: string }) => t.uid === 't9');
    const t0 = Date.now();
    const done = await call('POST', `/api/tasks/items/${foreign.id}/complete`, { etag: foreign.etag });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(done.status).toBe(400);
    // Which bound of the walk stops it first (candidates or time) depends on the load of the machine.
    expect([
      'This repeat rule gives no date to repeat on',
      'This repeat rule takes too long to work out',
    ]).toContain((await jsonOf(done)).error);
    expect(dav.lists.get(listUrl)?.tasks.get(url)?.ical).toBe(before);
  });

  it('a task needs a title', async () => {
    const { list } = await seeded();
    expect((await call('POST', `/api/tasks/lists/${list.id}/tasks`, {})).status).toBe(400);
  });

  it('creates a task list on the account, usable at once', async () => {
    const res = await call('POST', '/api/tasks/lists', { name: '  Errands  ', color: '#3366ff' });
    expect(res.status).toBe(201);
    const made = await jsonOf(res);
    expect(made).toMatchObject({
      accountId,
      accountName: 'Home',
      name: 'Errands',
      color: '#3366ff',
      readOnly: false,
    });
    expect(dav.calls.filter((c) => c.method === 'MKCALENDAR')).toHaveLength(1);
    const before = dav.calls.length;
    const task = await call('POST', `/api/tasks/lists/${made.id}/tasks`, { summary: 'Post the letter' });
    expect(task.status).toBe(201);
    expect(dav.calls.slice(before).map((c) => c.method)).toEqual(['PUT']);
    const named = await call('POST', '/api/tasks/lists', { name: 'Work', accountId });
    expect(named.status).toBe(201);
  });

  it("creating a list: the account is the user's, or the only one, else 400 or 404", async () => {
    expect(await jsonOf(await call('POST', '/api/tasks/lists', { name: 'x' }, 'bob'))).toEqual({
      error: 'Add a CalDAV account first',
    });
    const before = dav.calls.length;
    const foreign = await call('POST', '/api/tasks/lists', { name: 'x', accountId }, 'bob');
    expect(foreign.status).toBe(404);
    expect(dav.calls.length).toBe(before);
    await pg.db
      .insertInto('caldav_accounts')
      .values({
        user_id: ann,
        name: 'Work',
        server_url: `${dav.origin}/work/`,
        username: 'ann2',
        password: encrypt('pw', deps.calendar.encryptionKey) as string,
      })
      .execute();
    expect(await jsonOf(await call('POST', '/api/tasks/lists', { name: 'x' }))).toEqual({
      error: 'Choose the account of the new list',
    });
    expect((await call('POST', '/api/tasks/lists', { name: '' })).status).toBe(400);
    expect((await call('POST', '/api/tasks/lists', { name: 'x', color: 'red' })).status).toBe(400);
    expect((await call('POST', '/api/tasks/lists', { name: 'a\u0007b', accountId })).status).toBe(400);
    expect(dav.calls.length).toBe(before);
  });

  it('creating a list: a server failure is a 502', async () => {
    dav.state.failWith = 'CalDAV request failed (403 Forbidden)';
    const res = await call('POST', '/api/tasks/lists', { name: 'x' });
    expect(res.status).toBe(502);
    expect(await jsonOf(res)).toEqual({ error: 'CalDAV request failed (403 Forbidden)' });
  });

  it('CALDAV_READ_ONLY: writes answer 503 and nothing reaches the server', async () => {
    const { list, tasks } = await seeded();
    process.env.CALDAV_READ_ONLY = '1';
    const before = dav.calls.length;
    const t = tasks[0];
    const writes = [
      call('POST', `/api/tasks/lists/${list.id}/tasks`, { summary: 'x' }),
      call('POST', '/api/tasks/lists', { name: 'New' }),
      call('POST', '/api/tasks/lists', { name: 'New', accountId }),
      call('PUT', `/api/tasks/items/${t.id}`, { etag: t.etag, summary: 'x' }),
      call('POST', `/api/tasks/items/${t.id}/complete`, { etag: t.etag }),
      call('DELETE', `/api/tasks/items/${t.id}?etag=${encodeURIComponent(t.etag)}`),
      call('PUT', `/api/tasks/lists/${list.id}`, { name: 'Renamed' }),
      call('DELETE', `/api/tasks/lists/${list.id}`),
    ];
    for (const res of await Promise.all(writes)) {
      expect(res.status).toBe(503);
      expect((await jsonOf(res)).code).toBe('caldav_read_only');
    }
    expect(dav.calls.length).toBe(before);
  });

  it('INV-24: an id of another user, or an address off the account server, answers 404 and reaches no server', async () => {
    const { list, tasks } = await seeded();
    const before = dav.calls.length;
    const t = tasks[0];
    const offServer = encodeRef(accountId, 'https://evil.example/dav/ann/chores/');
    const requests = [
      call('GET', `/api/tasks/lists/${list.id}/tasks`, undefined, 'bob'),
      call('POST', `/api/tasks/lists/${list.id}/tasks`, { summary: 'x' }, 'bob'),
      call('PUT', `/api/tasks/items/${t.id}`, { etag: t.etag }, 'bob'),
      call('POST', `/api/tasks/items/${t.id}/complete`, { etag: t.etag }, 'bob'),
      call('DELETE', `/api/tasks/items/${t.id}?etag=x`, undefined, 'bob'),
      call('PUT', `/api/tasks/lists/${list.id}`, { name: 'Mine now' }, 'bob'),
      call('DELETE', `/api/tasks/lists/${list.id}`, undefined, 'bob'),
      call('GET', `/api/tasks/lists/${offServer}/tasks`),
      call('PUT', `/api/tasks/items/${offServer}`, { etag: 'x' }),
      call('PUT', `/api/tasks/lists/${offServer}`, { name: 'x' }),
      call('DELETE', `/api/tasks/lists/${offServer}`),
    ];
    for (const res of await Promise.all(requests)) {
      expect(res.status).toBe(404);
      expect(await jsonOf(res)).toEqual({ error: 'Not found' });
    }
    expect(dav.calls.length).toBe(before);
    expect(await jsonOf(await call('GET', '/api/tasks/lists', undefined, 'bob'))).toEqual({
      lists: [],
      errors: [],
    });
  });

  // ── Review fixes ──

  it('an id names a discovered list, or a task directly in one, and nothing else', async () => {
    const { list, listUrl } = await seeded();
    const before = dav.calls.length;
    const origin = dav.origin;
    const taskIds = [
      `${listUrl}`, // a collection, not a task
      `${listUrl}sub/`,
      `${listUrl}t1.ics?x=1`,
      `${listUrl}t1.ics#frag`,
      `${listUrl.replace('https://', 'https://ann:pw@')}t1.ics`,
      `${origin}/dav/ann/other/t1.ics`, // in no task list of the account
      `${origin}/dav/t1.ics`,
    ].map((u) => encodeRef(accountId, u));
    const listIds = [
      `${origin}/dav/ann/`, // the home, not a list
      `${origin}/dav/ann/other/`,
      `${listUrl}?x`,
    ].map((u) => encodeRef(accountId, u));
    const requests = [
      ...taskIds.map((id) => call('PUT', `/api/tasks/items/${id}`, { etag: 'x', summary: 'y' })),
      ...taskIds.map((id) => call('DELETE', `/api/tasks/items/${id}?etag=x`)),
      ...listIds.map((id) => call('GET', `/api/tasks/lists/${id}/tasks`)),
      ...listIds.map((id) => call('POST', `/api/tasks/lists/${id}/tasks`, { summary: 'x' })),
      ...listIds.map((id) => call('PUT', `/api/tasks/lists/${id}`, { name: 'x' })),
      ...listIds.map((id) => call('DELETE', `/api/tasks/lists/${id}`)),
      // A task's address is not a list (the first id is the list itself).
      ...taskIds.slice(1).map((id) => call('DELETE', `/api/tasks/lists/${id}`)),
    ];
    for (const res of await Promise.all(requests)) expect(res.status).toBe(404);
    // At most a discovery to refresh the known lists; never a read or write of the address given.
    expect(dav.calls.slice(before).filter((c) => c.method !== 'DISCOVER')).toEqual([]);
    // The list itself still resolves.
    expect((await call('GET', `/api/tasks/lists/${list.id}/tasks`)).status).toBe(200);
  });

  it('an unexpected failure of an account is not shown as is', async () => {
    dav.state.failRaw = 'ECONNRESET at /srv/plimail/node_modules/x.js:12';
    const res = await jsonOf(await call('GET', '/api/tasks/lists'));
    expect(res.errors).toEqual([{ accountId, accountName: 'Home', error: 'Could not read the task lists' }]);
  });

  it('limits how often a user reads the task servers', async () => {
    const { list } = await seeded();
    let last = 200;
    for (let i = 0; i < 60 && last === 200; i++) {
      last = (await call('GET', `/api/tasks/lists/${list.id}/tasks`)).status;
    }
    expect(last).toBe(429);
    const lists = await call('GET', '/api/tasks/lists');
    expect(lists.status).toBe(429);
    expect(lists.headers.get('retry-after')).toMatch(/^\d+$/);
  });

  it('refuses control characters, keeps line breaks in the description only', async () => {
    const { list, listUrl } = await seeded();
    for (const body of [
      { summary: 'Hi\rATTACH:https://evil.test' },
      { summary: 'x', categories: ['a\nb'] },
      { summary: 'x', description: 'a\u0000b' },
      { summary: 'x', description: 'a\rb' },
      { summary: 'x', messageId: 'a@b\r\nX' },
    ]) {
      const res = await call('POST', `/api/tasks/lists/${list.id}/tasks`, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    const ok = await call('POST', `/api/tasks/lists/${list.id}/tasks`, {
      summary: 'Notes',
      description: 'line 1\r\nline 2\nline 3',
    });
    expect(ok.status).toBe(201);
    expect((await jsonOf(ok)).description).toBe('line 1\nline 2\nline 3');
    expect([...(dav.lists.get(listUrl)?.tasks.values() ?? [])].some((t) => /\r(?!\n)/.test(t.ical))).toBe(
      false,
    );
  });

  it('runs at most DAV_PER_USER requests of one user against the servers at once, others wait', async () => {
    dav.addList('Chores');
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    let inFlight = 0;
    let most = 0;
    const real = dav.clients.tasks.discoverTaskLists.bind(dav.clients.tasks);
    dav.clients.tasks.discoverTaskLists = async (...args) => {
      inFlight++;
      most = Math.max(most, inFlight);
      try {
        await gate;
        return await real(...args);
      } finally {
        inFlight--;
      }
    };
    const pending = Array.from({ length: 5 }, () => call('GET', '/api/tasks/lists'));
    await vi.waitFor(() => expect(inFlight).toBe(DAV_PER_USER));
    // Another user is not held by ann's slots.
    expect((await call('GET', '/api/tasks/lists', undefined, 'bob')).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(most).toBe(DAV_PER_USER);
    open();
    const statuses = await Promise.all(pending.map(async (p) => (await p).status));
    expect(statuses).toEqual([200, 200, 200, 200, 200]);
  });

  it('finds a CALDAV_READ_ONLY refusal through the cause the client wraps it in', () => {
    expect(isCaldavReadOnly(new CaldavError('x', {}, { cause: new CaldavReadOnlyError() }))).toBe(true);
    expect(isCaldavReadOnly(new CaldavReadOnlyError())).toBe(true);
    expect(isCaldavReadOnly(new CaldavError('x'))).toBe(false);
  });
});
