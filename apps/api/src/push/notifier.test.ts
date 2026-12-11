import type { EngineEvent } from '@plimail/contract';
import { EventBus } from '@plimail/core';
import { createNewMailNotifier, notifyRulesOf } from '@plimail/push';
import { describe, expect, it } from 'vitest';
import { pushDisabled } from './guard.ts';
import { startBusPush } from './notifier.ts';

const m = (id: string) => ({
  id,
  accountId: 'acc',
  folder: 'INBOX',
  subject: 'Hi',
  fromName: 'Ann',
  fromEmail: 'ann@example.org',
});
const ev = (over: Partial<Extract<EngineEvent, { type: 'new_messages' }>> = {}): EngineEvent => ({
  type: 'new_messages',
  accountId: 'acc',
  folder: 'INBOX',
  messages: [m('1')],
  count: 1,
  alertMessages: [m('1')],
  alertCount: 1,
  ...over,
});

function setup(
  env: NodeJS.ProcessEnv = {},
  opts: { folders?: string[]; muted?: boolean; max?: number; fail?: number } = {},
) {
  const sent: string[] = [];
  const removed: number[][] = [];
  const warns: string[] = [];
  let t = 0;
  const store = {
    list: async () => [
      { id: 1, endpoint: 'https://push.test/1', p256dh: 'k', auth: 'a' },
      { id: 2, endpoint: 'https://push.test/2', p256dh: 'k', auth: 'a' },
    ],
    removeIds: async (ids: number[]) => void removed.push(ids),
    accountState: async () => ({
      userId: 'u1',
      muted: opts.muted ?? false,
      enabled: true,
      folders: opts.folders ?? ['INBOX'],
    }),
    unreadCount: async () => 3,
  };
  const log = { warn: (_o: unknown, msg?: string) => void warns.push(msg ?? ''), error: () => {} };
  const notifier = createNewMailNotifier({
    store,
    log,
    now: () => t,
    send: async (target) => {
      if (target.endpoint.endsWith('/2') && opts.fail) {
        throw Object.assign(new Error('gone'), { statusCode: opts.fail });
      }
      sent.push(target.endpoint);
    },
  });
  const bus = new EventBus();
  startBusPush({ bus, notifier, log, env, maxPerWindow: opts.max ?? 2, now: () => t });
  const settle = () => new Promise((r) => setTimeout(r, 5));
  return {
    bus,
    sent,
    removed,
    warns,
    settle,
    tick: (ms: number) => {
      t += ms;
    },
  };
}

describe('startBusPush', () => {
  it('pushes new INBOX mail to every device of the user', async () => {
    const s = setup();
    s.bus.publish('u1', ev());
    await s.settle();
    expect(s.sent).toEqual(['https://push.test/1', 'https://push.test/2']);
  });

  it('pushes a folder the account notifies about, from its new mail, and no other', async () => {
    const s = setup({}, { folders: ['INBOX', 'Work'], max: 5 });
    s.bus.publish('u1', ev({ folder: 'Work', alertMessages: [], alertCount: 0 }));
    s.bus.publish('u1', ev({ folder: 'Archive', alertMessages: [], alertCount: 0 }));
    await s.settle();
    expect(s.sent).toEqual(['https://push.test/1', 'https://push.test/2']);
  });

  it('a folder the account does not notify about never uses the rate budget', async () => {
    const s = setup({}, { max: 1 });
    for (let i = 0; i < 5; i++) s.bus.publish('u1', ev({ folder: 'Sent', alertMessages: [], alertCount: 0 }));
    s.bus.publish('u1', ev());
    await s.settle();
    expect(s.sent).toHaveLength(2);
  });

  it('INBOX mail the account does not notify about never uses the rate budget either', async () => {
    const s = setup({}, { folders: ['Clients'], max: 1 });
    for (let i = 0; i < 5; i++) s.bus.publish('u1', ev());
    s.bus.publish('u1', ev({ folder: 'Clients' }));
    await s.settle();
    expect(s.sent).toHaveLength(2);
    expect(s.warns).toEqual([]);
  });

  it('keeps PUSH_DISABLED and the mute for a notified folder', async () => {
    const off = setup({ PUSH_DISABLED: '1' }, { folders: ['Work'] });
    off.bus.publish('u1', ev({ folder: 'Work' }));
    const muted = setup({}, { folders: ['Work'], muted: true });
    muted.bus.publish('u1', ev({ folder: 'Work' }));
    await off.settle();
    expect([...off.sent, ...muted.sent]).toEqual([]);
  });

  it('ignores other folders, other events and empty alerts', async () => {
    const s = setup();
    s.bus.publish('u1', ev({ folder: 'Sent' }));
    s.bus.publish('u1', ev({ alertMessages: [], alertCount: 0 }));
    s.bus.publish('u1', { type: 'sync_complete', accountId: 'acc' });
    await s.settle();
    expect(s.sent).toEqual([]);
  });

  it('respects the per-account mute', async () => {
    const s = setup({}, { muted: true });
    s.bus.publish('u1', ev());
    await s.settle();
    expect(s.sent).toEqual([]);
  });

  it('prunes subscriptions the push service reports gone', async () => {
    const s = setup({}, { fail: 410 });
    s.bus.publish('u1', ev());
    await s.settle();
    expect(s.removed).toEqual([[2]]);
  });

  it('sends nothing while PUSH_DISABLED or IMAP_READ_ONLY is on', async () => {
    for (const env of [{ PUSH_DISABLED: '1' }, { PUSH_DISABLED: 'yes' }, { IMAP_READ_ONLY: '1' }]) {
      const s = setup(env);
      s.bus.publish('u1', ev());
      await s.settle();
      expect(s.sent, JSON.stringify(env)).toEqual([]);
    }
  });

  it('rate limits per user and recovers after the window', async () => {
    const s = setup({}, { max: 2 });
    for (let i = 0; i < 4; i++) s.bus.publish('u1', ev({ alertMessages: [m(`a${i}`)] }));
    await s.settle();
    expect(s.sent).toHaveLength(4); // 2 pushes x 2 devices
    expect(s.warns).toEqual(['push: rate limit reached, notifications dropped']);
    s.tick(61_000);
    s.bus.publish('u1', ev({ alertMessages: [m('z')] }));
    await s.settle();
    expect(s.sent).toHaveLength(6);
  });
});

