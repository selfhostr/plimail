// The chat push rules (specs/api/chat.md#push-notifications): one test per rule, on a fake device table and sender.
import type { PushDeviceTarget } from '@plimail/push';
import { describe, expect, it } from 'vitest';
import { type ChatPushMessage, createChatPusher } from './push.ts';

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
}) {
  let clock = opts.start ?? Date.UTC(2026, 11, 17, 12, 0);
  const bodies: Array<{ userId: string; device: string; json: Record<string, unknown> }> = [];
  const owners = new Map<string, string>();
  for (const [u, list] of Object.entries(opts.devices ?? {})) for (const d of list) owners.set(d.id, u);
  const logs: Array<Record<string, unknown> & { msg: string }> = [];
  const pusher = createChatPusher({
    fanout: {
      devices: {
        any: async () => true,
        targets: async (userId) => opts.devices?.[userId] ?? [],
        removeIds: async () => {},
        touch: async () => {},
      },
      send: async (target, body) => {
        bodies.push({
          userId: owners.get((target as PushDeviceTarget).id) ?? '',
          device: (target as PushDeviceTarget).id,
          json: JSON.parse(String(body)),
        });
      },
      log: { warn: () => {}, error: () => {} },
    },
    log: {
      info: ((o: object, m: string) => void logs.push({ ...o, msg: m })) as never,
      warn: () => {},
      error: () => {},
    },
    attention: (u, c) => {
      const a = opts.attention?.[u];
      return typeof a === 'function' ? a(c) : (a ?? null);
    },
    isDoNotDisturb: (u) => (opts.dnd ?? []).includes(u),
    rules: async (u) => ({
      quietHours: (opts.quiet ?? []).includes(u)
        ? { enabled: true, start: '00:00', end: '23:59', days: [0, 1, 2, 3, 4, 5, 6], timezone: 'UTC' }
        : null,
    }),
    now: () => clock,
    env: {},
  });
  return { pusher, bodies, logs, tick: (ms: number) => (clock += ms) };
}

const msg = (over: Partial<ChatPushMessage> = {}): ChatPushMessage => ({
  conversationId: 'd0000000-0000-4000-8000-000000000004',
  kind: 'team',
  teamName: 'support',
  messageId: 'e0000000-0000-4000-8000-000000000005',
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

  it('only to installs that declared the feature chat', async () => {
    const s = setup({ devices: { [BOB]: [device('old', { features: [] }), device('new')] } });
    await s.pusher.notify(msg(), [BOB]);
    expect(s.bodies.map((b) => b.device)).toEqual(['new']);
  });

  it('not to a member active on a visible page, nor in do-not-disturb, even when mentioned', async () => {
    const s = setup({
      devices: { [BOB]: [device('d-b')], [CAROL]: [device('d-c')] },
      attention: { [BOB]: 'active' },
      dnd: [CAROL],
    });
    const out = await s.pusher.notify(msg({ mentions: [BOB, CAROL] }), [BOB, CAROL]);
    expect(out.get(BOB)).toBe('active');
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
      attention: { [CAROL]: 'active' },
    });
    await s.pusher.notify(msg(), [AUTHOR, BOB, CAROL]);
    const lines = s.logs.filter((l) => l.msg === 'chat push');
    expect(lines.map((l) => [l.userId, l.outcome]).sort()).toEqual([
      [BOB, 'sent'],
      [CAROL, 'active'],
    ]);
    for (const l of lines) {
      expect(Object.keys(l).sort()).toEqual(['conversationId', 'messageId', 'msg', 'outcome', 'userId']);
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

  it('at most one push per conversation and member every 10 s', async () => {
    const s = setup({ devices: { [BOB]: [device('d-b')] } });
    expect((await s.pusher.notify(msg(), [BOB])).get(BOB)).toBe('sent');
    s.tick(5_000);
    expect((await s.pusher.notify(msg(), [BOB])).get(BOB)).toBe('coalesced');
    expect((await s.pusher.notify(msg({ conversationId: 'other' }), [BOB])).get(BOB)).toBe('sent');
    s.tick(5_000);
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
});
