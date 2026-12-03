// Against a Radicale: the lab's (pnpm lab:up, once it has one) or any on PLIMAIL_TEST_CALDAV_URL
// with a u1/test login. Each run works in task lists of its own.

import { randomUUID } from 'node:crypto';
import { bindCredentials, type CaldavTransport } from '@plimail/calendar';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseTask, type Task, TaskConflictError, type TaskSyncState, TasksClient } from '../src/index.ts';

const SERVER = process.env.PLIMAIL_TEST_CALDAV_URL ?? 'http://127.0.0.1:5232/';
const USER = 'u1';
const PASSWORD = 'test';

const transport: CaldavTransport = {
  fetch: (url, init) => fetch(url, init),
  validateHost: async () => null,
};
const creds = bindCredentials(SERVER, { username: USER, password: PASSWORD, allowPrivate: true });
const client = new TasksClient(transport);
const run = randomUUID();
const listUrl = new URL(`/${USER}/tasks-${run}/`, SERVER).href;
const eventsUrl = new URL(`/${USER}/events-${run}/`, SERVER).href;

async function mkcalendar(url: string, comp: string): Promise<void> {
  const res = await fetch(url, {
    method: 'MKCALENDAR',
    headers: {
      Authorization: `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}`,
      'Content-Type': 'application/xml',
    },
    body: `<?xml version="1.0"?><c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:displayname>Lab ${comp}</d:displayname><c:supported-calendar-component-set><c:comp name="${comp}"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>`,
  });
  if (res.status !== 201) throw new Error(`MKCALENDAR ${url}: ${res.status}, is a Radicale up at ${SERVER}?`);
}

const draft = (summary: string, extra: Partial<Task> = {}): Task => ({
  uid: randomUUID(),
  summary,
  description: null,
  start: null,
  due: null,
  status: 'NEEDS-ACTION',
  completed: null,
  priority: null,
  categories: [],
  parentUid: null,
  rrule: null,
  reminderMinutes: null,
  sortOrder: null,
  messageId: null,
  messageUrl: null,
  ...extra,
});

beforeAll(async () => {
  await mkcalendar(listUrl, 'VTODO');
  await mkcalendar(eventsUrl, 'VEVENT');
});

// the collections of this run go away with it, so parallel runs and later runs find the account as it was
afterAll(async () => {
  for (const url of [listUrl, eventsUrl]) {
    await fetch(url, {
      method: 'DELETE',
      headers: { Authorization: `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}` },
    }).catch(() => {});
  }
});

