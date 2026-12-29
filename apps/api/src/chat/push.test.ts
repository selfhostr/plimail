// The chat push rules (specs/api/chat.md#push-notifications): one test per rule, on a fake device table and sender.
import type { ChatConversationSettings } from '@plimail/contract';
import type { PushDeviceTarget } from '@plimail/push';
import { describe, expect, it, vi } from 'vitest';
import { type ChatPushMessage, chatWebPushBody, createChatPusher } from './push.ts';

const AUTHOR = 'a0000000-0000-4000-8000-000000000001';
const BOB = 'b0000000-0000-4000-8000-000000000002';
const CAROL = 'c0000000-0000-4000-8000-000000000003';

function device(
  id: string,
  over: Partial<PushDeviceTarget> & { features?: string[] } = {},
): PushDeviceTarget {
  return {
    id,
    platform: 'android',
    endpoint: `https://relay.example/${id}`,
    p256dh: 'k',
    auth: 'a',
    previews: false,
    xwing: null,
    features: ['chat'],
    ...over,
  } as PushDeviceTarget;
}

function setup(opts: {
  devices?: Record<string, PushDeviceTarget[]>;
  /** What the hub says each user can see (their sockets' activity). */
  attention?: Record<
    string,
    'active' | 'foreground' | ((conversationId: string) => 'active' | 'foreground' | null)
  >;
  dnd?: string[];
  quiet?: string[];
  start?: number;
  /** Browser subscriptions per user (endpoint names); `web: false` leaves Web Push out. */
  browsers?: Record<string, string[]> | false;
  /** No relay: no native app push. */
  noRelay?: boolean;
  /** Endpoint names a push service answers with this status. */
  failing?: Record<string, number>;
  /** What each user chose for the conversation; an error: it cannot be read. */
  settings?: Record<string, ChatConversationSettings> | Error;
  /** Users with an open page that shows the notifications itself. */
  live?: string[];
  /** The icon count per user; an Error fails the read; absent: no count wired. */
  badge?: Record<string, number | Error>;
  badgeReads?: string[];
}) {
  let clock = opts.start ?? Date.UTC(2026, 11, 17, 12, 0);
  const bodies: Array<{ userId: string; device: string; json: Record<string, unknown> }> = [];
  const options: unknown[] = [];
  const owners = new Map<string, string>();
  for (const [u, list] of Object.entries(opts.devices ?? {})) for (const d of list) owners.set(d.id, u);
  const logs: Array<Record<string, unknown> & { msg: string }> = [];
  const web: Array<{ userId: string; endpoint: string; json: Record<string, unknown> }> = [];
  const removed: number[] = [];
  const subs = new Map<number, { userId: string; endpoint: string }>();
  let n = 0;
  for (const [u, list] of Object.entries(opts.browsers || {}))
    for (const e of list) subs.set(++n, { userId: u, endpoint: e });
  const live: Array<{ userId: string; json: Record<string, unknown> }> = [];
  const onPhone = vi.fn();
  const pusher = createChatPusher({
    onPhone,
    live: {
      any: (userId) => opts.live?.includes(userId) ?? false,
      send: (userId, json) => {
        if (!opts.live?.includes(userId)) return 0;
        live.push({ userId, json });
        return 1;
      },
    },
    ...(opts.browsers === false
      ? {}
      : {
          web: {
            store: {
              list: async (userId: string) =>
                [...subs]
                  .filter(([id, s]) => s.userId === userId && !removed.includes(id))
                  .map(([id, s]) => ({ id, endpoint: s.endpoint, p256dh: 'k', auth: 'a' })),
              removeIds: async (ids: number[]) => void removed.push(...ids),
            } as never,
            send: async (target, body) => {
              const status = opts.failing?.[target.endpoint];
              if (status) throw Object.assign(new Error('push service'), { statusCode: status });
              const owner = [...subs.values()].find((s) => s.endpoint === target.endpoint);
              web.push({
                userId: owner?.userId ?? '',
                endpoint: target.endpoint,
                json: JSON.parse(String(body)),
              });
            },
          },
        }),
    ...(opts.noRelay
      ? {}
      : {
          fanout: {
            devices: {
              any: async () => true,
              targets: async (userId) => opts.devices?.[userId] ?? [],
              removeIds: async () => {},
              touch: async () => {},
            },
            send: async (target, body, sent) => {
              options.push(sent);
              bodies.push({
                userId: owners.get((target as PushDeviceTarget).id) ?? '',
                device: (target as PushDeviceTarget).id,
                json: JSON.parse(String(body)),
              });
            },
            log: { warn: () => {}, error: () => {} },
          },
        }),
    log: {
      info: ((o: object, m: string) => void logs.push({ ...o, msg: m })) as never,
      warn: () => {},
      error: () => {},
    },
    attention: (u, c) => {
      const a = opts.attention?.[u];
      return typeof a === 'function' ? a(c) : (a ?? null);
    },
    ...(opts.settings
      ? {
          settings: async () => {
            if (opts.settings instanceof Error) throw opts.settings;
            return new Map(Object.entries(opts.settings ?? {}));
          },
        }
      : {}),
    ...(opts.badge
      ? {
          badge: async (u: string) => {
            opts.badgeReads?.push(u);
            const n = opts.badge?.[u];
            if (n instanceof Error) throw n;
            if (n === undefined) throw new Error('no count');
            return n;
          },
        }
      : {}),
    isDoNotDisturb: (u) => (opts.dnd ?? []).includes(u),
    rules: async (u) => ({
      quietHours: (opts.quiet ?? []).includes(u)
        ? { enabled: true, start: '00:00', end: '23:59', days: [0, 1, 2, 3, 4, 5, 6], timezone: 'UTC' }
        : null,
    }),
    now: () => clock,
    env: {},
  });
  return { pusher, onPhone, bodies, options, web, live, removed, logs, tick: (ms: number) => (clock += ms) };
}

