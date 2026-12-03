import { bindCredentials, CaldavError } from '@plimail/calendar';
import {
  fakeTransport,
  multistatus,
  response,
  type SeenRequest,
  xml,
} from '@plimail/calendar/testing/fakeDav';
import { describe, expect, it } from 'vitest';
import { TaskConflictError } from './errors.ts';
import { SCHEMES_MAX, type TaskSyncState, TasksClient } from './tasksClient.ts';
import { parseTask } from './vtodo.ts';

const BASE = 'https://dav.example.test';
const LIST = `${BASE}/cal/u1/tasks/`;
const creds = bindCredentials(BASE, { username: 'u1', password: 'pw' });
const NOW = new Date('2026-12-10T12:00:00Z');

const vtodo = (uid: string, summary: string, extra: string[] = []) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VTODO',
    `UID:${uid}`,
    `SUMMARY:${summary}`,
    ...extra,
    'END:VTODO',
    'END:VCALENDAR',
  ].join('\r\n');
const vevent = (uid: string) =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART:20261201T090000Z\r\nEND:VEVENT\r\nEND:VCALENDAR`;

const etagProp = (etag: string) => `<d:getetag>${etag}</d:getetag>`;
const dataProps = (etag: string, ical: string) =>
  `${etagProp(etag)}<cal:calendar-data>${ical.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</cal:calendar-data>`;
const gone = (href: string) =>
  `<d:response><d:href>${href}</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`;
const syncAnswer = (token: string, ...responses: string[]) =>
  xml(
    multistatus(...responses).replace(
      '</d:multistatus>',
      `<d:sync-token>${token}</d:sync-token></d:multistatus>`,
    ),
  );

const kind = (req: SeenRequest): string => {
  if (req.method === 'REPORT' && req.body.includes('sync-collection')) return 'sync';
  if (req.method === 'REPORT' && req.body.includes('calendar-multiget')) return 'multiget';
  return req.method;
};

// Answers each multiget from `objects`, a missing href with 404.
const multigetFrom = (objects: Record<string, { etag: string; ical: string }>) => (req: SeenRequest) => {
  const hrefs = [...req.body.matchAll(/<d:href>([^<]+)<\/d:href>/g)].map((m) => m[1] ?? '');
  return xml(
    multistatus(
      ...hrefs.map((h) => {
        const o = objects[h];
        return o ? response(h, dataProps(o.etag, o.ical)) : gone(h);
      }),
    ),
  );
};

describe('listTaskLists', () => {
  it('keeps the calendars that accept VTODO or do not say, and drops events-only ones', async () => {
    const { transport, seen } = fakeTransport(() =>
      xml(
        multistatus(
          response('/cal/u1/', '<d:resourcetype><d:collection/></d:resourcetype>'),
          response(
            '/cal/u1/tasks/',
            '<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype><d:displayname>Todo</d:displayname><cal:supported-calendar-component-set><cal:comp name="VTODO"/></cal:supported-calendar-component-set><d:sync-token>http://x/sync/1</d:sync-token><x1:calendar-color>#FF8800FF</x1:calendar-color>',
          ),
          response(
            '/cal/u1/events/',
            '<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype><cal:supported-calendar-component-set><cal:comp name="VEVENT"/></cal:supported-calendar-component-set>',
          ),
          response('/cal/u1/mixed/', '<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>'),
        ),
      ),
    );
    const listing = await new TasksClient(transport).listTaskLists(`${BASE}/cal/u1/`, creds);
    expect(listing.lists.map((l) => [l.url, l.name, l.color, l.supportsSync, l.components])).toEqual([
      [LIST, 'Todo', '#ff8800', true, ['VTODO']],
      [`${BASE}/cal/u1/mixed/`, 'mixed', null, false, []],
    ]);
    expect(seen[0]?.body).toContain('supported-calendar-component-set');
  });
});

describe('syncTaskList', () => {
  it('syncs fully, then by token: events are not tasks, and only a 404 removes a task', async () => {
    const objects: Record<string, { etag: string; ical: string }> = {
      '/cal/u1/tasks/a.ics': { etag: '"a1"', ical: vtodo('a', 'First') },
      '/cal/u1/tasks/b.ics': { etag: '"b1"', ical: vtodo('b', 'Second') },
      '/cal/u1/tasks/e.ics': { etag: '"e1"', ical: vevent('e') },
    };
    let round = 0;
    const { transport, seen } = fakeTransport((req) => {
      if (kind(req) === 'multiget') return multigetFrom(objects)(req);
      if (round === 0) {
        return syncAnswer(
          'tok-1',
          ...Object.entries(objects).map(([href, o]) => response(href, etagProp(o.etag))),
        );
      }
      expect(req.body).toContain('<d:sync-token>tok-1</d:sync-token>');
      return syncAnswer(
        'tok-2',
        response('/cal/u1/tasks/a.ics', etagProp('"a2"')),
        gone('/cal/u1/tasks/b.ics'),
      );
    });
    const client = new TasksClient(transport);
    const first = await client.syncTaskList(LIST, null, creds);
    expect(first.method).toBe('sync-collection');
    expect(first.changed.map((t) => t.task.summary).sort()).toEqual(['First', 'Second']);
    expect(first.removed).toEqual([]);
    expect(first.state.syncToken).toBe('tok-1');
    expect(first.state.objects[`${LIST}e.ics`]).toEqual({ etag: '"e1"', task: false });

    round = 1;
    objects['/cal/u1/tasks/a.ics'] = { etag: '"a2"', ical: vtodo('a', 'First, edited') };
    seen.length = 0;
    const second = await client.syncTaskList(LIST, first.state, creds);
    expect(second.changed.map((t) => [t.url, t.etag, t.task.summary])).toEqual([
      [`${LIST}a.ics`, '"a2"', 'First, edited'],
    ]);
    expect(second.removed).toEqual([`${LIST}b.ics`]);
    expect(Object.keys(second.state.objects).sort()).toEqual([`${LIST}a.ics`, `${LIST}e.ics`]);
    // Only the changed object was fetched.
    expect(seen.filter((r) => kind(r) === 'multiget').map((r) => r.body.match(/<d:href>/g)?.length)).toEqual([
      1,
    ]);
  });

  it('does not take a task missing from an incremental report for deleted', async () => {
    const previous: TaskSyncState = {
      syncToken: 'tok-1',
      ctag: null,
      objects: { [`${LIST}a.ics`]: { etag: '"a1"', task: true } },
    };
    const { transport } = fakeTransport(() => syncAnswer('tok-2'));
    const result = await new TasksClient(transport).syncTaskList(LIST, previous, creds);
    expect(result.removed).toEqual([]);
    expect(result.state.objects).toEqual(previous.objects);
  });

  it('starts over with a full sync when the server forgot the token', async () => {
    const previous: TaskSyncState = {
      syncToken: 'old',
      ctag: null,
      objects: {
        [`${LIST}a.ics`]: { etag: '"a1"', task: true },
        [`${LIST}gone.ics`]: { etag: '"g1"', task: true },
      },
    };
    const { transport, seen } = fakeTransport((req) => {
      if (kind(req) === 'sync' && req.body.includes('>old<'))
        return xml('<d:error xmlns:d="DAV:"><d:valid-sync-token/></d:error>', 403);
      return syncAnswer('fresh', response('/cal/u1/tasks/a.ics', etagProp('"a1"')));
    });
    const result = await new TasksClient(transport).syncTaskList(LIST, previous, creds);
    expect(result.method).toBe('sync-collection');
    expect(result.removed).toEqual([`${LIST}gone.ics`]);
    expect(result.changed).toEqual([]);
    expect(seen.map(kind)).toEqual(['sync', 'sync']);
  });

  it('falls back to ctag and etags when sync-collection is not supported', async () => {
    let ctag = 'c1';
    const { transport, seen } = fakeTransport((req) => {
      if (kind(req) === 'sync') return new Response('', { status: 501 });
      if (kind(req) === 'multiget')
        return multigetFrom({ '/cal/u1/tasks/a.ics': { etag: '"a1"', ical: vtodo('a', 'First') } })(req);
      if (req.headers.Depth === '0')
        return xml(multistatus(response('/cal/u1/tasks/', `<cs:getctag>${ctag}</cs:getctag>`)));
      return xml(
        multistatus(
          response('/cal/u1/tasks/', '<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>'),
          response(
            '/cal/u1/tasks/a.ics',
            `${etagProp('"a1"')}<d:getcontenttype>text/calendar</d:getcontenttype>`,
          ),
        ),
      );
    });
    const client = new TasksClient(transport);
    const first = await client.syncTaskList(LIST, null, creds);
    expect(first.method).toBe('etag');
    expect(first.changed.map((t) => t.task.uid)).toEqual(['a']);
    expect(first.state.ctag).toBe('c1');

    seen.length = 0;
    const again = await client.syncTaskList(LIST, first.state, creds);
    expect(again.method).toBe('unchanged');
    expect(seen.map(kind)).toEqual(['sync', 'PROPFIND']);

    ctag = 'c2';
    const withRemoval = await client.syncTaskList(
      LIST,
      {
        ...first.state,
        objects: { ...first.state.objects, [`${LIST}old.ics`]: { etag: '"o"', task: true } },
      },
      creds,
    );
    expect(withRemoval.removed).toEqual([`${LIST}old.ics`]);
    expect(withRemoval.changed).toEqual([]);
  });

  it('fails on a truncated listing rather than reading it as deletions', async () => {
    const { transport } = fakeTransport((req) => {
      if (kind(req) === 'sync') return new Response('', { status: 405 });
      if (req.headers.Depth === '0')
        return xml(multistatus(response('/cal/u1/tasks/', '<cs:getctag>c9</cs:getctag>')));
      return xml(
        multistatus(
          `<d:response><d:href>/cal/u1/tasks/</d:href><d:status>HTTP/1.1 507 Insufficient Storage</d:status></d:response>`,
        ),
      );
    });
    const previous: TaskSyncState = {
      syncToken: null,
      ctag: 'c1',
      objects: { [`${LIST}a.ics`]: { etag: '"a"', task: true } },
    };
    await expect(new TasksClient(transport).syncTaskList(LIST, previous, creds)).rejects.toThrow(/truncated/);
  });

  it('fails when a multiget leaves an object out', async () => {
    const { transport } = fakeTransport((req) =>
      kind(req) === 'multiget'
        ? xml(multistatus())
        : syncAnswer('t', response('/cal/u1/tasks/a.ics', etagProp('"a"'))),
    );
    await expect(new TasksClient(transport).syncTaskList(LIST, null, creds)).rejects.toThrow(
      /did not return 1/,
    );
  });

  it('reports a task turned into an event apart from deletions', async () => {
    const previous: TaskSyncState = {
      syncToken: 't1',
      ctag: null,
      objects: { [`${LIST}a.ics`]: { etag: '"a1"', task: true } },
    };
    const { transport } = fakeTransport((req) =>
      kind(req) === 'multiget'
        ? multigetFrom({ '/cal/u1/tasks/a.ics': { etag: '"a2"', ical: vevent('a') } })(req)
        : syncAnswer('t2', response('/cal/u1/tasks/a.ics', etagProp('"a2"'))),
    );
    const result = await new TasksClient(transport).syncTaskList(LIST, previous, creds);
    expect(result.removed).toEqual([]);
    expect(result.noLongerTasks).toEqual([`${LIST}a.ics`]);
  });
});

describe('writes', () => {
  const task = parseTask(vtodo('t-1', 'Call Ann')) ?? (null as never);

  it('creates with If-None-Match: * and maps a 412 to a conflict', async () => {
    let status = 201;
    const { transport, seen } = fakeTransport(
      () => new Response(null, { status, headers: { etag: '"n1"' } }),
    );
    const client = new TasksClient(transport);
    const created = await client.createTask(LIST, task, creds);
    expect(created).toMatchObject({ url: `${LIST}t-1.ics`, etag: '"n1"' });
    const put = seen.find((r) => r.method === 'PUT');
    expect(put?.headers['If-None-Match']).toBe('*');
    expect(put?.headers['If-Match']).toBeUndefined();
    expect(put?.body).toContain('SUMMARY:Call Ann');

    status = 412;
    const err = await client.createTask(LIST, task, creds).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TaskConflictError);
    expect(err).toMatchObject({ url: `${LIST}t-1.ics`, expectedEtag: null, conflict: true });
  });

  it('updates and deletes with If-Match, and a 412 is a conflict, never an overwrite', async () => {
    const current = {
      url: `${LIST}t-1.ics`,
      etag: '"v1"',
      ical: vtodo('t-1', 'Call Ann', ['X-KEEP:1']),
      task,
    };
    const { transport, seen } = fakeTransport(() => new Response(null, { status: 412 }));
    const client = new TasksClient(transport);
    await expect(client.updateTask(current, { ...task, summary: 'Call Bob' }, creds)).rejects.toBeInstanceOf(
      TaskConflictError,
    );
    await expect(client.deleteTask(current.url, '"v1"', creds)).rejects.toBeInstanceOf(TaskConflictError);
    expect(
      seen
        .filter((r) => r.method === 'PUT' || r.method === 'DELETE')
        .map((r) => [r.method, r.headers['If-Match']]),
    ).toEqual([
      ['PUT', '"v1"'],
      ['DELETE', '"v1"'],
    ]);
    expect(seen.find((r) => r.method === 'PUT')?.body).toContain('X-KEEP:1');
    // One conflict, one PUT: no retry without the precondition.
    expect(seen.filter((r) => r.method === 'PUT')).toHaveLength(1);
  });

  it('refuses to update a task whose version is not known', async () => {
    const { transport, seen } = fakeTransport(() => new Response(null, { status: 204 }));
    const current = { url: `${LIST}t-1.ics`, etag: null, ical: vtodo('t-1', 'x'), task };
    await expect(new TasksClient(transport).updateTask(current, task, creds)).rejects.toBeInstanceOf(
      CaldavError,
    );
    expect(seen).toEqual([]);
  });

  it('completes a recurring task by putting its next instance', async () => {
    const ical = vtodo('r', 'Weekly report', ['DUE;VALUE=DATE:20261204', 'RRULE:FREQ=WEEKLY']);
    const { transport, seen } = fakeTransport(
      () => new Response(null, { status: 204, headers: { etag: '"v2"' } }),
    );
    const done = await new TasksClient(transport).completeTask(
      { url: `${LIST}r.ics`, etag: '"v1"', ical, task: parseTask(ical) ?? (null as never) },
      creds,
      NOW,
    );
    expect(done.advanced).toBe(true);
    expect(done.task.due?.value).toBe('2026-12-11');
    expect(seen.find((r) => r.method === 'PUT')?.headers['If-Match']).toBe('"v1"');
  });
});

describe('credentials', () => {
  it('does not follow a listing redirect to another origin', async () => {
    const { transport, seen } = fakeTransport(
      () => new Response(null, { status: 301, headers: { location: 'https://evil.test/cal/' } }),
    );
    const err = await new TasksClient(transport)
      .listTaskLists(`${BASE}/cal/u1/`, creds)
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ otherOrigin: 'https://evil.test/cal/' });
    expect(seen.map((r) => r.url)).toEqual([`${BASE}/cal/u1/`]);
  });

  it('sends no password before the server asks, then Basic', async () => {
    const { transport, seen } = fakeTransport((req) =>
      req.headers.Authorization
        ? xml(multistatus())
        : new Response(null, { status: 401, headers: { 'www-authenticate': 'Basic realm="x"' } }),
    );
    await new TasksClient(transport).listTaskLists(`${BASE}/cal/u1/`, creds);
    expect(seen.map((r) => r.headers.Authorization?.split(' ')[0] ?? null)).toEqual([null, 'Basic']);
  });
});

describe('createTaskList', () => {
  const HOME = '/cal/u1/';
  // A server with a calendar home: discovery, then MKCALENDAR (or extended MKCOL), then the listing.
  function server(mkcalendar: number, { listsIt = true, mkcol = 201 } = {}) {
    const made: string[] = [];
    return fakeTransport((req) => {
      const path = new URL(req.url).pathname;
      if (req.method === 'PROPFIND' && req.body.includes('current-user-principal')) {
        return xml(
          multistatus(
            response(path, `<d:current-user-principal><d:href>${HOME}</d:href></d:current-user-principal>`),
          ),
        );
      }
      if (req.method === 'PROPFIND' && req.body.includes('calendar-home-set')) {
        return xml(
          multistatus(
            response(path, `<cal:calendar-home-set><d:href>${HOME}</d:href></cal:calendar-home-set>`),
          ),
        );
      }
      if (req.method === 'MKCALENDAR') {
        if (mkcalendar === 201) made.push(path);
        return new Response(null, { status: mkcalendar });
      }
      if (req.method === 'MKCOL') {
        if (mkcol === 201) made.push(path);
        return new Response(null, { status: mkcol });
      }
      if (req.method === 'PROPFIND' && path === HOME) {
        const comp = listsIt ? 'VTODO' : 'VEVENT';
        return xml(
          multistatus(
            response(HOME, '<d:resourcetype><d:collection/></d:resourcetype>'),
            ...made.map((p) =>
              response(
                p,
                `<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype><d:displayname>Errands &amp; more</d:displayname><x1:calendar-color>#3366ff</x1:calendar-color><cal:supported-calendar-component-set><cal:comp name="${comp}"/></cal:supported-calendar-component-set>`,
              ),
            ),
          ),
        );
      }
      return new Response(null, { status: 404 });
    });
  }

  it('makes a VTODO calendar under a new name in the home and answers it as listed', async () => {
    const { transport, seen } = server(201);
    const list = await new TasksClient(transport).createTaskList(
      BASE,
      { name: 'Errands & more', color: '#3366ff' },
      creds,
    );
    const mk = seen.find((r) => r.method === 'MKCALENDAR');
    expect(mk?.url).toMatch(new RegExp(`^${BASE}/cal/u1/[0-9a-f-]{36}/$`));
    expect(mk?.body).toContain('<c:mkcalendar');
    expect(mk?.body).toContain('<d:displayname>Errands &amp; more</d:displayname>');
    expect(mk?.body).toContain('<c:comp name="VTODO"/>');
    expect(mk?.body).not.toContain('VEVENT');
    expect(mk?.body).toContain('<a:calendar-color>#3366ff</a:calendar-color>');
    expect(list).toMatchObject({ url: mk?.url, name: 'Errands & more', color: '#3366ff', readOnly: false });
    expect(seen.some((r) => r.method === 'MKCOL')).toBe(false);
  });

  it('falls back to the extended MKCOL when MKCALENDAR is not supported', async () => {
    const { transport, seen } = server(405);
    const list = await new TasksClient(transport).createTaskList(BASE, { name: 'Todo' }, creds);
    const mkcol = seen.find((r) => r.method === 'MKCOL');
    expect(mkcol?.body).toContain('<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>');
    expect(mkcol?.body).toContain('<c:comp name="VTODO"/>');
    expect(mkcol?.body).not.toContain('calendar-color');
    expect(list.url).toBe(mkcol?.url);
  });

  it('a refusal other than 405/501 is an error, and no MKCOL follows', async () => {
    const { transport, seen } = server(403);
    await expect(
      new TasksClient(transport).createTaskList(BASE, { name: 'Todo' }, creds),
    ).rejects.toMatchObject({
      status: 403,
    });
    expect(seen.some((r) => r.method === 'MKCOL')).toBe(false);
  });

  it('a list the server does not offer for tasks is an error', async () => {
    const { transport } = server(201, { listsIt: false });
    await expect(new TasksClient(transport).createTaskList(BASE, { name: 'Todo' }, creds)).rejects.toThrow(
      'does not offer it for tasks',
    );
  });

  it('CALDAV_READ_ONLY: nothing is created', async () => {
    const { transport, seen } = server(201);
    process.env.CALDAV_READ_ONLY = '1';
    try {
      await expect(
        new TasksClient(transport).createTaskList(BASE, { name: 'Todo' }, creds),
      ).rejects.toThrow();
    } finally {
      delete process.env.CALDAV_READ_ONLY;
    }
    expect(seen.some((r) => r.method === 'MKCALENDAR' || r.method === 'MKCOL')).toBe(false);
  });
});

