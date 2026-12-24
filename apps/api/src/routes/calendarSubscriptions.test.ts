// calendar.subscribeIcs and the subscribed calendars (specs/api/calendar.md#calendarsubscribeics): the
// outbound guard on every hop, the caps, the refresh with its validators and backoff, read-only, and
// ownership. DNS and the transport are doubles: no test reaches the network.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_FEED_BYTES,
  MAX_FEED_EVENTS,
  REFRESH_MS,
  SubscriptionRefresher,
  subscriptionDeps,
} from '../calendar/subscriptions.ts';
import { addUser } from '../calendar/testDb.ts';
import { createKit, ics, type Kit, XRW } from '../calendar/testKit.ts';
import type { Outbound, ResolvedAddress, TransportRequest } from '../mail/outbound.ts';
import { loginCookie } from '../testing.ts';

let kit: Kit;
afterEach(async () => {
  vi.unstubAllEnvs();
  await kit?.runtime().idle();
  await kit?.close();
});

// biome-ignore lint/suspicious/noExplicitAny: test helper reading loosely
const json = (res: Response): Promise<any> => res.json();

type Reply = { status: number; headers?: Record<string, string>; body?: string | Uint8Array[] };

/** DNS from a table, answers by URL (or one function for all). Records every connection. */
function fakeNet(
  dns: Record<string, string[]>,
  replies: Record<string, Reply | ((r: TransportRequest) => Reply)> | ((r: TransportRequest) => Reply),
) {
  const seen: TransportRequest[] = [];
  const outbound: Outbound = {
    resolve: async (host) => {
      const found = dns[host];
      if (!found) throw new Error('ENOTFOUND');
      return found.map((address): ResolvedAddress => ({ address, family: address.includes(':') ? 6 : 4 }));
    },
    transport: async (req) => {
      seen.push(req);
      const r = typeof replies === 'function' ? replies : replies[req.url.toString()];
      if (!r) throw new Error('ECONNREFUSED');
      const reply = typeof r === 'function' ? r(req) : r;
      const chunks =
        typeof reply.body === 'string' ? [new TextEncoder().encode(reply.body)] : (reply.body ?? []);
      return {
        status: reply.status,
        headers: new Headers(reply.headers ?? {}),
        body: (async function* () {
          yield* chunks;
        })(),
        cancel: () => {},
      };
    },
  };
  return { outbound, seen };
}

const PUBLIC = { 'feeds.example.org': ['93.184.216.34'] };
const FEED_URL = 'https://feeds.example.org/cal/secret-token-123.ics';

/** A feed of one-event resources, UTC times. */
function feed(events: { uid: string; summary: string; start?: string }[], name = 'Holidays'): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//feed//EN',
    `X-WR-CALNAME:${name}`,
    ...events.flatMap((e) => [
      'BEGIN:VEVENT',
      `UID:${e.uid}`,
      'DTSTAMP:20990101T000000Z',
      `SUMMARY:${e.summary}`,
      `DTSTART:${e.start ?? '20990301T090000Z'}`,
      `DTEND:${(e.start ?? '20990301T090000Z').replace('T09', 'T10')}`,
      'END:VEVENT',
    ]),
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

const RANGE = '?from=2099-02-01T00:00:00Z&to=2099-04-01T00:00:00Z';

async function setUp(replies: Parameters<typeof fakeNet>[1], dns: Record<string, string[]> = PUBLIC) {
  kit = await createKit();
  const net = fakeNet(dns, replies);
  kit.deps.calendarFeeds = net.outbound;
  return net;
}

const subscribe = (body: Record<string, unknown>) => kit.call('POST', '/api/calendar/subscriptions', body);

async function subscribed(body: Record<string, unknown> = { url: FEED_URL }) {
  const res = await subscribe(body);
  expect(res.status).toBe(200);
  return json(res);
}

async function storedEvents() {
  const { rows } = await kit.pg.pool.query(
    'SELECT id, uid, ical FROM calendar_subscription_events ORDER BY uid',
  );
  return rows as { id: string; uid: string; ical: string }[];
}