const msg = (over: Partial<ChatPushMessage> = {}): ChatPushMessage => ({
  conversationId: 'd0000000-0000-4000-8000-000000000004',
  kind: 'team',
  teamName: 'support',
  messageId: 'e0000000-0000-4000-8000-000000000005',
  seq: '10',
  authorId: AUTHOR,
  authorName: 'Ann',
  excerpt: 'the disk is full',
  mentions: [],
  ...over,
});

describe('chat push', () => {
  it('goes to every member but the author, with no excerpt without previews', async () => {
    const s = setup({ devices: { [AUTHOR]: [device('d-a')], [BOB]: [device('d-b')] } });
    const out = await s.pusher.notify(msg(), [AUTHOR, BOB]);
    expect(out.get(AUTHOR)).toBe('author');
    expect(out.get(BOB)).toBe('sent');
    expect(s.bodies).toEqual([
      {
        userId: BOB,
        device: 'd-b',
        json: {
          v: 1,
          type: 'chat_message',
          key: 'chat:d0000000-0000-4000-8000-000000000004',
          conversationId: 'd0000000-0000-4000-8000-000000000004',
          messageId: 'e0000000-0000-4000-8000-000000000005',
          authorName: 'Ann',
          conversationName: 'support',
          mention: false,
        },
      },
    ]);
  });

  it('carries the excerpt to an install with previews; a direct message is named after its author', async () => {
    const s = setup({ devices: { [BOB]: [device('d-b', { previews: true })] } });
    await s.pusher.notify(msg({ kind: 'direct', teamName: null }), [BOB]);
    expect(s.bodies[0]?.json).toMatchObject({ excerpt: 'the disk is full', conversationName: 'Ann' });
  });

  it('carries the icon count to the apps and the browsers, read once per member', async () => {
    const reads: string[] = [];
    const s = setup({
      devices: { [BOB]: [device('d-b1'), device('d-b2')] },
      browsers: { [BOB]: ['https://push.example/b'] },
      badge: { [BOB]: 8 },
      badgeReads: reads,
    });
    await s.pusher.notify(msg(), [AUTHOR, BOB]);
    expect(s.bodies.map((b) => b.json.badgeCount)).toEqual([8, 8]);
    expect(s.web[0]?.json.badgeCount).toBe(8);
    expect(reads).toEqual([BOB]);
  });

  it('sends without the icon count when it cannot be read, and with 0', async () => {
    const s = setup({
      devices: { [BOB]: [device('d-b')], [CAROL]: [device('d-c')] },
      badge: { [BOB]: new Error('db down'), [CAROL]: 0 },
    });
    const out = await s.pusher.notify(msg(), [BOB, CAROL]);
    expect(out.get(BOB)).toBe('sent');
    const of = (u: string) => s.bodies.find((b) => b.userId === u)?.json;
    expect(of(BOB)).not.toHaveProperty('badgeCount');
    expect(of(CAROL)?.badgeCount).toBe(0);
  });

  it('only to installs that declared the feature chat', async () => {
    const s = setup({ devices: { [BOB]: [device('old', { features: [] }), device('new')] } });
    await s.pusher.notify(msg(), [BOB]);
    expect(s.bodies.map((b) => b.device)).toEqual(['new']);
  });

  it('reaches the phone of a member who uses another page of Plimail, and leaves their browsers silent', async () => {
    const s = setup({
      devices: { [BOB]: [device('d-b')] },
      browsers: { [BOB]: ['wb'] },
      attention: { [BOB]: 'active' },
    });
    expect((await s.pusher.notify(msg(), [BOB])).get(BOB)).toBe('sent');
    expect(s.bodies.map((b) => b.device)).toEqual(['d-b']);
    expect(s.web).toEqual([]);
  });

  it('not to a member with the conversation on screen, nor in do-not-disturb, even when mentioned', async () => {
    const s = setup({
      devices: { [BOB]: [device('d-b')], [CAROL]: [device('d-c')] },
      attention: { [BOB]: 'foreground' },
      dnd: [CAROL],
    });
    const out = await s.pusher.notify(msg({ mentions: [BOB, CAROL] }), [BOB, CAROL]);
    expect(out.get(BOB)).toBe('foreground');
    expect(out.get(CAROL)).toBe('dnd');
    expect(s.bodies).toEqual([]);
  });

  it('not for the conversation open on screen, but for another one', async () => {
    const open = 'd0000000-0000-4000-8000-000000000004';
    const s = setup({
      devices: { [BOB]: [device('d-b')] },
      attention: { [BOB]: (c) => (c === open ? 'foreground' : null) },
    });
    expect((await s.pusher.notify(msg(), [BOB])).get(BOB)).toBe('foreground');
    expect((await s.pusher.notify(msg({ conversationId: 'other' }), [BOB])).get(BOB)).toBe('sent');
    expect(s.bodies.map((b) => b.json.conversationId)).toEqual(['other']);
  });

  it('logs each decision with ids and the outcome only, never the text or names', async () => {
    const s = setup({
      devices: { [BOB]: [device('d-b')], [CAROL]: [device('d-c')] },
      attention: { [CAROL]: 'foreground' },
    });
    await s.pusher.notify(msg(), [AUTHOR, BOB, CAROL]);
    const lines = s.logs.filter((l) => l.msg === 'chat push');
    expect(lines.map((l) => [l.userId, l.outcome]).sort()).toEqual([
      [BOB, 'sent'],
      [CAROL, 'foreground'],
    ]);
    for (const l of lines) {
      const keys = ['conversationId', 'messageId', 'msg', 'outcome', 'userId'];
      expect(Object.keys(l).sort()).toEqual(l.outcome === 'sent' ? [...keys, 'apps', 'web'].sort() : keys);
    }
    expect(JSON.stringify(s.logs)).not.toMatch(/disk is full|Ann|support/);
  });

  it('during quiet hours only a mention goes', async () => {
    const s = setup({ devices: { [BOB]: [device('d-b')], [CAROL]: [device('d-c')] }, quiet: [BOB, CAROL] });
    const out = await s.pusher.notify(msg({ mentions: [CAROL] }), [BOB, CAROL]);
    expect(out.get(BOB)).toBe('quiet');
    expect(out.get(CAROL)).toBe('sent');
    expect(s.bodies[0]?.json.mention).toBe(true);
  });

  it('at most one push per conversation and member every 2 s', async () => {
    const s = setup({ devices: { [BOB]: [device('d-b')] } });
    expect((await s.pusher.notify(msg(), [BOB])).get(BOB)).toBe('sent');
    s.tick(1_000);
    expect((await s.pusher.notify(msg(), [BOB])).get(BOB)).toBe('coalesced');
    expect((await s.pusher.notify(msg({ conversationId: 'other' }), [BOB])).get(BOB)).toBe('sent');
    s.tick(1_000);
    expect((await s.pusher.notify(msg(), [BOB])).get(BOB)).toBe('sent');
  });

  it('a webhook message (no author) goes to every member; PUSH_DISABLED stops it', async () => {
    const s = setup({ devices: { [AUTHOR]: [device('d-a')], [BOB]: [device('d-b')] } });
    const out = await s.pusher.notify(msg({ authorId: null, authorName: 'CI' }), [AUTHOR, BOB]);
    expect([out.get(AUTHOR), out.get(BOB)]).toEqual(['sent', 'sent']);
    const off = createChatPusher({
      fanout: {
        devices: {
          any: async () => true,
          targets: async () => [device('x')],
          removeIds: async () => {},
          touch: async () => {},
        },
        send: async () => {
          throw new Error('sent');
        },
        log: { warn: () => {}, error: () => {} },
      },
      log: { info: () => {}, warn: () => {}, error: () => {} },
      attention: () => null,
      rules: async () => ({ quietHours: null }),
      env: { PUSH_DISABLED: 'true' },
    });
    expect((await off.notify(msg(), [BOB])).size).toBe(0);
  });

  it('a push held back by a limit is given up once the message is read, and taken off the phone that had it', async () => {
    let clock = 0;
    let unread = true;
    const sent: string[] = [];
    const pusher = createChatPusher({
      fanout: {
        devices: {
          any: async () => true,
          targets: async () => [
            { ...device('d1'), platform: 'ios' },
            { ...device('d2'), platform: 'ios' },
          ],
          removeIds: async () => {},
          touch: async () => {},
        },
        send: async (target, body) => {
          const { type } = JSON.parse(String(body)) as { type: string };
          sent.push(`${(target as PushDeviceTarget).id} ${type}`);
          if ((target as PushDeviceTarget).id === 'd2' && type === 'chat_message')
            throw Object.assign(new Error('limited'), { statusCode: 429 });
        },
        log: { warn: () => {}, error: () => {} },
        retry: {
          sleep: async () => {
            clock += 30_000;
            unread = false;
          },
        },
      },
      log: { info: () => {}, warn: () => {}, error: () => {} },
      attention: () => null,
      rules: async () => ({ quietHours: null }),
      isUnread: async () => unread,
      now: () => clock,
      env: {},
    });
    expect((await pusher.notify(msg(), [BOB])).get(BOB)).toBe('sent');
    expect(sent.slice(0, 2)).toEqual(['d1 chat_message', 'd2 chat_message']);
    expect(sent.slice(2).sort()).toEqual(['d1 chat_read', 'd2 chat_read']);
  });

  describe('to browsers (Web Push)', () => {
    it('goes to every browser of the member, in the shape of the mail push, without messageId', async () => {
      const s = setup({
        devices: { [BOB]: [device('d-b')] },
        browsers: { [BOB]: ['w1', 'w2'], [CAROL]: ['w3'] },
      });
      const out = await s.pusher.notify(msg({ mentions: [BOB] }), [AUTHOR, BOB]);
      expect(out.get(BOB)).toBe('sent');
      expect(s.web.map((w) => w.endpoint)).toEqual(['w1', 'w2']);
      expect(s.web[0]?.json).toEqual({
        kind: 'chat_message',
        title: 'support',
        body: 'Ann: the disk is full',
        icon: '/icon-512.png',
        badge: '/badge-96.png',
        url: '/chat?c=d0000000-0000-4000-8000-000000000004',
        key: 'chat:d0000000-0000-4000-8000-000000000004',
        conversationId: 'd0000000-0000-4000-8000-000000000004',
        chatMessageId: 'e0000000-0000-4000-8000-000000000005',
        mention: true,
      });
      expect(s.bodies).toHaveLength(1);
      expect(s.logs.find((l) => l.userId === BOB)).toMatchObject({ outcome: 'sent', apps: 1, web: 2 });
    });

    it('a direct message is titled with its author; a message without text says the author', () => {
      expect(JSON.parse(chatWebPushBody(msg({ kind: 'direct', teamName: null }), BOB))).toMatchObject({
        title: 'Ann',
        body: 'the disk is full',
      });
      expect(JSON.parse(chatWebPushBody(msg({ excerpt: '' }), BOB)).body).toBe('Ann');
    });

    it('keeps the long names and texts within their bytes', () => {
      const body = chatWebPushBody(msg({ teamName: 'é'.repeat(500), excerpt: 'x'.repeat(5000) }), BOB);
      expect(Buffer.byteLength(body)).toBeLessThan(1200);
    });

    it('under the same rules: not when active, nor in the conversation on screen, nor in DND or quiet hours', async () => {
      const s = setup({
        browsers: { [BOB]: ['wb'], [CAROL]: ['wc'], [AUTHOR]: ['wa'] },
        attention: { [BOB]: 'active', [CAROL]: 'foreground' },
        dnd: [AUTHOR],
      });
      const out = await s.pusher.notify(msg({ authorId: null }), [AUTHOR, BOB, CAROL]);
      expect([out.get(AUTHOR), out.get(BOB), out.get(CAROL)]).toEqual(['dnd', 'active', 'foreground']);
      expect(s.web).toEqual([]);
    });

    it('a background tab does not silence the browser push either, and the 2 s window is shared', async () => {
      const s = setup({ browsers: { [BOB]: ['wb'] }, devices: { [BOB]: [device('d-b')] } });
      expect((await s.pusher.notify(msg(), [BOB])).get(BOB)).toBe('sent');
      expect((await s.pusher.notify(msg(), [BOB])).get(BOB)).toBe('coalesced');
      expect(s.web).toHaveLength(1);
      expect(s.bodies).toHaveLength(1);
    });

    it('without a relay the browsers still get it; with neither it is none', async () => {
      const s = setup({ noRelay: true, browsers: { [BOB]: ['wb'] } });
      expect((await s.pusher.notify(msg(), [BOB, CAROL])).get(BOB)).toBe('sent');
      expect(s.web.map((w) => w.userId)).toEqual([BOB]);
      const none = setup({ noRelay: true, browsers: false });
      expect((await none.pusher.notify(msg(), [BOB])).get(BOB)).toBe('none');
    });

    it('removes an expired subscription (410), keeps one that failed otherwise', async () => {
      const s = setup({ browsers: { [BOB]: ['gone', 'busy', 'ok'] }, failing: { gone: 410, busy: 503 } });
      expect((await s.pusher.notify(msg(), [BOB])).get(BOB)).toBe('sent');
      expect(s.removed).toEqual([1]);
      expect(s.web.map((w) => w.endpoint)).toEqual(['ok']);
    });
  });
});