describe('updateTaskList and deleteTaskList', () => {
  const propstat = (prop: string, status: string) =>
    `<d:response><d:href>/cal/u1/tasks/</d:href><d:propstat><d:prop>${prop}</d:prop><d:status>HTTP/1.1 ${status}</d:status></d:propstat></d:response>`;

  it('renames with a PROPPATCH of displayname and the color', async () => {
    const { transport, seen } = fakeTransport(() => xml(multistatus(propstat('<d:displayname/>', '200 OK'))));
    await new TasksClient(transport).updateTaskList(LIST, { name: 'Home & garden', color: '#3366ff' }, creds);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.method).toBe('PROPPATCH');
    expect(seen[0]?.url).toBe(LIST);
    expect(seen[0]?.body).toContain('<d:propertyupdate');
    expect(seen[0]?.body).toContain('<d:displayname>Home &amp; garden</d:displayname>');
    expect(seen[0]?.body).toContain('<a:calendar-color>#3366ff</a:calendar-color>');
    expect(seen[0]?.body).not.toContain('<d:remove>');
  });

  it('removes the color with null, and leaves it alone when not given', async () => {
    const { transport, seen } = fakeTransport(() => new Response(null, { status: 200 }));
    const client = new TasksClient(transport);
    await client.updateTaskList(LIST, { name: 'x', color: null }, creds);
    await client.updateTaskList(LIST, { name: 'x' }, creds);
    expect(seen[0]?.body).toContain('<d:remove><d:prop><a:calendar-color/></d:prop></d:remove>');
    expect(seen[1]?.body).not.toContain('calendar-color');
  });

  it('a property the server refuses is an error naming it', async () => {
    const { transport } = fakeTransport(() =>
      xml(multistatus(propstat('<d:displayname/>', '403 Forbidden'))),
    );
    await expect(new TasksClient(transport).updateTaskList(LIST, { name: 'x' }, creds)).rejects.toThrow(
      'displayname (403 Forbidden)',
    );
  });

  it('deletes the collection, and one already gone counts as deleted', async () => {
    let status = 204;
    const { transport, seen } = fakeTransport(() => new Response(null, { status }));
    const client = new TasksClient(transport);
    await client.deleteTaskList(`${BASE}/cal/u1/tasks`, creds);
    expect(seen[0]).toMatchObject({ method: 'DELETE', url: LIST });
    status = 404;
    await client.deleteTaskList(LIST, creds);
    status = 403;
    await expect(client.deleteTaskList(LIST, creds)).rejects.toMatchObject({ status: 403 });
  });

  it('CALDAV_READ_ONLY: nothing is sent', async () => {
    const { transport, seen } = fakeTransport(() => new Response(null, { status: 204 }));
    process.env.CALDAV_READ_ONLY = '1';
    try {
      const client = new TasksClient(transport);
      await expect(client.updateTaskList(LIST, { name: 'x' }, creds)).rejects.toThrow();
      await expect(client.deleteTaskList(LIST, creds)).rejects.toThrow();
    } finally {
      delete process.env.CALDAV_READ_ONLY;
    }
    expect(seen).toEqual([]);
  });
});

describe('sign-in schemes held', () => {
  it(`remembers at most ${SCHEMES_MAX} origins, the oldest first out`, async () => {
    const { transport } = fakeTransport((req) =>
      req.headers.Authorization
        ? xml(multistatus())
        : new Response('', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="x"' } }),
    );
    const client = new TasksClient(transport);
    for (let i = 0; i <= SCHEMES_MAX; i++) {
      const origin = `https://dav${i}.example.test`;
      await client.listTaskLists(
        `${origin}/cal/`,
        bindCredentials(origin, { username: 'u', password: 'pw' }),
      );
    }
    expect(client.schemesHeld).toBe(SCHEMES_MAX);
  });
});