/** Makes every subscription due now and runs one refresh sweep. */
async function refreshNow() {
  await kit.pg.pool.query("UPDATE calendar_subscriptions SET next_refresh_at = now() - interval '1 second'");
  return new SubscriptionRefresher(subscriptionDeps(kit.deps)).tick();
}

async function subscriptionRow() {
  const { rows } = await kit.pg.pool.query(
    `SELECT etag, last_error, failures, last_refresh_at,
       extract(epoch FROM next_refresh_at - now())::float8 AS wait_s FROM calendar_subscriptions`,
  );
  return rows[0] as {
    etag: string | null;
    last_error: string | null;
    failures: number;
    last_refresh_at: Date | null;
    wait_s: number;
  };
}

describe('calendar.subscribeIcs', () => {
  it('subscribes over https (webcal read as https), lists a read-only calendar and its events', async () => {
    const net = await setUp({
      [FEED_URL]: {
        status: 200,
        headers: { 'content-type': 'text/calendar; charset=utf-8', etag: '"v1"' },
        body: feed([{ uid: 'a@x', summary: 'Spring holiday' }]),
      },
    });
    const cal = await subscribed({ url: FEED_URL.replace('https:', 'webcal:'), color: '#2FD17C' });
    expect(cal).toMatchObject({
      accountId: cal.id,
      accountName: 'feeds.example.org',
      name: 'Holidays',
      serverName: 'Holidays',
      displayName: null,
      color: '#2fd17c',
      readOnly: true,
      ignored: false,
      visible: true,
      subscription: { host: 'feeds.example.org', lastError: null },
    });
    expect(cal.subscription.lastRefreshAt).toEqual(expect.any(String));
    expect(net.seen).toHaveLength(1);
    const req = net.seen[0] as TransportRequest;
    expect(req.url.toString()).toBe(FEED_URL);
    expect(req.address.address).toBe('93.184.216.34');
    expect(Object.keys(req.headers).map((h) => h.toLowerCase())).not.toContain('cookie');
    expect(Object.keys(req.headers).map((h) => h.toLowerCase())).not.toContain('authorization');

    const list = await json(await kit.call('GET', '/api/calendar/calendars'));
    expect(list.map((c: { id: string }) => c.id)).toContain(cal.id);
    const { events } = await json(await kit.call('GET', `/api/calendar/events${RANGE}`));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ calendarId: cal.id, summary: 'Spring holiday', readOnly: true });

    // The URL is stored encrypted only.
    const { rows } = await kit.pg.pool.query('SELECT url_enc FROM calendar_subscriptions');
    expect(rows[0].url_enc).not.toContain('secret-token-123');
  });

  it('keeps a given name as the display name, and answers the same calendar for the same address', async () => {
    const net = await setUp({ [FEED_URL]: { status: 200, body: feed([{ uid: 'a@x', summary: 'A' }]) } });
    const first = await subscribed({ url: FEED_URL, name: '  Team\r\nmatches ' });
    expect(first).toMatchObject({
      name: 'Team matches',
      displayName: 'Team matches',
      serverName: 'Holidays',
    });
    const again = await subscribed({ url: `${FEED_URL}#fragment` });
    expect(again.id).toBe(first.id);
    expect(net.seen).toHaveLength(1);
  });

  it('refuses addresses it must not fetch, before any connection', async () => {
    const net = await setUp({}, { ...PUBLIC, 'intranet.example.org': ['10.0.0.7'] });
    const cases: [string, number, string][] = [
      ['http://feeds.example.org/a.ics', 400, 'https_only'],
      ['ftp://feeds.example.org/a.ics', 400, 'https_only'],
      ['https://ann:pw@feeds.example.org/a.ics', 400, 'credentials'],
      ['not a url', 400, 'invalid_url'],
      ['https://127.0.0.1/a.ics', 400, 'blocked'],
      ['https://169.254.169.254/latest', 400, 'blocked'],
      ['https://[::1]/a.ics', 400, 'blocked'],
      ['https://intranet.example.org/a.ics', 400, 'blocked'],
    ];
    for (const [url, status, code] of cases) {
      const res = await subscribe({ url });
      expect([url, res.status]).toEqual([url, status]);
      expect([url, (await json(res)).code]).toEqual([url, code]);
    }
    expect(net.seen).toHaveLength(0);
    expect((await kit.pg.pool.query('SELECT 1 FROM calendar_subscriptions')).rows).toHaveLength(0);
  });

  it('refuses a redirect to a private address, and stores nothing', async () => {
    const net = await setUp(
      {
        [FEED_URL]: { status: 302, headers: { location: 'https://intranet.example.org/admin.ics' } },
        'https://intranet.example.org/admin.ics': { status: 200, body: feed([{ uid: 'x', summary: 'x' }]) },
      },
      { ...PUBLIC, 'intranet.example.org': ['192.168.1.10'] },
    );
    const res = await subscribe({ url: FEED_URL });
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('blocked');
    expect(net.seen.map((r) => r.url.toString())).toEqual([FEED_URL]);
    expect((await kit.pg.pool.query('SELECT 1 FROM calendar_subscriptions')).rows).toHaveLength(0);
  });

  it('refuses a feed over the size cap, announced or streamed', async () => {
    const big = new Uint8Array(MAX_FEED_BYTES + 1).fill(65);
    await setUp({
      [FEED_URL]: {
        status: 200,
        headers: { 'content-length': String(MAX_FEED_BYTES + 1) },
        body: 'BEGIN:VCALENDAR',
      },
      'https://feeds.example.org/streamed.ics': { status: 200, body: [big] },
    });
    for (const url of [FEED_URL, 'https://feeds.example.org/streamed.ics']) {
      const res = await subscribe({ url });
      expect(res.status).toBe(400);
      expect((await json(res)).code).toBe('too_large');
    }
    expect((await kit.pg.pool.query('SELECT 1 FROM calendar_subscriptions')).rows).toHaveLength(0);
  });

  it('refuses a feed with too many events, one that is not iCalendar, and says when the server fails', async () => {
    const many = feed(
      Array.from({ length: MAX_FEED_EVENTS + 1 }, (_, i) => ({ uid: `e${i}`, summary: 'x' })),
    );
    await setUp({
      'https://feeds.example.org/many.ics': { status: 200, body: many },
      'https://feeds.example.org/page.html': { status: 200, body: '<html>hello</html>' },
      'https://feeds.example.org/gone.ics': { status: 404, body: 'no' },
    });
    const tooMany = await subscribe({ url: 'https://feeds.example.org/many.ics' });
    expect(tooMany.status).toBe(400);
    expect((await json(tooMany)).code).toBe('too_many_events');
    const html = await subscribe({ url: 'https://feeds.example.org/page.html' });
    expect(html.status).toBe(400);
    expect((await json(html)).code).toBe('not_vcalendar');
    const gone = await subscribe({ url: 'https://feeds.example.org/gone.ics' });
    expect(gone.status).toBe(502);
    expect((await json(gone)).error).toBe('The server answered HTTP 404');
    const unreachable = await subscribe({ url: 'https://nowhere.example.org/a.ics' });
    expect(unreachable.status).toBe(502);
    expect((await kit.pg.pool.query('SELECT 1 FROM calendar_subscriptions')).rows).toHaveLength(0);
  }, 30_000);

  it('checks the color', async () => {
    await setUp({});
    const res = await subscribe({ url: FEED_URL, color: 'red' });
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe('Invalid color');
  });
});

