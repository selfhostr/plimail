// The address book and task routes against the lab's Radicale (port 5232) and Postgres, with the real
// clients, the real pinned-IP transports and the admin host policy (private hosts allowed, plaintext to a
// private address). Each run works in collections of its own under the lab login u2. The Lab workflow runs it
// (`pnpm --filter @plimail/api test:db`); without PLIMAIL_TEST_DATABASE_URL it is skipped.
import { randomUUID } from 'node:crypto';
import { CarddavClient } from '@plimail/carddav';
import { encrypt } from '@plimail/core';
import { TasksClient } from '@plimail/tasks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveHostSystem } from '../src/accounts/deps.ts';
import { carddavTransport } from '../src/addressBooks/transport.ts';
import { addUser } from '../src/calendar/testDb.ts';
import { caldavTransport } from '../src/calendar/transport.ts';
import { addressBookRuntime } from '../src/routes/addressBooks.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie } from '../src/testing.ts';

const SERVER = process.env.PLIMAIL_TEST_CARDDAV_URL ?? 'http://127.0.0.1:5232/';
// The lab Radicale listens on loopback, which production never reaches (privateTargets.ts).
const LAB_TARGETS = { allowLoopback: true, portAllowed: () => true };
const USER = 'u2';
const PASSWORD = 'test';
const AUTH = `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}`;
const run = randomUUID().slice(0, 8);
const bookUrl = new URL(`/${USER}/book-${run}/`, SERVER).href;
const listUrl = new URL(`/${USER}/tasks-${run}/`, SERVER).href;
const XRW = { 'X-Requested-With': 'Plimail' };

const url = testDatabaseUrl();

async function dav(method: string, target: string, body?: string) {
  const res = await fetch(target, {
    method,
    headers: { Authorization: AUTH, 'Content-Type': 'application/xml' },
    body,
  });
  await res.arrayBuffer();
  return res.status;
}