describe('tasks against Radicale', () => {
  it('discovers the task lists and leaves events-only calendars out', async () => {
    const listing = await client.discoverTaskLists(SERVER, creds);
    const urls = listing.lists.map((l) => l.url);
    expect(urls).toContain(listUrl);
    expect(urls).not.toContain(eventsUrl);
    expect(listing.lists.find((l) => l.url === listUrl)?.supportsSync).toBe(true);
  });

  it('creates, syncs, edits under a precondition, completes and deletes', async () => {
    const parent = await client.createTask(listUrl, draft('Prepare the trip'), creds);
    const child = await client.createTask(
      listUrl,
      draft('Book the train', {
        parentUid: parent.task.uid,
        due: { value: '2026-12-15T09:30:00', dateOnly: false, tzid: 'Europe/Zurich' },
        priority: 2,
        categories: ['Travel'],
        messageId: 'booking-123@rail.example',
      }),
      creds,
    );
    await expect(client.createTask(listUrl, child.task, creds)).rejects.toBeInstanceOf(TaskConflictError);

    const first = await client.syncTaskList(listUrl, null, creds);
    expect(first.method).toBe('sync-collection');
    const synced = first.changed.find((t) => t.task.uid === child.task.uid);
    expect(synced?.task).toMatchObject({
      parentUid: parent.task.uid,
      due: { value: '2026-12-15T09:30:00', tzid: 'Europe/Zurich' },
      priority: 2,
      categories: ['Travel'],
      messageId: 'booking-123@rail.example',
      messageUrl: 'mid:booking-123@rail.example',
    });
    if (!synced) throw new Error('not synced');

    // Another client edits the task: the version Plimail holds is now stale.
    const elsewhere = await client.updateTask(
      synced,
      { ...synced.task, summary: 'Book the night train' },
      creds,
    );
    await expect(
      client.updateTask(synced, { ...synced.task, summary: 'Overwrite?' }, creds),
    ).rejects.toBeInstanceOf(TaskConflictError);
    await expect(client.deleteTask(synced.url, synced.etag ?? '', creds)).rejects.toBeInstanceOf(
      TaskConflictError,
    );

    const second = await client.syncTaskList(listUrl, first.state, creds);
    expect(second.changed.map((t) => t.task.summary)).toEqual(['Book the night train']);
    expect(second.removed).toEqual([]);

    const fresh = await client.getTask(elsewhere.url, creds);
    if (!fresh) throw new Error('task gone');
    expect(fresh.task.summary).toBe('Book the night train');
    const done = await client.completeTask(fresh, creds);
    expect(done.advanced).toBe(false);
    expect((await client.getTask(done.url, creds))?.task.status).toBe('COMPLETED');

    const current = await client.getTask(parent.url, creds);
    await client.deleteTask(parent.url, current?.etag ?? '', creds);
    const third = await client.syncTaskList(listUrl, second.state, creds);
    expect(third.removed).toEqual([parent.url]);
  });

  it('moves a recurring task to its next instance when completed', async () => {
    const created = await client.createTask(listUrl, draft('Weekly review'), creds);
    const current = await client.getTask(created.url, creds);
    if (!current) throw new Error('task gone');
    // RRULE is read only for serializeTask: another client writes it.
    const ical = current.ical.replace(
      'END:VTODO',
      'DTSTART;VALUE=DATE:20261204\r\nDUE;VALUE=DATE:20261205\r\nRRULE:FREQ=WEEKLY;COUNT=3\r\nEND:VTODO',
    );
    const res = await fetch(current.url, {
      method: 'PUT',
      headers: {
        Authorization: `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}`,
        'Content-Type': 'text/calendar',
        'If-Match': current.etag ?? '',
      },
      body: ical,
    });
    expect(res.status).toBeLessThan(300);
    const recurring = await client.getTask(current.url, creds);
    if (!recurring) throw new Error('task gone');
    const done = await client.completeTask(recurring, creds);
    expect(done.advanced).toBe(true);
    const stored = await client.getTask(current.url, creds);
    expect(stored?.task).toMatchObject({
      status: 'NEEDS-ACTION',
      start: { value: '2026-12-11', dateOnly: true },
      due: { value: '2026-12-12', dateOnly: true },
      rrule: 'FREQ=WEEKLY;COUNT=2',
    });
  });

  it('falls back to etags and agrees with sync-collection', async () => {
    const viaToken = await client.syncTaskList(listUrl, null, creds);
    const viaEtag = await client.syncTaskList(listUrl, null, creds, { method: 'etag' });
    expect(viaEtag.method).toBe('etag');
    const uids = (s: { changed: { task: Task }[] }) => s.changed.map((t) => t.task.uid).sort();
    expect(uids(viaEtag)).toEqual(uids(viaToken));
    const state: TaskSyncState = viaEtag.state;
    const again = await client.syncTaskList(listUrl, state, creds, { method: 'etag' });
    expect(['unchanged', 'etag']).toContain(again.method);
    expect(again.changed).toEqual([]);
    expect(again.removed).toEqual([]);
    expect(parseTask(viaEtag.changed[0]?.ical ?? '')).not.toBeNull();
  });

  it('writes a repeat, a reminder and an order Radicale keeps, without a start date', async () => {
    const made = await client.createTask(
      listUrl,
      draft('Water the plants', {
        due: { value: '2026-12-04T18:00:00Z', dateOnly: false, tzid: null },
        rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=FR',
        reminderMinutes: 30,
        sortOrder: 1024,
      }),
      creds,
    );
    const stored = await client.getTask(made.url, creds);
    if (!stored) throw new Error('task gone');
    expect(stored.task).toMatchObject({
      rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=FR',
      reminderMinutes: 30,
      sortOrder: 1024,
    });
    const edited = await client.updateTask(
      stored,
      { ...stored.task, reminderMinutes: 0, sortOrder: -5, rrule: null },
      creds,
    );
    const back = await client.getTask(edited.url, creds);
    expect(back?.task).toMatchObject({ rrule: null, reminderMinutes: 0, sortOrder: -5 });
    expect(back?.ical).toContain('BEGIN:VALARM');
  });

  it('renames a list and deletes it with its tasks', async () => {
    const url = new URL(`/${USER}/rename-${run}/`, SERVER).href;
    await mkcalendar(url, 'VTODO');
    await client.createTask(url, draft('Inside'), creds);
    await client.updateTaskList(url, { name: `Renamed ${run}`, color: '#112233' }, creds);
    let listed = (await client.discoverTaskLists(SERVER, creds)).lists.find((l) => l.url === url);
    expect(listed).toMatchObject({ name: `Renamed ${run}`, color: '#112233' });
    await client.updateTaskList(url, { name: `Bare ${run}`, color: null }, creds);
    listed = (await client.discoverTaskLists(SERVER, creds)).lists.find((l) => l.url === url);
    expect(listed).toMatchObject({ name: `Bare ${run}`, color: null });
    await client.deleteTaskList(url, creds);
    expect((await client.discoverTaskLists(SERVER, creds)).lists.map((l) => l.url)).not.toContain(url);
    // Gone already: still deleted.
    await client.deleteTaskList(url, creds);
  });
});