describe('refresh', () => {
  it('sends the validators, keeps a 304, applies changes in place, and backs off on failures', async () => {
    let answer: Reply = {
      status: 200,
      headers: { etag: '"v1"', 'last-modified': 'Tue, 01 Dec 2099 10:00:00 GMT' },
      body: feed([
        { uid: 'keep', summary: 'Keep' },
        { uid: 'change', summary: 'Before' },
        { uid: 'drop', summary: 'Drop' },
      ]),
    };
    const net = await setUp(() => answer);
    const cal = await subscribed();
    const before = await storedEvents();
    expect(before.map((e) => e.uid)).toEqual(['change', 'drop', 'keep']);

    // Not modified: nothing changes, it counts as a success.
    answer = { status: 304 };
    expect(await refreshNow()).toEqual({ refreshed: 1, failed: 0 });
    const conditional = net.seen.at(-1) as TransportRequest;
    expect(conditional.headers['If-None-Match']).toBe('"v1"');
    expect(conditional.headers['If-Modified-Since']).toBe('Tue, 01 Dec 2099 10:00:00 GMT');
    expect(await storedEvents()).toEqual(before);
    expect((await subscriptionRow()).wait_s).toBeGreaterThan(REFRESH_MS / 1000 - 60);

    // Changed: one rewritten, one gone, one new; the untouched one keeps its row.
    answer = {
      status: 200,
      headers: { etag: '"v2"' },
      body: feed(
        [
          { uid: 'keep', summary: 'Keep' },
          { uid: 'change', summary: 'After' },
          { uid: 'new', summary: 'New' },
        ],
        'Renamed feed',
      ),
    };
    expect(await refreshNow()).toEqual({ refreshed: 1, failed: 0 });
    const after = await storedEvents();
    expect(after.map((e) => e.uid)).toEqual(['change', 'keep', 'new']);
    expect(after.find((e) => e.uid === 'keep')?.id).toBe(before.find((e) => e.uid === 'keep')?.id);
    expect(after.find((e) => e.uid === 'change')?.ical).toContain('SUMMARY:After');
    expect((await subscriptionRow()).etag).toBe('"v2"');
    const listed = await json(await kit.call('GET', '/api/calendar/calendars'));
    expect(listed.find((c: { id: string }) => c.id === cal.id).serverName).toBe('Renamed feed');

    // Failing: the events stay, the error shows, the wait doubles.
    answer = { status: 500 };
    expect(await refreshNow()).toEqual({ refreshed: 0, failed: 1 });
    let row = await subscriptionRow();
    expect(row).toMatchObject({ last_error: 'The server answered HTTP 500', failures: 1 });
    expect(row.wait_s).toBeGreaterThan(REFRESH_MS / 1000 - 60);
    expect(row.wait_s).toBeLessThan(REFRESH_MS / 1000 + 60);
    expect(await storedEvents()).toEqual(after);
    const shown = (await json(await kit.call('GET', '/api/calendar/calendars'))).find(
      (c: { id: string }) => c.id === cal.id,
    );
    expect(shown.subscription.lastError).toBe('The server answered HTTP 500');

    answer = { status: 200, body: '<html>maintenance</html>' };
    await refreshNow();
    row = await subscriptionRow();
    expect(row.failures).toBe(2);
    expect(row.wait_s).toBeGreaterThan((2 * REFRESH_MS) / 1000 - 60);
    expect(await storedEvents()).toEqual(after);

    // Back: the error clears.
    answer = { status: 304 };
    await refreshNow();
    expect(await subscriptionRow()).toMatchObject({ last_error: null, failures: 0 });
  });

  it('never logs the address, nor shows it in the error', async () => {
    let answer: Reply = { status: 200, body: feed([{ uid: 'a', summary: 'A' }]) };
    await setUp(() => answer);
    const warn = vi.spyOn(kit.deps.log, 'warn');
    const info = vi.spyOn(kit.deps.log, 'info');
    await subscribed();
    answer = { status: 503 };
    await refreshNow();
    const logged = JSON.stringify([...warn.mock.calls, ...info.mock.calls]);
    expect(warn).toHaveBeenCalled();
    expect(logged).toContain('feeds.example.org');
    expect(logged).not.toContain('secret-token-123');
    expect((await subscriptionRow()).last_error).not.toContain('secret-token-123');
  });

  it('refreshes one feed at a time for a user, and the feeds of the others meanwhile', async () => {
    await setUp({ [FEED_URL]: { status: 200, body: feed([{ uid: 'a', summary: 'A' }]) } });
    await subscribed();
    const add = async (user: string, n: number) => {
      const id = await addUser(kit.pg.db, user);
      await kit.pg.pool.query(
        `INSERT INTO calendar_subscriptions (user_id, url_enc, url_hash, host, name, color, next_refresh_at)
         SELECT $1, s.url_enc, $2 || n, $2, $2, '#000000', now() - interval '1 day'
         FROM calendar_subscriptions s, generate_series(1, $3) n LIMIT $3`,
        [id, user, n],
      );
    };
    await add('greedy', 12);
    const slow: Array<() => void> = [];
    const deps = subscriptionDeps(kit.deps);
    // every feed waits: the first is of the user with many, whose feeds are due for longest
    const outbound = {
      ...deps.outbound,
      transport: async (...args: Parameters<typeof deps.outbound.transport>) => {
        await new Promise<void>((go) => slow.push(go));
        return deps.outbound.transport(...args);
      },
    };
    await kit.pg.pool.query(
      `UPDATE calendar_subscriptions SET next_refresh_at = now() - interval '1 minute' WHERE host = 'feeds.example.org'`,
    );
    const sweep = new SubscriptionRefresher({ ...deps, outbound }).tick();
    await expect.poll(() => slow.length).toBe(2);
    let ended = false;
    const done = sweep.finally(() => {
      ended = true;
    });
    while (!ended) {
      expect(slow.length).toBeLessThanOrEqual(2);
      for (const go of slow.splice(0)) go();
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(await done).toEqual({ refreshed: 13, failed: 0 });
  });

  it('does not refresh a subscription before it is due', async () => {
    const net = await setUp({ [FEED_URL]: { status: 200, body: feed([{ uid: 'a', summary: 'A' }]) } });
    await subscribed();
    expect(await new SubscriptionRefresher(subscriptionDeps(kit.deps)).tick()).toEqual({
      refreshed: 0,
      failed: 0,
    });
    expect(net.seen).toHaveLength(1);
  });
});

describe('a subscribed calendar', () => {
  async function withEvent() {
    await setUp({ [FEED_URL]: { status: 200, body: feed([{ uid: 'a@x', summary: 'Match' }]) } });
    const cal = await subscribed();
    const { events } = await json(await kit.call('GET', `/api/calendar/events${RANGE}`));
    return { cal, eventId: events[0].eventId as string };
  }

  it('refuses every write with read_only, and never reaches a calendar server', async () => {
    const { cal, eventId } = await withEvent();
    const own = await kit.seedCalendar();
    const ownEvent = await kit.seedEvent(own, 'own.ics', ics({ uid: 'own' }));
    const davBefore = kit.deps.calendar.seen.length;
    const attempts: [string, string, unknown][] = [
      [
        'POST',
        '/api/calendar/events',
        { calendarId: cal.id, summary: 'x', start: '2099-03-02T09:00:00Z', end: '2099-03-02T10:00:00Z' },
      ],
      ['PATCH', `/api/calendar/events/${eventId}`, { summary: 'x' }],
      ['DELETE', `/api/calendar/events/${eventId}`, undefined],
      ['PUT', `/api/calendar/events/${eventId}/reminders`, { reminders: [] }],
      ['PUT', `/api/calendar/events/${eventId}/recurrence`, { rule: null }],
      ['POST', `/api/calendar/events/${eventId}/reply`, { status: 'ACCEPTED' }],
      [
        'POST',
        `/api/calendar/calendars/${cal.id}/import`,
        { ics: feed([{ uid: 'b', summary: 'b' }]), dryRun: false },
      ],
      // Moving one of the user's own events into it.
      ['PATCH', `/api/calendar/events/${ownEvent.eventId}`, { calendarId: cal.id }],
    ];
    for (const [method, path, body] of attempts) {
      const res = await kit.call(method, path, body);
      expect([method, path, res.status]).toEqual([method, path, 403]);
      expect((await json(res)).code).toBe('read_only');
    }
    expect(kit.deps.calendar.seen.length).toBe(davBefore);
    expect(await storedEvents()).toHaveLength(1);
  });

  it('reads like the others: reminders, recurrence and the export', async () => {
    const { cal, eventId } = await withEvent();
    expect((await kit.call('GET', `/api/calendar/events/${eventId}/reminders`)).status).toBe(200);
    expect((await kit.call('GET', `/api/calendar/events/${eventId}/recurrence`)).status).toBe(200);
    const exported = await kit.call('GET', `/api/calendar/calendars/${cal.id}/export`);
    expect(exported.status).toBe(200);
    expect(await exported.text()).toContain('SUMMARY:Match');
  });

  it('is renamed, recoloured, hidden and taken back like the others', async () => {
    const { cal } = await withEvent();
    const patch = (body: unknown) => kit.call('PATCH', `/api/calendar/calendars/${cal.id}`, body);
    const renamed = await json(await patch({ displayName: 'Football', color: '#ef5b5b', visible: false }));
    expect(renamed).toMatchObject({ name: 'Football', color: '#ef5b5b', visible: false, readOnly: true });
    expect((await json(await kit.call('GET', `/api/calendar/events${RANGE}`))).events).toHaveLength(0);
    expect((await patch({ color: 'blue' })).status).toBe(400);

    const hidden = await json(await patch({ ignored: true, visible: true }));
    expect(hidden.ignored).toBe(true);
    expect(hidden.subscription.nextRefreshAt).toBeNull();
    expect(await storedEvents()).toHaveLength(0);
    const listed = await json(await kit.call('GET', '/api/calendar/calendars'));
    expect(listed.map((c: { id: string }) => c.id)).not.toContain(cal.id);
    const all = await json(await kit.call('GET', '/api/calendar/calendars?all=1'));
    expect(all.map((c: { id: string }) => c.id)).toContain(cal.id);
    // Hidden, it is refreshed by no one.
    expect(await refreshNow()).toEqual({ refreshed: 0, failed: 0 });

    await patch({ ignored: false });
    await kit.runtime().idle();
    expect(await storedEvents()).toHaveLength(1);
  });

  it('is unsubscribed by deleting it, with no request anywhere, CALDAV_READ_ONLY or not', async () => {
    const { cal } = await withEvent();
    vi.stubEnv('CALDAV_READ_ONLY', '1');
    const davBefore = kit.deps.calendar.seen.length;
    const res = await kit.call('DELETE', `/api/calendar/calendars/${cal.id}`);
    expect(res.status).toBe(200);
    expect(kit.deps.calendar.seen.length).toBe(davBefore);
    expect((await kit.pg.pool.query('SELECT 1 FROM calendar_subscriptions')).rows).toHaveLength(0);
    expect(await storedEvents()).toHaveLength(0);
    expect((await kit.call('DELETE', `/api/calendar/calendars/${cal.id}`)).status).toBe(503);
  });

  it('belongs to its user only', async () => {
    const { cal, eventId } = await withEvent();
    const bob = await addUser(kit.pg.db, 'bob');
    kit.deps.users.add(bob);
    const cookie = await loginCookie(kit.deps, { userId: bob });
    const asBob = (method: string, path: string, body?: unknown) =>
      kit.app.request(path, {
        method,
        headers: {
          cookie,
          ...(method === 'GET' ? {} : XRW),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    expect(await json(await asBob('GET', '/api/calendar/calendars?all=1'))).toEqual([]);
    expect((await json(await asBob('GET', `/api/calendar/events${RANGE}`))).events).toEqual([]);
    expect((await asBob('PATCH', `/api/calendar/calendars/${cal.id}`, { displayName: 'Mine' })).status).toBe(
      404,
    );
    expect((await asBob('DELETE', `/api/calendar/calendars/${cal.id}`)).status).toBe(404);
    expect((await asBob('PATCH', `/api/calendar/events/${eventId}`, { summary: 'x' })).status).toBe(404);
    expect((await asBob('GET', `/api/calendar/calendars/${cal.id}/export`)).status).toBe(404);
    expect((await asBob('GET', `/api/calendar/events/${eventId}/reminders`)).status).toBe(404);
    // Bob subscribing to the same address gets a calendar of his own.
    const his = await json(await asBob('POST', '/api/calendar/subscriptions', { url: FEED_URL }));
    expect(his.id).not.toBe(cal.id);
    const ann = await json(await kit.call('GET', '/api/calendar/calendars'));
    expect(ann.find((c: { id: string }) => c.id === cal.id).displayName).toBeNull();
    expect(ann.map((c: { id: string }) => c.id)).not.toContain(his.id);
  });
});
