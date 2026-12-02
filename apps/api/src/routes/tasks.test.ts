import { encrypt } from '@plimail/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type FakeRemoteDav, fakeRemoteDav } from '../addressBooks/fakeRemoteDav.ts';
import { addUser, createPgliteDb, type PgliteDb } from '../calendar/testDb.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';
import { decodeRef, encodeRef } from './tasks.ts';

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

  it('a task needs a title', async () => {
    const { list } = await seeded();
    expect((await call('POST', `/api/tasks/lists/${list.id}/tasks`, {})).status).toBe(400);
  });

  it('CALDAV_READ_ONLY: writes answer 503 and nothing reaches the server', async () => {
    const { list, tasks } = await seeded();
    process.env.CALDAV_READ_ONLY = '1';
    const before = dav.calls.length;
    const t = tasks[0];
    const writes = [
      call('POST', `/api/tasks/lists/${list.id}/tasks`, { summary: 'x' }),
      call('PUT', `/api/tasks/items/${t.id}`, { etag: t.etag, summary: 'x' }),
      call('POST', `/api/tasks/items/${t.id}/complete`, { etag: t.etag }),
      call('DELETE', `/api/tasks/items/${t.id}?etag=${encodeURIComponent(t.etag)}`),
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
      call('GET', `/api/tasks/lists/${offServer}/tasks`),
      call('PUT', `/api/tasks/items/${offServer}`, { etag: 'x' }),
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
});