describe.skipIf(!url)('address books and tasks against Radicale', () => {
  let t: TestDb;
  let call: (method: string, path: string, body?: unknown) => Response | Promise<Response>;
  let deps: ReturnType<typeof createTestDeps>;

  beforeAll(async () => {
    const book = await dav(
      'MKCOL',
      bookUrl,
      `<?xml version="1.0"?><d:mkcol xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav"><d:set><d:prop><d:resourcetype><d:collection/><c:addressbook/></d:resourcetype><d:displayname>Book ${run}</d:displayname></d:prop></d:set></d:mkcol>`,
    );
    if (book !== 201) throw new Error(`MKCOL ${bookUrl}: ${book}, is the lab Radicale up (pnpm lab:up)?`);
    const list = await dav(
      'MKCALENDAR',
      listUrl,
      `<?xml version="1.0"?><c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:displayname>Tasks ${run}</d:displayname><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>`,
    );
    if (list !== 201) throw new Error(`MKCALENDAR ${listUrl}: ${list}`);

    t = await createTestDb();
    deps = createTestDeps();
    deps.db = t.db;
    // The real network side, as main.ts builds it, with private hosts allowed by the admin.
    deps.calendar.transport = caldavTransport(resolveHostSystem, undefined, LAB_TARGETS);
    deps.calendar.privateHosts.allowed = true;
    deps.remoteDav = {
      carddav: new CarddavClient(carddavTransport(resolveHostSystem, LAB_TARGETS)),
      tasks: new TasksClient(deps.calendar.transport),
    };
    const userId = await addUser(t.db);
    deps.users.add(userId);
    const cookie = await loginCookie(deps, { userId });
    const { app } = createTestApp(deps);
    call = (method, path, body) =>
      app.request(path, {
        method,
        headers: {
          cookie,
          ...(method === 'GET' ? {} : XRW),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    await t.db
      .insertInto('caldav_accounts')
      .values({
        user_id: userId,
        name: 'Lab',
        server_url: SERVER,
        username: USER,
        password: encrypt(PASSWORD, deps.calendar.encryptionKey) as string,
      })
      .execute();
  });

  afterAll(async () => {
    await dav('DELETE', bookUrl).catch(() => {});
    await dav('DELETE', listUrl).catch(() => {});
    await t?.close();
  });

  it('address books: add, sync, write back, suggest', async () => {
    const added = await call('POST', '/api/address-books/accounts', {
      serverUrl: SERVER,
      username: USER,
      password: PASSWORD,
    });
    expect(added.status).toBe(200);
    const account = await jsonOf(added);
    await addressBookRuntime(deps).idle();
    const books = await jsonOf(await call('GET', '/api/address-books'));
    const book = books.find((b: { name: string }) => b.name === `Book ${run}`);
    expect(book).toMatchObject({ readOnly: false, contactCount: 0 });

    const created = await call('POST', `/api/address-books/${book.id}/contacts`, {
      name: { given: 'Zoé', family: 'Lab' },
      emails: [{ value: `zoe-${run}@lab.test`, types: ['work'], pref: true }],
    });
    expect(created.status).toBe(201);
    const zoe = await jsonOf(created);

    // A sync brings the server's version (and its etag) back.
    const synced = await jsonOf(await call('POST', `/api/address-books/accounts/${account.id}/sync`));
    expect(synced.ok).toBe(true);
    const { contacts } = await jsonOf(await call('GET', `/api/address-books/${book.id}/contacts`));
    expect(contacts).toHaveLength(1);
    const current = contacts[0];
    expect(current).toMatchObject({ id: zoe.id, formattedName: 'Zoé Lab' });
    expect(current.etag).toBeTruthy();

    const updated = await call('PUT', `/api/address-books/contacts/${current.id}`, {
      etag: current.etag,
      organization: 'Plimail Lab',
    });
    expect(updated.status).toBe(200);
    const after = await jsonOf(updated);

    const raw = await fetch(new URL(`${zoe.uid}.vcf`, bookUrl), { headers: { Authorization: AUTH } });
    expect(await raw.text()).toContain('ORG:Plimail Lab');

    const suggest = await jsonOf(await call('GET', '/api/address-books/suggest?q=zoe'));
    expect(suggest.suggestions).toEqual([{ name: 'Zoé Lab', email: `zoe-${run}@lab.test`, uid: zoe.uid }]);

    const stale = await call(
      'DELETE',
      `/api/address-books/contacts/${current.id}?etag=${encodeURIComponent(current.etag)}`,
    );
    expect(stale.status).toBe(409);
    // Radicale names the version it stored: the next write goes without a sync.
    expect(after.etag).toBeTruthy();
    const del = await call(
      'DELETE',
      `/api/address-books/contacts/${current.id}?etag=${encodeURIComponent(after.etag)}`,
    );
    expect(del.status).toBe(200);
    const gone = await fetch(new URL(`${zoe.uid}.vcf`, bookUrl), { headers: { Authorization: AUTH } });
    expect(gone.status).toBe(404);
  });

  it('tasks: list, create, update, complete, delete', async () => {
    const { lists, errors } = await jsonOf(await call('GET', '/api/tasks/lists'));
    expect(errors).toEqual([]);
    const list = lists.find((l: { name: string }) => l.name === `Tasks ${run}`);
    expect(list).toBeTruthy();

    const created = await call('POST', `/api/tasks/lists/${list.id}/tasks`, {
      summary: 'Lab task',
      due: { value: '2026-12-24', dateOnly: true },
    });
    expect(created.status).toBe(201);
    const { tasks } = await jsonOf(await call('GET', `/api/tasks/lists/${list.id}/tasks`));
    expect(tasks).toHaveLength(1);
    const task = tasks[0];
    expect(task).toMatchObject({ summary: 'Lab task', due: { value: '2026-12-24', dateOnly: true } });

    const updated = await jsonOf(
      await call('PUT', `/api/tasks/items/${task.id}`, { etag: task.etag, priority: 2 }),
    );
    expect(updated.priority).toBe(2);
    const { tasks: again } = await jsonOf(await call('GET', `/api/tasks/lists/${list.id}/tasks`));
    const done = await jsonOf(
      await call('POST', `/api/tasks/items/${task.id}/complete`, { etag: again[0].etag }),
    );
    expect(done).toMatchObject({ status: 'COMPLETED', advanced: false });

    const stale = await call('DELETE', `/api/tasks/items/${task.id}?etag=${encodeURIComponent(task.etag)}`);
    expect(stale.status).toBe(409);
    const { tasks: last } = await jsonOf(await call('GET', `/api/tasks/lists/${list.id}/tasks`));
    const del = await call('DELETE', `/api/tasks/items/${task.id}?etag=${encodeURIComponent(last[0].etag)}`);
    expect(del.status).toBe(200);
    expect((await jsonOf(await call('GET', `/api/tasks/lists/${list.id}/tasks`))).tasks).toEqual([]);
  });

  it('tasks: a new list (MKCALENDAR, VTODO only) takes a task at once', async () => {
    const created = await call('POST', '/api/tasks/lists', { name: `New ${run}`, color: '#3366ff' });
    expect(created.status).toBe(201);
    const list = await jsonOf(created);
    expect(list).toMatchObject({ name: `New ${run}`, readOnly: false });
    const task = await call('POST', `/api/tasks/lists/${list.id}/tasks`, { summary: 'In the new list' });
    expect(task.status).toBe(201);
    const { lists } = await jsonOf(await call('GET', '/api/tasks/lists'));
    expect(lists.map((l: { id: string }) => l.id)).toContain(list.id);
    const url = Buffer.from(list.id.slice(list.id.indexOf('.') + 1), 'base64url').toString('utf8');
    expect(await dav('DELETE', url)).toBeLessThan(300);
  });

  it('tasks: repeat, reminder and order round-trip through Radicale', async () => {
    const { lists } = await jsonOf(await call('GET', '/api/tasks/lists'));
    const list = lists.find((l: { name: string }) => l.name === `Tasks ${run}`);
    const created = await call('POST', `/api/tasks/lists/${list.id}/tasks`, {
      summary: 'Lab repeat',
      due: { value: '2026-12-24', dateOnly: true },
      rrule: 'FREQ=MONTHLY;BYMONTHDAY=24',
      reminderMinutes: 15,
      sortOrder: 2048,
    });
    expect(created.status).toBe(201);
    const { tasks } = await jsonOf(await call('GET', `/api/tasks/lists/${list.id}/tasks`));
    const task = tasks.find((t: { summary: string }) => t.summary === 'Lab repeat');
    expect(task).toMatchObject({ rrule: 'FREQ=MONTHLY;BYMONTHDAY=24', reminderMinutes: 15, sortOrder: 2048 });
    const updated = await jsonOf(
      await call('PUT', `/api/tasks/items/${task.id}`, {
        etag: task.etag,
        reminderMinutes: 60,
        sortOrder: 1024,
      }),
    );
    expect(updated).toMatchObject({
      rrule: 'FREQ=MONTHLY;BYMONTHDAY=24',
      reminderMinutes: 60,
      sortOrder: 1024,
    });
    const { tasks: again } = await jsonOf(await call('GET', `/api/tasks/lists/${list.id}/tasks`));
    const fresh = again.find((t: { id: string }) => t.id === task.id);
    expect(fresh).toMatchObject({ reminderMinutes: 60, sortOrder: 1024 });
    const done = await jsonOf(
      await call('POST', `/api/tasks/items/${task.id}/complete`, { etag: fresh.etag }),
    );
    expect(done).toMatchObject({ advanced: true, due: { value: '2027-01-24' }, reminderMinutes: 60 });
  });

  it('tasks: rename then delete a list; a calendar that takes events is not deleted', async () => {
    const made = await jsonOf(await call('POST', '/api/tasks/lists', { name: `Doomed ${run}` }));
    const renamed = await call('PUT', `/api/tasks/lists/${made.id}`, {
      name: `Renamed ${run}`,
      color: '#112233',
    });
    expect(renamed.status).toBe(200);
    expect(await jsonOf(renamed)).toMatchObject({ id: made.id, name: `Renamed ${run}`, color: '#112233' });
    expect(
      (await call('POST', `/api/tasks/lists/${made.id}/tasks`, { summary: 'Goes with it' })).status,
    ).toBe(201);
    const del = await call('DELETE', `/api/tasks/lists/${made.id}`);
    expect(del.status).toBe(200);
    const { lists } = await jsonOf(await call('GET', '/api/tasks/lists'));
    expect(lists.map((l: { id: string }) => l.id)).not.toContain(made.id);
    expect((await call('GET', `/api/tasks/lists/${made.id}/tasks`)).status).toBe(404);

    const mixedUrl = new URL(`/${USER}/mixed-${run}/`, SERVER).href;
    expect(
      await dav(
        'MKCALENDAR',
        mixedUrl,
        `<?xml version="1.0"?><c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:displayname>Mixed ${run}</d:displayname><c:supported-calendar-component-set><c:comp name="VEVENT"/><c:comp name="VTODO"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>`,
      ),
    ).toBe(201);
    try {
      const { lists: withMixed } = await jsonOf(await call('GET', '/api/tasks/lists'));
      const mixed = withMixed.find((l: { name: string }) => l.name === `Mixed ${run}`);
      const refused = await call('DELETE', `/api/tasks/lists/${mixed.id}`);
      expect(refused.status).toBe(409);
      expect((await jsonOf(refused)).code).toBe('calendar_list');
    } finally {
      await dav('DELETE', mixedUrl);
    }
  });
});