describe('muted, hidden, or on one kind of device only', () => {
  const on = (notifications: ChatConversationSettings['notifications'], hidden = false) => ({
    [BOB]: { notifications, hidden },
  });
  const both = () => ({
    devices: { [BOB]: [device('iphone', { platform: 'ios' }), device('pixel')], [CAROL]: [device('d-c')] },
    browsers: { [BOB]: ['wb'], [CAROL]: ['wc'] },
  });
  const phones = ['iphone', 'pixel'];
  /** What reaches Bob, by choice, page seen and hiding: [outcome, phones, browsers]. */
  const cases: Array<
    [ChatConversationSettings['notifications'], boolean, 'active' | null, string, string[], string[]]
  > = [
    ['all', false, null, 'sent', phones, ['wb']],
    ['computer', false, null, 'sent', [], ['wb']],
    ['phone', false, null, 'sent', phones, []],
    ['none', false, null, 'muted', [], []],
    ['all', false, 'active', 'sent', phones, []],
    ['computer', false, 'active', 'active', [], []],
    ['phone', false, 'active', 'sent', phones, []],
    ['none', false, 'active', 'muted', [], []],
    ['all', true, null, 'muted', [], []],
    ['computer', true, null, 'muted', [], []],
    ['phone', true, null, 'muted', [], []],
    ['none', true, null, 'muted', [], []],
  ];
  it.each(cases)('%s, hidden %s, page %s: %s', async (choice, hidden, page, outcome, apps, web) => {
    const s = setup({
      ...both(),
      settings: on(choice, hidden),
      ...(page ? { attention: { [BOB]: page } } : {}),
    });
    const out = await s.pusher.notify(msg(), [AUTHOR, BOB, CAROL]);
    expect(out.get(BOB)).toBe(outcome);
    const to = (list: Array<{ userId: string }>) => list.filter((x) => x.userId === BOB);
    expect((to(s.bodies) as typeof s.bodies).map((b) => b.device)).toEqual(apps);
    expect((to(s.web) as typeof s.web).map((w) => w.endpoint)).toEqual(web);
    // What Bob chose is Bob's: Carol, who chose nothing, gets it everywhere.
    expect(out.get(CAROL)).toBe('sent');
    expect(s.bodies.filter((b) => b.userId === CAROL)).toHaveLength(1);
    expect(s.web.filter((w) => w.userId === CAROL)).toHaveLength(1);
  });

  it('a mention does not get through a mute, nor to the kind of device left out', async () => {
    const muted = setup({ ...both(), settings: on('none') });
    expect((await muted.pusher.notify(msg({ mentions: [BOB] }), [BOB])).get(BOB)).toBe('muted');
    expect([...muted.bodies, ...muted.web]).toEqual([]);
    const computer = setup({ ...both(), settings: on('computer') });
    await computer.pusher.notify(msg({ mentions: [BOB] }), [BOB]);
    expect(computer.bodies).toEqual([]);
    expect(computer.web).toHaveLength(1);
  });

  it('still takes a notification shown before the mute off the phones', async () => {
    const settings: Record<string, ChatConversationSettings> = {};
    const s = setup({ ...both(), settings });
    await s.pusher.notify(msg(), [BOB]);
    settings[BOB] = { notifications: 'none', hidden: false };
    expect(await s.pusher.read(BOB, msg().conversationId, '10')).toBeGreaterThan(0);
  });

  it('notifies as usual when the choices cannot be read', async () => {
    const s = setup({ ...both(), settings: new Error('database') });
    expect((await s.pusher.notify(msg(), [BOB])).get(BOB)).toBe('sent');
    expect(s.web).toHaveLength(1);
  });
});

