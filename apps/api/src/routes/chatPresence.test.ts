// chat.presence* (specs/api/chat-presence.md): the effective status (sockets, chosen status, calendar), the
// `presence` events, and that a user of another organisation, or of none, sees and hears nothing.
import type { WsServerEvent } from '@plimail/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { presenceTracker } from '../chat/presence.ts';
import { createChatPusher } from '../chat/push.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';

type Row = Record<string, unknown>;
let t: TestDb;
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows as Row[];

async function user(name = 'u'): Promise<string> {
  const [r] = await q("INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id", [
    `${name}${++n}`,
  ]);
  return r?.id as string;
}

const HOUR = 3_600_000;
const stamp = (ms: number) =>
  new Date(ms)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10).replace(/-/g, '');

function vevent(lines: string[]): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//t//t//EN',
    'BEGIN:VEVENT',
    ...lines,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

async function world() {
  const deps: TestDeps = createTestDeps();
  deps.db = t.db;
  const { app } = createTestApp(deps);
  const sent: Array<[string, WsServerEvent]> = [];
  deps.hub.send = (userId: string, event: WsServerEvent) => {
    sent.push([userId, event]);
  };
  // Sockets stand in as a set: `connect` and `disconnect` tell the tracker as the hub would.
  const sockets = new Set<string>();
  deps.hub.isOnline = (id: string) => sockets.has(id);
  deps.hub.onlineUsers = () => [...sockets];
  const hub = deps.hub as unknown as { presenceChanged(userId: string, online: boolean): void };
  const tracker = presenceTracker({ db: () => deps.db, hub: deps.hub, log: deps.log });
  const settle = async () => {
    // the hub's listener runs the tracker's work without waiting: a tick waits for the reads it queued
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
  };
  const connect = async (id: string) => {
    sockets.add(id);
    hub.presenceChanged(id, true);
    await settle();
  };
  const disconnect = async (id: string) => {
    sockets.delete(id);
    hub.presenceChanged(id, false);
    await settle();
  };
  const root = await user('root');
  deps.users.add(root, true);
  const cookies = new Map<string, string>();
  const call = async (who: string, method: string, path: string, body?: unknown) => {
    let cookie = cookies.get(who);
    if (!cookie) {
      deps.users.add(who, who === root);
      cookie = await loginCookie(deps, { userId: who });
      cookies.set(who, cookie);
    }
    return app.request(path, {
      method,
      headers: {
        cookie,
        'X-Requested-With': 'Plimail',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  };
  const ok = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await call(who, method, path, body);
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return jsonOf(res);
  };
  const org = async (name: string, people: number) => {
    const { org: o } = await ok(root, 'POST', '/api/admin/chat/orgs', { name });
    const ids: string[] = [];
    for (let i = 0; i < people; i++) {
      const id = await user(`${name}-m`);
      await ok(root, 'PUT', `/api/admin/chat/orgs/${o.id}/members/${id}`, { role: 'member' });
      ids.push(id);
    }
    return ids;
  };
  /** A calendar of the user and a way to add events to it. */
  const calendarOf = async (id: string) => {
    const [acc] = await q(
      "INSERT INTO caldav_accounts (user_id, name, server_url, username, password) VALUES ($1, 'a', 'https://d.example/', 'u', 'p') RETURNING id",
      [id],
    );
    const [cal] = await q(
      "INSERT INTO calendars (account_id, user_id, url, name) VALUES ($1, $2, $3, 'c') RETURNING id",
      [acc?.id, id, `https://d.example/${id}/`],
    );
    return async (ical: string, from: number, to: number | null) =>
      (
        await q(
          'INSERT INTO calendar_events (calendar_id, user_id, href, ical, range_start, range_end) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
          [cal?.id, id, `e${++n}.ics`, ical, new Date(from), to === null ? null : new Date(to)],
        )
      )[0]?.id as string;
  };
  const presenceEvents = () =>
    sent.filter(([, e]) => e.type === 'chat' && e.kind === 'presence') as Array<
      [string, Extract<WsServerEvent, { type: 'chat' }>]
    >;
  return { deps, call, ok, org, sent, connect, disconnect, tracker, calendarOf, presenceEvents, settle };
}

describe('chat presence: visibility', () => {
  it('a user in no organisation gets 404 on every route and is told nothing', async () => {
    const w = await world();
    const lone = await user('lone');
    for (const [method, path, body] of [
      ['GET', '/api/chat/presence'],
      ['GET', '/api/chat/presence/settings'],
      ['PATCH', '/api/chat/presence/settings', { status: 'away' }],
    ] as const) {
      const res = await w.call(lone, method, path, body);
      expect(res.status, path).toBe(404);
      expect(await jsonOf(res)).toEqual({ error: 'Not found', code: 'chat_not_found' });
    }
    await w.connect(lone);
    await w.tracker.tick();
    expect(w.presenceEvents()).toEqual([]);
    expect((await q('SELECT count(*)::int AS n FROM chat_presence_settings'))[0]?.n).toBe(0);
  });

  it('members see the presence of their organisation only, and only they are told of a change', async () => {
    const w = await world();
    const [a1, a2] = (await w.org('PresA', 2)) as [string, string];
    const [b1] = (await w.org('PresB', 1)) as [string];
    await w.connect(b1);
    w.sent.length = 0;
    await w.connect(a1);
    const { presence } = await w.ok(a2, 'GET', '/api/chat/presence');
    expect(presence).toEqual(
      expect.arrayContaining([
        { userId: a1, status: 'online', source: 'auto' },
        { userId: a2, status: 'offline', source: 'auto' },
      ]),
    );
    expect(presence).toHaveLength(2);
    expect(presence.map((p: Row) => p.userId)).not.toContain(b1);
    // a1 coming online is told to a1 and a2, never to b1
    expect(
      w
        .presenceEvents()
        .map(([to]) => to)
        .sort(),
    ).toEqual([a1, a2].sort());
    expect(w.presenceEvents()[0]?.[1].presence).toEqual({ userId: a1, status: 'online', source: 'auto' });
    w.sent.length = 0;
    await w.ok(a1, 'PATCH', '/api/chat/presence/settings', { status: 'away' });
    expect(w.presenceEvents().map(([to]) => to)).not.toContain(b1);
    expect((await w.ok(b1, 'GET', '/api/chat/presence')).presence).toEqual([
      { userId: b1, status: 'online', source: 'auto' },
    ]);
  });
});

describe('chat presence: chosen status and sockets', () => {
  it('works the status out from the sockets and the choice, and tells each change once', async () => {
    const w = await world();
    const [me, peer] = (await w.org('PresC', 2)) as [string, string];
    expect(await w.ok(me, 'GET', '/api/chat/presence/settings')).toEqual({
      status: null,
      calendarDnd: true,
      effective: { userId: me, status: 'offline', source: 'auto' },
    });
    await w.connect(me);
    expect((await w.ok(me, 'GET', '/api/chat/presence/settings')).effective).toEqual({
      userId: me,
      status: 'online',
      source: 'auto',
    });
    w.sent.length = 0;
    const away = await w.ok(me, 'PATCH', '/api/chat/presence/settings', { status: 'away' });
    expect(away).toEqual({
      status: 'away',
      calendarDnd: true,
      effective: { userId: me, status: 'away', source: 'manual' },
    });
    expect(w.presenceEvents()).toHaveLength(2);
    // The same choice again changes nothing: no event.
    w.sent.length = 0;
    await w.ok(me, 'PATCH', '/api/chat/presence/settings', { status: 'away' });
    expect(w.presenceEvents()).toEqual([]);
    // Changing only calendarDnd keeps the chosen status.
    expect((await w.ok(me, 'PATCH', '/api/chat/presence/settings', { calendarDnd: false })).status).toBe(
      'away',
    );
    // Appear offline: offline everywhere, ChatMember.online included.
    await w.ok(me, 'PATCH', '/api/chat/presence/settings', { status: 'offline' });
    const { presence } = await w.ok(peer, 'GET', '/api/chat/presence');
    expect(presence).toContainEqual({ userId: me, status: 'offline', source: 'auto' });
    const { members } = await w.ok(peer, 'GET', '/api/chat/members');
    expect(members.find((m: Row) => m.id === me)?.online).toBe(false);
    // Back to automatic.
    await w.ok(me, 'PATCH', '/api/chat/presence/settings', { status: null });
    expect((await w.ok(peer, 'GET', '/api/chat/members')).members.find((m: Row) => m.id === me)?.online).toBe(
      true,
    );
    // The last socket closes: offline, told once; a chosen status does not show without a socket.
    await w.ok(me, 'PATCH', '/api/chat/presence/settings', { status: 'dnd' });
    w.sent.length = 0;
    await w.disconnect(me);
    expect(w.presenceEvents().map(([to, e]) => [to, e.presence])).toEqual(
      expect.arrayContaining([
        [me, { userId: me, status: 'offline', source: 'auto' }],
        [peer, { userId: me, status: 'offline', source: 'auto' }],
      ]),
    );
    expect(w.presenceEvents()).toHaveLength(2);
    expect((await w.ok(peer, 'GET', '/api/chat/presence')).presence).toContainEqual({
      userId: me,
      status: 'offline',
      source: 'auto',
    });
    // The choice is kept for the next connection.
    await w.connect(me);
    expect((await w.ok(peer, 'GET', '/api/chat/presence')).presence).toContainEqual({
      userId: me,
      status: 'dnd',
      source: 'manual',
    });
  });

  it('says and sends nothing to the others when someone who appears offline comes or goes', async () => {
    const w = await world();
    const [me, peer] = (await w.org('PresHidden', 2)) as [string, string];
    await w.connect(me);
    await w.connect(peer);
    w.sent.length = 0;
    await w.ok(me, 'PATCH', '/api/chat/presence/settings', { status: 'offline' });
    // To the others it is what a closed app looks like; to the person, their own choice.
    expect(w.presenceEvents().map(([to, e]) => [to, e.presence?.source])).toEqual(
      expect.arrayContaining([
        [peer, 'auto'],
        [me, 'manual'],
      ]),
    );
    const seen = async () =>
      (await w.ok(peer, 'GET', '/api/chat/presence')).presence.find((p: Row) => p.userId === me);
    const connected = await seen();
    w.sent.length = 0;
    await w.disconnect(me);
    expect(await seen()).toEqual(connected);
    await w.connect(me);
    await w.tracker.tick();
    expect(await seen()).toEqual(connected);
    expect(w.presenceEvents()).toEqual([]);
    const own = { userId: me, status: 'offline', source: 'manual' };
    expect((await w.ok(me, 'GET', '/api/chat/presence/settings')).effective).toEqual(own);
    expect((await w.ok(me, 'GET', '/api/chat/presence')).presence).toContainEqual(own);
  });

  it('refuses an empty change or an unknown status', async () => {
    const w = await world();
    const [me] = (await w.org('PresD', 1)) as [string];
    for (const body of [{}, { status: 'busy' }, { calendarDnd: 'yes' }]) {
      const res = await w.call(me, 'PATCH', '/api/chat/presence/settings', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });
});

describe('chat presence: calendar do-not-disturb', () => {
  it('shows dnd while a timed event is in progress, on by default, and goes back when it ends', async () => {
    const w = await world();
    const [me, peer] = (await w.org('PresE', 2)) as [string, string];
    const add = await w.calendarOf(me);
    const now = Date.now();
    // Not counted: all-day, cancelled, over, not started yet.
    await add(
      vevent(['UID:allday', `DTSTART;VALUE=DATE:${day(now)}`, `DTEND;VALUE=DATE:${day(now + 24 * HOUR)}`]),
      now - 24 * HOUR,
      now + 48 * HOUR,
    );
    await add(
      vevent([
        'UID:cancelled',
        'STATUS:CANCELLED',
        `DTSTART:${stamp(now - HOUR)}`,
        `DTEND:${stamp(now + HOUR)}`,
      ]),
      now - HOUR,
      now + HOUR,
    );
    await add(
      vevent(['UID:over', `DTSTART:${stamp(now - 3 * HOUR)}`, `DTEND:${stamp(now - 2 * HOUR)}`]),
      now - 3 * HOUR,
      now - 2 * HOUR,
    );
    await add(
      vevent(['UID:later', `DTSTART:${stamp(now + HOUR)}`, `DTEND:${stamp(now + 2 * HOUR)}`]),
      now + HOUR,
      now + 2 * HOUR,
    );
    await w.connect(me);
    expect(w.tracker.effective(me)).toEqual({ userId: me, status: 'online', source: 'auto' });

    // A meeting starts (seen at the next look): dnd, from the calendar, told to the org.
    const meeting = await add(
      vevent([
        'UID:meeting',
        'SUMMARY:Secret plans',
        `DTSTART:${stamp(now - 60_000)}`,
        `DTEND:${stamp(now + HOUR)}`,
      ]),
      now - 60_000,
      now + HOUR,
    );
    w.sent.length = 0;
    await w.tracker.tick();
    const told = w.presenceEvents();
    expect(told.map(([to]) => to).sort()).toEqual([me, peer].sort());
    expect(told[0]?.[1]).toEqual({
      type: 'chat',
      kind: 'presence',
      presence: { userId: me, status: 'dnd', source: 'calendar' },
    });
    // Nothing of the event reaches the others.
    expect(JSON.stringify(await w.ok(peer, 'GET', '/api/chat/presence'))).not.toContain('Secret');
    // A chosen away gives way to the meeting; a chosen offline does not.
    await w.ok(me, 'PATCH', '/api/chat/presence/settings', { status: 'away' });
    expect(w.tracker.effective(me).source).toBe('calendar');
    await w.ok(me, 'PATCH', '/api/chat/presence/settings', { status: 'offline' });
    expect(w.tracker.effective(me)).toEqual({ userId: me, status: 'offline', source: 'manual' });
    await w.ok(me, 'PATCH', '/api/chat/presence/settings', { status: null });
    expect(w.tracker.effective(me).status).toBe('dnd');
    // Switched off: online again at once; on again: dnd at once.
    expect(
      (await w.ok(me, 'PATCH', '/api/chat/presence/settings', { calendarDnd: false })).effective,
    ).toEqual({
      userId: me,
      status: 'online',
      source: 'auto',
    });
    expect((await w.ok(me, 'PATCH', '/api/chat/presence/settings', { calendarDnd: true })).effective).toEqual(
      {
        userId: me,
        status: 'dnd',
        source: 'calendar',
      },
    );
    // The meeting ends: back to online at the next look, told once.
    await q('DELETE FROM calendar_events WHERE id = $1', [meeting]);
    w.sent.length = 0;
    await w.tracker.tick();
    expect(w.presenceEvents().map(([, e]) => e.presence)).toEqual([
      { userId: me, status: 'online', source: 'auto' },
      { userId: me, status: 'online', source: 'auto' },
    ]);
    w.sent.length = 0;
    await w.tracker.tick();
    expect(w.presenceEvents()).toEqual([]);
  });

  it('counts the occurrence of a recurring event in progress, and an event of a hidden calendar not', async () => {
    const w = await world();
    const [me] = (await w.org('PresF', 1)) as [string];
    const add = await w.calendarOf(me);
    const now = Date.now();
    const started = now - 2 * 24 * HOUR - 10 * 60_000;
    await add(
      vevent([
        'UID:daily',
        'RRULE:FREQ=DAILY',
        `DTSTART:${stamp(started)}`,
        `DTEND:${stamp(started + HOUR)}`,
      ]),
      started,
      null,
    );
    await w.connect(me);
    expect(w.tracker.effective(me)).toEqual({ userId: me, status: 'dnd', source: 'calendar' });
    await q('UPDATE calendars SET visible = false WHERE user_id = $1', [me]);
    await w.tracker.tick();
    expect(w.tracker.effective(me)).toEqual({ userId: me, status: 'online', source: 'auto' });
  });
});

describe('chat presence: do-not-disturb of chat pushes', () => {
  it('is on for a chosen dnd or a meeting in progress (calendarDnd on), even without a socket', async () => {
    const w = await world();
    const [me] = (await w.org('PresG', 1)) as [string];
    // Nothing chosen, no meeting.
    expect(await w.tracker.isDoNotDisturb(me)).toBe(false);
    await w.ok(me, 'PATCH', '/api/chat/presence/settings', { status: 'dnd' });
    expect(await w.tracker.isDoNotDisturb(me)).toBe(true);
    await w.ok(me, 'PATCH', '/api/chat/presence/settings', { status: 'away' });
    expect(await w.tracker.isDoNotDisturb(me)).toBe(false);
    const add = await w.calendarOf(me);
    const now = Date.now();
    await add(
      vevent(['UID:m', `DTSTART:${stamp(now - 60_000)}`, `DTEND:${stamp(now + HOUR)}`]),
      now - 60_000,
      now + HOUR,
    );
    expect(await w.tracker.isDoNotDisturb(me)).toBe(true);
    await w.ok(me, 'PATCH', '/api/chat/presence/settings', { calendarDnd: false });
    expect(await w.tracker.isDoNotDisturb(me)).toBe(false);
    // Appearing offline is not do-not-disturb.
    await w.ok(me, 'PATCH', '/api/chat/presence/settings', { status: 'offline', calendarDnd: true });
    expect(await w.tracker.isDoNotDisturb(me)).toBe(false);
    expect(await w.tracker.isDoNotDisturb('00000000-0000-4000-8000-000000000000')).toBe(false);
  });

  it('keeps the chat pusher silent for a member in dnd, and sends once they are not', async () => {
    const w = await world();
    const [me] = (await w.org('PresH', 1)) as [string];
    const sent: string[] = [];
    const log = { info: () => {}, warn: () => {}, error: () => {} };
    // Wired like main.ts: the tracker answers the pusher's do-not-disturb question.
    const pusher = createChatPusher({
      fanout: {
        devices: {
          any: async () => true,
          targets: async () => [
            {
              id: 'd1',
              platform: 'android',
              endpoint: 'https://relay.example/d1',
              p256dh: 'k',
              auth: 'a',
              previews: false,
              xwing: null,
              features: ['chat'],
            } as never,
          ],
          removeIds: async () => {},
          touch: async () => {},
        },
        send: async (target) => {
          sent.push((target as unknown as { id: string }).id);
        },
        log,
      },
      log,
      attention: () => null,
      isDoNotDisturb: (userId) => w.tracker.isDoNotDisturb(userId),
      rules: async () => ({ quietHours: null }),
    });
    const message = {
      conversationId: 'd0000000-0000-4000-8000-000000000004',
      kind: 'team' as const,
      teamName: 'support',
      messageId: 'e0000000-0000-4000-8000-000000000005',
      seq: '1',
      authorId: null,
      authorName: 'Ann',
      excerpt: 'hello',
      mentions: [],
    };
    await w.ok(me, 'PATCH', '/api/chat/presence/settings', { status: 'dnd' });
    expect((await pusher.notify(message, [me])).get(me)).toBe('dnd');
    expect(sent).toEqual([]);
    await w.ok(me, 'PATCH', '/api/chat/presence/settings', { status: 'away' });
    expect((await pusher.notify(message, [me])).get(me)).toBe('sent');
    expect(sent).toEqual(['d1']);
  });
});
