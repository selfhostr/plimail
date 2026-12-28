import { describe, expect, it } from 'vitest';
import { CaldavClient, type RemoteCalendar } from './caldavClient.ts';
import {
  type CaldavAccountRow,
  CaldavSync,
  type CalendarRow,
  type CalendarSyncStore,
  type StoredEvent,
  SYNC_CONCURRENCY,
} from './caldavSync.ts';
import { fakeTransport, multistatus, response, type SeenRequest, xml } from './testing/fakeDav.ts';

const ORIGIN = 'https://dav.example.org';
const HOME = '/cal/ann/';
const ics = (uid: string, summary: string) =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//t//EN\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTAMP:20260101T000000Z\r\nSUMMARY:${summary}\r\nDTSTART:20260301T090000Z\r\nDTEND:20260301T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;

type RemoteEvent = { etag: string; ical: string };

/** A CalDAV server with calendars at HOME; requests are Basic-authenticated. */
function server() {
  const calendars = new Map<string, { name: string; ctag: string; events: Map<string, RemoteEvent> }>();
  const gone = new Set<string>();
  const handler = (req: SeenRequest): Response => {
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
    if (req.method === 'PROPFIND' && path === HOME) {
      return xml(
        multistatus(
          ...[...calendars].map(([p, c]) =>
            response(
              p,
              `<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype><d:displayname>${c.name}</d:displayname><cs:getctag>${c.ctag}</cs:getctag>`,
            ),
          ),
        ),
      );
    }
    if (req.method === 'PROPFIND' && req.body.includes('<resourcetype/></prop></propfind>')) {
      return gone.has(path)
        ? new Response('', { status: 404 })
        : xml(multistatus(response(path, '<d:resourcetype/>')));
    }
    const cal = calendars.get(path);
    if (req.method === 'REPORT' && cal && req.body.includes('calendar-query')) {
      return xml(
        multistatus(
          ...[...cal.events].map(([name, e]) =>
            response(`${path}${name}`, `<d:getetag>${e.etag}</d:getetag>`),
          ),
        ),
      );
    }
    if (req.method === 'REPORT' && cal && req.body.includes('calendar-multiget')) {
      const hrefs = [...req.body.matchAll(/<href>([^<]+)<\/href>/g)].map((m) => m[1] ?? '');
      return xml(
        multistatus(
          ...hrefs.map((href) => {
            const e = cal.events.get(href.slice(path.length));
            return e
              ? response(
                  href,
                  `<d:getetag>${e.etag}</d:getetag><cal:calendar-data>${e.ical}</cal:calendar-data>`,
                )
              : response(href, '', 'HTTP/1.1 404 Not Found');
          }),
        ),
      );
    }
    return new Response('', { status: 404 });
  };
  return { calendars, gone, handler };
}

/** The store, in memory, with the same guards as the SQL. */
function memoryStore() {
  let clock = Date.parse('2026-03-01T00:00:00Z');
  const account: CaldavAccountRow & { last_error?: string | null; synced?: number } = {
    id: 'acc1',
    user_id: 'user1',
    server_url: `${ORIGIN}/`,
    username: 'ann',
    password: 'enc:pw',
  };
  const calendars: CalendarRow[] = [];
  const events = new Map<string, StoredEvent & { calendarId: string; updatedAt: number }>();
  const key = (calendarId: string, href: string) => `${calendarId} ${href}`;
  let statements = 0;
  const store: CalendarSyncStore = {
    async now() {
      clock += 1000;
      return new Date(clock);
    },
    async account(id) {
      return id === account.id ? account : null;
    },
    async calendarsOf() {
      return calendars.map(({ id, url, name, display_name }) => ({ id, url, name, display_name }));
    },
    async upsertCalendar(_a, url, remote: RemoteCalendar) {
      let row = calendars.find((c) => c.url === url);
      if (!row) {
        row = {
          id: `cal${calendars.length + 1}`,
          user_id: 'user1',
          url,
          name: remote.name,
          display_name: null,
          ctag: null,
          ignored: false,
        };
        calendars.push(row);
      }
      row.name = remote.name;
      return { ...row };
    },
    async eventVersions(calendarId) {
      return [...events.values()]
        .filter((e) => e.calendarId === calendarId)
        .map(({ href, etag }) => ({ href, etag }));
    },
    async deleteEvents(calendarId, hrefs, startedAt) {
      for (const href of hrefs) {
        const e = events.get(key(calendarId, href));
        if (e && e.updatedAt < startedAt.getTime()) events.delete(key(calendarId, href));
      }
    },
    async upsertEvents(calendar, batch, startedAt) {
      statements++;
      const row = calendars.find((c) => c.id === calendar.id);
      if (!row || row.ignored) return;
      for (const ev of batch) {
        const old = events.get(key(calendar.id, ev.href));
        if (old && old.updatedAt >= startedAt.getTime()) continue;
        clock += 1;
        events.set(key(calendar.id, ev.href), { ...ev, calendarId: calendar.id, updatedAt: clock });
      }
    },
    async setCtag(calendarId, ctag) {
      const row = calendars.find((c) => c.id === calendarId);
      if (row && !row.ignored) row.ctag = ctag;
    },
    async deleteCalendars(_a, ids) {
      for (const id of ids)
        calendars.splice(
          calendars.findIndex((c) => c.id === id),
          1,
        );
    },
    async finishSync(_id, error) {
      account.last_error = error;
      account.synced = (account.synced ?? 0) + 1;
    },
    async dueAccounts() {
      return [account.id];
    },
  };
  return {
    store,
    account,
    calendars,
    events,
    /** Calls to upsertEvents so far. */
    statements: () => statements,
    touch: () => {
      clock += 10_000;
    },
  };
}