describe('chat read push', () => {
  const CONVERSATION = msg().conversationId;
  const phones = () => ({
    [BOB]: [
      device('iphone', { platform: 'ios' }),
      device('pixel', { features: ['chat', 'chat_read'] }),
      device('old-android'),
    ],
  });
  const reads = (s: ReturnType<typeof setup>) => s.bodies.filter((b) => b.json.type === 'chat_read');

  it('takes a pushed message off the phones once it is read elsewhere, silently, and once', async () => {
    const s = setup({ devices: phones() });
    await s.pusher.notify(msg(), [BOB]);
    s.options.length = 0;
    expect(await s.pusher.read(BOB, CONVERSATION, '10')).toBe(2);
    expect(reads(s).map((b) => b.device)).toEqual(['iphone', 'pixel']);
    expect(reads(s)[0]?.json).toEqual({
      v: 1,
      type: 'chat_read',
      key: `chat:${CONVERSATION}`,
      conversationId: CONVERSATION,
      messageId: msg().messageId,
    });
    expect(s.options).toEqual([
      { ttl: 3600, urgency: 'low', topic: 'sync' },
      { ttl: 3600, urgency: 'low' },
    ]);
    expect(await s.pusher.read(BOB, CONVERSATION, '11')).toBe(0);
    expect(reads(s)).toHaveLength(2);
  });

  it('sends nothing for a conversation no phone was told about', async () => {
    const s = setup({ devices: phones(), attention: { [BOB]: 'foreground' } });
    await s.pusher.notify(msg(), [BOB]);
    expect(await s.pusher.read(BOB, CONVERSATION, '10')).toBe(0);
    expect(s.bodies).toEqual([]);
  });

  it('says that a phone shows a number now, only when a push reached one', async () => {
    const s = setup({ devices: phones() });
    await s.pusher.notify(msg(), [BOB]);
    expect(s.onPhone.mock.calls).toEqual([[BOB]]);
    const none = setup({ devices: phones(), attention: { [BOB]: 'foreground' } });
    await none.pusher.notify(msg(), [BOB]);
    expect(none.onPhone).not.toHaveBeenCalled();
  });

  it('keeps the notification of a message newer than what was read', async () => {
    const s = setup({ devices: phones() });
    await s.pusher.notify(msg({ seq: '9' }), [BOB]);
    s.tick(11_000);
    await s.pusher.notify(msg({ seq: '10', messageId: 'newer' }), [BOB]);
    expect(await s.pusher.read(BOB, CONVERSATION, '9')).toBe(0);
    expect(reads(s)).toEqual([]);
    expect(await s.pusher.read(BOB, CONVERSATION, '10')).toBe(2);
    expect(reads(s)[0]?.json.messageId).toBe('newer');
  });

  it('counts an answer as a read', async () => {
    const s = setup({ devices: phones() });
    await s.pusher.notify(msg(), [BOB]);
    await s.pusher.notify(msg({ authorId: BOB, seq: '11' }), [AUTHOR, BOB]);
    expect(reads(s)).toHaveLength(2);
  });
});