describe('pushDisabled', () => {
  it('fails closed on PUSH_DISABLED and IMAP_READ_ONLY', () => {
    expect(pushDisabled({})).toBe(false);
    expect(pushDisabled({ PUSH_DISABLED: ' 0 ' })).toBe(false);
    expect(pushDisabled({ PUSH_DISABLED: 'FALSE' })).toBe(false);
    expect(pushDisabled({ PUSH_DISABLED: 'on' })).toBe(true);
    expect(pushDisabled({ IMAP_READ_ONLY: 'true' })).toBe(true);
    expect(pushDisabled({ IMAP_READ_ONLY: 'yes' })).toBe(true);
    expect(pushDisabled({ IMAP_READ_ONLY: 'TRUE' })).toBe(true);
    expect(pushDisabled({ IMAP_READ_ONLY: '0' })).toBe(false);
    expect(pushDisabled({ IMAP_READ_ONLY: 'False' })).toBe(false);
  });
});

describe('startBusPush with notification rules', () => {
  function ruled(
    prefs: Record<string, unknown>,
    opts: { folders?: string[]; max?: number; at?: number } = {},
  ) {
    const sent: string[] = [];
    const t = opts.at ?? Date.parse('2026-12-04T12:00:00Z');
    const store = {
      list: async () => [{ id: 1, endpoint: 'https://push.test/1', p256dh: 'k', auth: 'a' }],
      removeIds: async () => {},
      accountState: async () => ({
        userId: 'u1',
        muted: false,
        enabled: true,
        folders: opts.folders ?? ['INBOX'],
      }),
      unreadCount: async () => 3,
      notifyRules: async () => notifyRulesOf(prefs),
      threadIds: async (ids: string[]) =>
        new Map(ids.map((id) => [id, { threadKey: `t-${id}`, threadId: null, messageId: null }])),
    };
    const log = { warn: () => {}, error: () => {} };
    const notifier = createNewMailNotifier({
      store,
      log,
      now: () => t,
      send: async (_target, body) => void sent.push(String(JSON.parse(String(body)).messageId)),
    });
    const bus = new EventBus();
    startBusPush({ bus, notifier, log, env: {}, maxPerWindow: opts.max ?? 5, now: () => t });
    return { bus, sent, settle: () => new Promise((r) => setTimeout(r, 5)) };
  }
  const from = (id: string, fromEmail: string, folder = 'INBOX') => ({ ...m(id), folder, fromEmail });
  const quiet = { enabled: true, start: '12:00', end: '13:00', days: [5], timezone: 'UTC' };

  it('an important sender pushes from a folder that is not notified, others do not', async () => {
    const s = ruled({ notifyVips: ['boss@example.org'] });
    const vip = from('v1', 'Boss@example.org', 'Work');
    s.bus.publish(
      'u1',
      ev({ folder: 'Work', messages: [from('n1', 'ann@example.org', 'Work')], alertMessages: [] }),
    );
    s.bus.publish('u1', ev({ folder: 'Work', messages: [vip], alertMessages: [], alertCount: 0 }));
    await s.settle();
    expect(s.sent).toEqual(['v1']);
  });

  it('messages silenced by quiet hours or a muted thread do not use the rate budget', async () => {
    const s = ruled(
      { quietHours: quiet, mutedThreads: [{ id: 't-mm', subject: '' }], notifyVips: ['boss@example.org'] },
      { max: 1 },
    );
    for (let i = 0; i < 4; i++) s.bus.publish('u1', ev({ alertMessages: [m(`q${i}`)] }));
    s.bus.publish('u1', ev({ alertMessages: [from('mm', 'boss@example.org')] }));
    s.bus.publish('u1', ev({ alertMessages: [from('ok', 'boss@example.org')] }));
    await s.settle();
    expect(s.sent).toEqual(['ok']);
  });
});