function setup() {
  const remote = server();
  const { transport, seen } = fakeTransport(remote.handler);
  const mem = memoryStore();
  const logged: string[] = [];
  const sync = new CaldavSync({
    store: mem.store,
    client: new CaldavClient(transport),
    decrypt: (s) => s.replace(/^enc:/, ''),
    allowPrivateHosts: () => false,
    log: { warn: (obj, msg) => logged.push(`${JSON.stringify(obj)} ${msg}`) },
  });
  return { remote, seen, mem, sync, logged };
}

describe('CaldavSync', () => {
  it('pulls calendars and events, then skips a calendar whose ctag has not moved', async () => {
    const { remote, seen, mem, sync } = setup();
    remote.calendars.set('/cal/ann/work/', {
      name: 'Work',
      ctag: 'c1',
      events: new Map([
        ['a.ics', { etag: '"a1"', ical: ics('a', 'Alpha') }],
        ['b.ics', { etag: '"b1"', ical: ics('b', 'Beta') }],
      ]),
    });
    expect(await sync.syncAccount('acc1')).toEqual({ ok: true });
    expect(mem.calendars).toMatchObject([{ url: `${ORIGIN}/cal/ann/work/`, name: 'Work', ctag: 'c1' }]);
    expect([...mem.events.values()].map((e) => [e.href, e.etag, e.uid])).toEqual([
      [`${ORIGIN}/cal/ann/work/a.ics`, '"a1"', 'a'],
      [`${ORIGIN}/cal/ann/work/b.ics`, '"b1"', 'b'],
    ]);
    expect(mem.account.last_error).toBeNull();

    const before = seen.length;
    expect(await sync.syncAccount('acc1')).toEqual({ ok: true });
    const again = seen.slice(before);
    // The kept home is listed directly (no discovery) and no event is listed or fetched.
    expect(again.map((r) => r.method)).toEqual(['PROPFIND']);
  });

  it('writes the events of a first sync in a few statements, not one per event', async () => {
    const { remote, mem, sync } = setup();
    remote.calendars.set('/cal/ann/work/', {
      name: 'Work',
      ctag: 'c1',
      events: new Map(
        Array.from({ length: 450 }, (_, i) => [
          `e${i}.ics`,
          { etag: `"v${i}"`, ical: ics(`e${i}`, `Event ${i}`) },
        ]),
      ),
    });
    expect(await sync.syncAccount('acc1')).toEqual({ ok: true });
    expect(mem.events.size).toBe(450);
    expect(mem.statements()).toBe(3);
    // Nothing changed: nothing written.
    expect(await sync.syncAccount('acc1')).toEqual({ ok: true });
    expect(mem.statements()).toBe(3);
  });

  it('fetches only changed events, drops deleted ones, and never resurrects one the user removed', async () => {
    const { remote, seen, mem, sync } = setup();
    const work = {
      name: 'Work',
      ctag: 'c1',
      events: new Map([
        ['a.ics', { etag: '"a1"', ical: ics('a', 'Alpha') }],
        ['b.ics', { etag: '"b1"', ical: ics('b', 'Beta') }],
        ['c.ics', { etag: '"c1"', ical: ics('c', 'Gamma') }],
      ]),
    };
    remote.calendars.set('/cal/ann/work/', work);
    await sync.syncAccount('acc1');
    mem.touch();

    work.ctag = 'c2';
    work.events.set('a.ics', { etag: '"a2"', ical: ics('a', 'Alpha v2') });
    work.events.delete('b.ics');
    work.events.set('d.ics', { etag: '"d1"', ical: ics('d', 'Delta') });
    // The user deleted d.ics through Plimail while the server still lists it.
    sync.noteRemoved('cal1', `${ORIGIN}/cal/ann/work/d.ics`);
    const before = seen.length;
    expect(await sync.syncAccount('acc1')).toEqual({ ok: true });
    const multiget = seen.slice(before).find((r) => r.body.includes('calendar-multiget'));
    expect([...(multiget?.body.matchAll(/<href>([^<]+)<\/href>/g) ?? [])].map((m) => m[1])).toEqual([
      '/cal/ann/work/a.ics',
      '/cal/ann/work/d.ics',
    ]);
    expect([...mem.events.values()].map((e) => [e.uid, e.etag]).sort()).toEqual([
      ['a', '"a2"'],
      ['c', '"c1"'],
    ]);
    expect(mem.calendars[0]?.ctag).toBe('c2');
  });

  it('reports an unreadable event and does not record the ctag, so the next sync retries', async () => {
    const { remote, mem, sync } = setup();
    remote.calendars.set('/cal/ann/work/', {
      name: 'Work',
      ctag: 'c1',
      events: new Map([
        ['ok.ics', { etag: '"1"', ical: ics('ok', 'Fine') }],
        [
          'bad.ics',
          { etag: '"2"', ical: 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:garbage\r\nEND:VCALENDAR' },
        ],
      ]),
    });
    const result = await sync.syncAccount('acc1');
    expect(result).toEqual({ ok: false, error: 'Work: 1 event(s) in "Work" could not be read', unread: [] });
    expect(mem.account.last_error).toBe('Work: 1 event(s) in "Work" could not be read');
    expect(mem.calendars[0]?.ctag).toBeNull();
    expect([...mem.events.values()].map((e) => e.uid)).toEqual(['ok']);
  });

  it('logs no address or calendar path: host and a hash of the href only', async () => {
    const { remote, mem, sync, logged } = setup();
    remote.calendars.set('/cal/ann@example.org/work/', {
      name: 'Work',
      ctag: 'c1',
      events: new Map([
        [
          'bad.ics',
          { etag: '"2"', ical: 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:garbage\r\nEND:VCALENDAR' },
        ],
      ]),
    });
    expect((await sync.syncAccount('acc1')).ok).toBe(false);
    expect(logged.length).toBeGreaterThan(0);
    const text = logged.join('\n');
    expect(text).not.toContain('ann@example.org');
    expect(text).not.toContain('/cal/ann');
    expect(text).toMatch(/skipped an unreadable event at https?:\/\/[^/\s]+\/~[0-9a-f]{12}/);
    // The stored error, shown to the user, is not touched.
    expect(mem.account.last_error).toBe('Work: 1 event(s) in "Work" could not be read');
  });

  it('deletes a calendar the server stopped listing only when its URL answers that it is gone', async () => {
    const { remote, mem, sync } = setup();
    const empty = () => ({ name: '', ctag: 'x', events: new Map<string, RemoteEvent>() });
    remote.calendars.set('/cal/ann/work/', { ...empty(), name: 'Work' });
    remote.calendars.set('/cal/ann/old/', { ...empty(), name: 'Old' });
    remote.calendars.set('/cal/ann/flaky/', { ...empty(), name: 'Flaky' });
    await sync.syncAccount('acc1');
    expect(mem.calendars).toHaveLength(3);

    remote.calendars.delete('/cal/ann/old/');
    remote.calendars.delete('/cal/ann/flaky/');
    remote.gone.add('/cal/ann/old/');
    const result = await sync.syncAccount('acc1');
    expect(mem.calendars.map((c) => c.name)).toEqual(['Work', 'Flaky']);
    expect(result.ok).toBe(false);
    expect(mem.account.last_error).toContain('Flaky: no longer listed by the server');
  });

  it('never reads an empty listing as "every calendar was deleted"', async () => {
    const { mem, sync } = setup();
    mem.calendars.push({
      id: 'cal1',
      user_id: 'user1',
      url: `${ORIGIN}/cal/ann/work/`,
      name: 'Work',
      display_name: null,
      ctag: null,
      ignored: false,
    });
    expect(await sync.syncAccount('acc1')).toEqual({
      ok: false,
      error: 'No calendars found for this account',
      unread: 'all',
    });
    expect(mem.calendars).toHaveLength(1);
  });

  it('runs one sync per account at a time', async () => {
    const { remote, sync } = setup();
    remote.calendars.set('/cal/ann/work/', { name: 'Work', ctag: 'c', events: new Map() });
    const [a, b] = await Promise.all([sync.syncAccount('acc1'), sync.syncAccount('acc1')]);
    expect(a).toEqual({ ok: true });
    expect(b).toEqual({ ok: false, error: 'A sync is already in progress', busy: true, unread: 'all' });
    expect(sync.isSyncing('acc1')).toBe(false);
    expect(await sync.syncAccount('nope')).toEqual({ ok: false, error: 'Account not found', unread: 'all' });
  });

  it('syncs due accounts a few at a time', async () => {
    let running = 0;
    let peak = 0;
    const ids = Array.from({ length: 8 }, (_, i) => `a${i}`);
    const store = {
      dueAccounts: async () => [...ids],
      account: async () => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 5));
        running--;
        return null;
      },
    } as unknown as CalendarSyncStore;
    const sync = new CaldavSync({
      store,
      client: new CaldavClient(fakeTransport(() => new Response('')).transport),
      decrypt: (s) => s,
      allowPrivateHosts: () => false,
    });
    await sync.syncDueAccounts();
    expect(peak).toBe(SYNC_CONCURRENCY);
  });
});