describe('an open page that shows the notifications itself', () => {
  const quiet = { devices: {}, noRelay: true, live: [BOB] };

  it('gets the payload of a browser, without VAPID keys too', async () => {
    const s = setup({ ...quiet, browsers: false });
    expect((await s.pusher.notify(msg({ mentions: [BOB] }), [AUTHOR, BOB])).get(BOB)).toBe('sent');
    expect(s.live).toEqual([
      { userId: BOB, json: JSON.parse(chatWebPushBody(msg({ mentions: [BOB] }), BOB)) },
    ]);
    const both = setup({ ...quiet, browsers: { [BOB]: ['wb'] } });
    await both.pusher.notify(msg(), [BOB]);
    expect([both.live.length, both.web.length]).toEqual([1, 1]);
  });

  it('carries the number of the app icon, as a browser push does', async () => {
    const s = setup({ ...quiet, browsers: false, badge: { [BOB]: 8 } });
    await s.pusher.notify(msg(), [BOB]);
    expect(s.live[0]?.json.badgeCount).toBe(8);
  });

  it('is held back by everything that holds back a browser', async () => {
    const muted = { notifications: 'none', hidden: false } as const;
    const phone = { notifications: 'phone', hidden: false } as const;
    for (const over of [
      { dnd: [BOB] },
      { quiet: [BOB] },
      { attention: { [BOB]: 'active' as const } },
      { attention: { [BOB]: 'foreground' as const } },
      { settings: { [BOB]: muted } },
      { settings: { [BOB]: phone } },
    ]) {
      const s = setup({ ...quiet, ...over });
      await s.pusher.notify(msg(), [BOB]);
      expect(s.live, JSON.stringify(over)).toEqual([]);
    }
  });

  it('still gets a conversation kept for the computer', async () => {
    const computer = { notifications: 'computer', hidden: false } as const;
    const s = setup({ ...quiet, settings: { [BOB]: computer } });
    await s.pusher.notify(msg(), [BOB]);
    expect(s.live).toHaveLength(1);
  });
});
