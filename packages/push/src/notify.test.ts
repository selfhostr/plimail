import { describe, expect, it } from 'vitest';
import { attachPushToEngine } from './attach.ts';
import { createNewMailNotifier, pushableOf } from './notify.ts';
import { retryAfterMs } from './retryAfter.ts';
import { notifyRulesOf } from './rules.ts';
import { PushEndpointRefused, type PushTarget } from './sender.ts';
import { loadVapid } from './vapid.ts';

const msg = (id: string, subject = 'Hello', fromName: string | null = 'Ann') => ({
  id,
  subject,
  fromName,
  fromEmail: 'ann@example.org',
});

function setup(
  over: {
    muted?: boolean;
    enabled?: boolean;
    owner?: string;
    folders?: string[];
    subs?: number;
    unread?: number | Error;
    /** An open page shows the notifications itself. */
    live?: boolean;
    noKeys?: boolean;
    places?: 'all' | 'computer' | 'phone';
    devices?: NonNullable<Parameters<typeof createNewMailNotifier>[0]['devices']>;
    /** Unread chat messages; absent: no chat count is wired. */
    chat?: number | Error;
    chatReads?: string[];
  } = {},
) {
  const sent: Array<{ target: PushTarget; body: Record<string, unknown> }> = [];
  const failures = new Map<string, unknown>();
  const removed: number[][] = [];
  const logs: string[] = [];
  const sleeps: number[] = [];
  const subs = Array.from({ length: over.subs ?? 2 }, (_, i) => ({
    id: i + 1,
    endpoint: `https://push.test/${i + 1}`,
    p256dh: 'k',
    auth: 'a',
  }));
  const store = {
    list: async () => subs,
    removeIds: async (ids: number[]) => void removed.push(ids),
    accountState: async (id: string) =>
      id === 'acc'
        ? {
            userId: over.owner ?? 'u1',
            muted: over.muted ?? false,
            enabled: over.enabled ?? true,
            folders: over.folders ?? ['INBOX'],
            ...(over.places ? { places: over.places } : {}),
          }
        : null,
    unreadCount: async () => {
      if (over.unread instanceof Error) throw over.unread;
      return over.unread ?? 7;
    },
  };
  let t = 1_000;
  const live: Record<string, unknown>[] = [];
  const notifier = createNewMailNotifier({
    store,
    ...(over.devices ? { devices: over.devices } : {}),
    live: {
      any: () => over.live ?? false,
      send: (_userId, payload) => live.push(payload) && 1,
    },
    send: over.noKeys
      ? null
      : async (target, body) => {
          // An array fails once per entry, then sends.
          const f = failures.get(target.endpoint);
          if (Array.isArray(f) && f.length > 0) throw f.shift();
          if (f && !Array.isArray(f)) throw f;
          sent.push({ target, body: JSON.parse(String(body)) });
        },
    log: {
      warn: (o: unknown) => void logs.push(`warn ${(o as { err?: Error }).err?.message ?? ''}`),
      error: () => void logs.push('error'),
    },
    browserRetry: { sleep: async (ms) => void sleeps.push(ms), now: () => t },
    now: () => t,
    ...(over.chat === undefined
      ? {}
      : {
          chatUnread: async (userId: string) => {
            over.chatReads?.push(userId);
            if (over.chat instanceof Error) throw over.chat;
            return over.chat as number;
          },
        }),
  });
  return {
    notifier,
    live,
    sleeps,
    sent,
    failures,
    removed,
    logs,
    tick: (ms: number) => {
      t += ms;
    },
    store,
  };
}

describe('notifyNewMail', () => {
  it('sends the payload the service worker reads to every device, with the badge count', async () => {
    const { notifier, sent } = setup();
    await notifier.notifyNewMail('u1', 'acc', [msg('m1', 'Lunch?')]);
    expect(sent).toHaveLength(2);
    expect(sent[0]?.body).toEqual({
      title: 'Ann',
      body: 'Lunch?',
      icon: '/icon-512.png',
      badge: '/badge-96.png',
      url: '/?m=m1',
      messageId: 'm1',
      count: 1,
      unreadCount: 7,
    });
  });

  it('summarises several messages, with no action buttons', async () => {
    const { notifier, sent } = setup();
    await notifier.notifyNewMail('u1', 'acc', [msg('m1'), msg('m2', 'Two', null)], 9);
    expect(sent[0]?.body).toMatchObject({
      title: 'ann@example.org',
      body: '9 new messages',
      url: '/?m=m2',
      count: 9,
    });
    expect(sent[0]?.body).not.toHaveProperty('messageId');
  });

  it('sends nothing for a muted or disabled account, an unknown one, or another user', async () => {
    for (const o of [{ muted: true }, { enabled: false }, { owner: 'someone-else' }]) {
      const { notifier, sent } = setup(o);
      await notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
      expect(sent).toEqual([]);
    }
    const { notifier, sent } = setup();
    await notifier.notifyNewMail('u1', 'ghost', [msg('m1')]);
    expect(sent).toEqual([]);
  });

  it('pushes only for the folders the account notifies about', async () => {
    const { notifier, sent } = setup({ folders: ['INBOX', 'Work'], subs: 1 });
    await notifier.notifyNewMail('u1', 'acc', [msg('w1')], 1, 'Work');
    expect(sent).toHaveLength(1);
    await notifier.notifyNewMail('u1', 'acc', [msg('a1')], 1, 'Archive');
    expect(sent).toHaveLength(1);
    expect(await notifier.wants('acc', 'Work')).toBe(true);
    expect(await notifier.wants('acc', 'Archive')).toBe(false);
  });

  it('is silent for INBOX when INBOX was taken out of the list, and for an empty list', async () => {
    for (const folders of [['Work'], []]) {
      const { notifier, sent } = setup({ folders, subs: 1 });
      await notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
      expect(sent).toEqual([]);
    }
  });

  it('wants() is false for a muted account and never throws', async () => {
    const muted = setup({ muted: true, folders: ['Work'] });
    expect(await muted.notifier.wants('acc', 'Work')).toBe(false);
    const { notifier, store } = setup();
    store.accountState = async () => {
      throw new Error('down');
    };
    expect(await notifier.wants('acc', 'INBOX')).toBe(false);
  });

  it('does not alert twice for the same message, but forgets it after the window', async () => {
    const { notifier, sent, tick } = setup({ subs: 1 });
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    expect(sent).toHaveLength(1);
    await notifier.notifyNewMail('u1', 'acc', [msg('m1'), msg('m2')], 2);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.body).toMatchObject({ messageId: 'm2' });
    tick(11 * 60_000);
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    expect(sent).toHaveLength(3);
  });

  it('prunes only gone subscriptions (404, 410) and keeps the others', async () => {
    const { notifier, sent, failures, removed, logs } = setup({ subs: 8 });
    failures.set('https://push.test/1', { statusCode: 410 });
    failures.set('https://push.test/2', { statusCode: 404 });
    failures.set('https://push.test/3', Object.assign(new Error('boom'), { statusCode: 500 }));
    failures.set('https://push.test/4', Object.assign(new Error('bad'), { statusCode: 400 }));
    failures.set('https://push.test/5', Object.assign(new Error('vapid'), { statusCode: 403 }));
    failures.set('https://push.test/6', Object.assign(new Error('big'), { statusCode: 413 }));
    failures.set('https://push.test/7', new PushEndpointRefused('private address'));
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    expect(sent.map((s) => s.target.endpoint)).toEqual(['https://push.test/8']);
    expect(removed.map((r) => [...r].sort())).toEqual([[1, 2]]);
    expect([...logs].sort()).toEqual(
      ['warn bad', 'warn big', 'warn boom', 'warn private address', 'warn vapid'].sort(),
    );
  });

  it('keeps a 400, 403 or 413 subscription and logs its refusal once', async () => {
    const { notifier, failures, removed, logs } = setup({ subs: 3 });
    failures.set('https://push.test/1', Object.assign(new Error('bad'), { statusCode: 400 }));
    failures.set('https://push.test/2', Object.assign(new Error('vapid'), { statusCode: 403 }));
    failures.set('https://push.test/3', Object.assign(new Error('big'), { statusCode: 413 }));
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    await notifier.notifyNewMail('u1', 'acc', [msg('m2')]);
    await notifier.notifyNewMail('u1', 'acc', [msg('m3')]);
    expect(removed).toEqual([]);
    expect([...logs].sort()).toEqual(['warn bad', 'warn big', 'warn vapid']);
  });

  it('keeps a 401 subscription (a relay refusing the instance token, not a dead device)', async () => {
    const { notifier, failures, removed } = setup({ subs: 1 });
    failures.set('https://push.test/1', { statusCode: 401 });
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    expect(removed).toEqual([]);
  });

  it('retries 429 and 5xx a bounded number of times, honouring Retry-After', async () => {
    const { notifier, sent, failures, sleeps, logs } = setup({ subs: 1 });
    failures.set('https://push.test/1', [
      { statusCode: 429, headers: { 'retry-after': '7' } },
      { statusCode: 503 },
    ]);
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    expect(sent).toHaveLength(1);
    expect(sleeps).toEqual([7_000, 5_000]);
    expect(logs).toEqual([]);
  });

  it('gives up after the last retry, and on a Retry-After past the cap', async () => {
    const a = setup({ subs: 1 });
    a.failures.set('https://push.test/1', Object.assign(new Error('busy'), { statusCode: 502 }));
    await a.notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    expect(a.sleeps).toEqual([1_000, 5_000]);
    expect(a.logs).toEqual(['warn busy']);
    const b = setup({ subs: 1 });
    b.failures.set(
      'https://push.test/1',
      Object.assign(new Error('later'), { statusCode: 429, headers: { 'Retry-After': '3600' } }),
    );
    await b.notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    expect(b.sleeps).toEqual([]);
    const c = setup({ subs: 1 });
    c.failures.set('https://push.test/1', Object.assign(new Error('no'), { statusCode: 404 }));
    await c.notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    expect(c.sleeps).toEqual([]);
  });

  it('remembers a message only once a push reached a device, so a failed one is tried again', async () => {
    const { notifier, sent, failures } = setup({ subs: 1 });
    failures.set('https://push.test/1', Object.assign(new Error('down'), { statusCode: 500 }));
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    expect(sent).toHaveLength(0);
    failures.clear();
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    expect(sent).toHaveLength(1);
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    expect(sent).toHaveLength(1);
  });

  it('does not push the same message twice from two concurrent deliveries', async () => {
    const { notifier, sent } = setup({ subs: 1 });
    await Promise.all([
      notifier.notifyNewMail('u1', 'acc', [msg('m1')]),
      notifier.notifyNewMail('u1', 'acc', [msg('m1')]),
    ]);
    expect(sent).toHaveLength(1);
  });

  it('parses Retry-After as seconds or an HTTP date', () => {
    expect(retryAfterMs({ headers: { 'retry-after': '12' } }, 0)).toBe(12_000);
    const at = Date.parse('2026-12-16T10:00:30Z');
    expect(retryAfterMs({ headers: { 'retry-after': 'Wed, 16 Dec 2026 10:00:30 GMT' } }, at - 5_000)).toBe(
      5_000,
    );
    expect(retryAfterMs({ headers: { 'retry-after': 'soon' } }, 0)).toBeNull();
    expect(retryAfterMs({}, 0)).toBeNull();
  });

  it('still sends, without the badge, when the unread count fails', async () => {
    const { notifier, sent } = setup({ unread: new Error('db down'), subs: 1 });
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).not.toHaveProperty('unreadCount');
  });

  it('adds the chat count to the mail count as badgeCount and keeps unreadCount mail only', async () => {
    const reads: string[] = [];
    const { notifier, sent } = setup({ unread: 7, chat: 5, chatReads: reads });
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    expect(sent).toHaveLength(2);
    for (const s of sent) expect(s.body).toMatchObject({ unreadCount: 7, badgeCount: 12 });
    expect(reads).toEqual(['u1']); // once per user and send, not per device
  });

  it('counts a zero chat as a real count', async () => {
    const { notifier, sent } = setup({ unread: 0, chat: 0 });
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    expect(sent[0]?.body).toMatchObject({ unreadCount: 0, badgeCount: 0 });
  });

  it('sends without badgeCount when the chat count fails, or when no chat is wired, and still sends', async () => {
    const failed = setup({ chat: new Error('db down') });
    await failed.notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    expect(failed.sent).toHaveLength(2);
    expect(failed.sent[0]?.body).toMatchObject({ unreadCount: 7 });
    expect(failed.sent[0]?.body).not.toHaveProperty('badgeCount');
    const none = setup();
    await none.notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    expect(none.sent[0]?.body).not.toHaveProperty('badgeCount');
  });

  it('sends without badgeCount when the mail count fails, even if the chat count is known', async () => {
    const { notifier, sent } = setup({ unread: new Error('db down'), chat: 3 });
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    expect(sent).toHaveLength(2);
    expect(sent[0]?.body).not.toHaveProperty('badgeCount');
    expect(sent[0]?.body).not.toHaveProperty('unreadCount');
  });

  it('never throws when the database fails', async () => {
    const { notifier, store, logs } = setup();
    store.accountState = async () => {
      throw new Error('down');
    };
    await expect(notifier.notifyNewMail('u1', 'acc', [msg('m1')])).resolves.toBeUndefined();
    expect(logs).toEqual(['error']);
  });
});

describe('attachPushToEngine', () => {
  function fakeEngine() {
    let handler: ((e: never) => void) | undefined;
    return {
      on: (_t: string, fn: (e: never) => void) => {
        handler = fn;
        return () => {
          handler = undefined;
        };
      },
      emit: (e: unknown) => handler?.(e as never),
      subscribed: () => handler !== undefined,
    };
  }
  const event = (folder: string, alerts: ReturnType<typeof msg>[], alertCount = alerts.length) => ({
    type: 'new_messages',
    accountId: 'acc',
    folder,
    messages: alerts,
    count: alerts.length,
    alertMessages: alerts,
    alertCount,
  });

  it('pushes INBOX alerts only, and nothing when there is nothing to alert', async () => {
    const { notifier, store, sent } = setup({ subs: 1 });
    const engine = fakeEngine();
    const off = attachPushToEngine(engine as never, { notifier, store, log: { error: () => {} } });
    engine.emit(event('Archive', [msg('a1')]));
    engine.emit(event('INBOX', []));
    engine.emit(event('INBOX', [msg('i1', 'Real')], 3));
    await new Promise((r) => setTimeout(r, 10));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({ body: '3 new messages' });
    off();
    expect(engine.subscribed()).toBe(false);
  });
});

describe('loadVapid', () => {
  it('reads the old backend variables and is null without both keys', () => {
    expect(loadVapid({ VAPID_PUBLIC_KEY: 'pub' })).toBeNull();
    expect(loadVapid({ VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv' })).toEqual({
      publicKey: 'pub',
      privateKey: 'priv',
      subject: 'mailto:admin@plimail.local',
    });
    expect(
      loadVapid({ VAPID_PUBLIC_KEY: 'p', VAPID_PRIVATE_KEY: 'k', APP_URL: 'https://mail.example' })?.subject,
    ).toBe('https://mail.example');
    expect(
      loadVapid({
        VAPID_PUBLIC_KEY: 'p',
        VAPID_PRIVATE_KEY: 'k',
        APP_URL: 'https://x',
        VAPID_SUBJECT: 'mailto:a@b.c',
      })?.subject,
    ).toBe('mailto:a@b.c');
  });
});

describe('send failure logs', () => {
  it('name the push service host, never the endpoint path, which is the capability to push', async () => {
    const fields: Record<string, unknown>[] = [];
    const endpoint = 'https://push.example.org/push/SECRETrelaytoken0123456789abcdef';
    const notifier = createNewMailNotifier({
      store: {
        list: async () => [{ id: 1, endpoint, p256dh: 'k', auth: 'a' }],
        removeIds: async () => {},
        accountState: async () => ({ userId: 'u1', muted: false, enabled: true, folders: ['INBOX'] }),
        unreadCount: async () => 0,
      },
      send: async () => {
        throw Object.assign(new Error('boom'), { statusCode: 502 });
      },
      log: { warn: (o: unknown) => void fields.push(o as Record<string, unknown>), error: () => {} },
      browserRetry: { sleep: async () => {} },
    });
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    expect(fields[0]?.endpoint).toBe('https://push.example.org');
    expect(JSON.stringify(fields)).not.toContain('SECRET');
  });
});

describe('INV-23: mute is read fresh', () => {
  it('INV-23: a mute set between two alerts applies to the second, without a reconnect', async () => {
    const state = { muted: false };
    const sent: unknown[] = [];
    const notifier = createNewMailNotifier({
      store: {
        list: async () => [{ id: 1, endpoint: 'https://push.test/1', p256dh: 'k', auth: 'a' }],
        removeIds: async () => {},
        accountState: async () => ({ userId: 'u1', muted: state.muted, enabled: true, folders: ['INBOX'] }),
        unreadCount: async () => 1,
      },
      send: async (_t, body) => void sent.push(JSON.parse(String(body))),
      log: { warn: () => {}, error: () => {} },
      now: () => 1_000,
    });
    await notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    expect(sent).toHaveLength(1);
    state.muted = true;
    await notifier.notifyNewMail('u1', 'acc', [msg('m2')]);
    expect(sent).toHaveLength(1);
  });
});

describe('pushableOf', () => {
  const base = { messages: [msg('n1')], count: 4, alertMessages: [msg('a1')], alertCount: 3 };
  it('INBOX pushes the alerts, another folder its new unread mail', () => {
    expect(pushableOf({ folder: 'INBOX', ...base })).toEqual({ messages: base.alertMessages, count: 3 });
    expect(pushableOf({ folder: 'Work', ...base })).toEqual({ messages: base.messages, count: 4 });
  });
  it('is null with nothing to push', () => {
    expect(pushableOf({ folder: 'INBOX', ...base, alertMessages: [], alertCount: 0 })).toBeNull();
    expect(pushableOf({ folder: 'Work', ...base, messages: [], count: 0 })).toBeNull();
  });
});

describe('notification rules (notifyVips, mutedThreads, quietHours)', () => {
  const UTC_NOON = Date.parse('2026-12-04T12:00:00Z');
  function ruled(
    prefs: Record<string, unknown>,
    opts: {
      folders?: string[];
      at?: number;
      rulesFail?: boolean;
      specialUse?: Record<string, string>;
      specialUseFails?: boolean;
    } = {},
  ) {
    const sent: string[] = [];
    const appBodies: Record<string, unknown>[] = [];
    const logs: string[] = [];
    const store = {
      list: async () => [{ id: 1, endpoint: 'https://push.test/1', p256dh: 'k', auth: 'a' }],
      removeIds: async () => {},
      accountState: async () => ({
        userId: 'u1',
        muted: false,
        enabled: true,
        folders: opts.folders ?? ['INBOX'],
      }),
      unreadCount: async () => 2,
      notifyRules: async () => {
        if (opts.rulesFail) throw new Error('db down');
        return notifyRulesOf(prefs);
      },
      threadIds: async (ids: string[]) =>
        new Map(ids.map((id) => [id, { threadKey: `t-${id}`, threadId: `t-${id}`, messageId: `<${id}@x>` }])),
      folderSpecialUse: async (_accountId: string, path: string) => {
        if (opts.specialUseFails) throw new Error('db down');
        return opts.specialUse?.[path] ?? null;
      },
    };
    const notifier = createNewMailNotifier({
      store,
      devices: {
        any: async () => true,
        targets: async () => [
          { id: 'd1', endpoint: 'https://relay.test/d1', p256dh: 'k', auth: 'a', previews: false },
        ],
        removeIds: async () => {},
        touch: async () => {},
      },
      send: async (target, body) => {
        if (target.endpoint.startsWith('https://relay.test')) appBodies.push(JSON.parse(String(body)));
        else sent.push(JSON.parse(String(body)).messageId ?? `count:${JSON.parse(String(body)).count}`);
      },
      log: { warn: (_o: unknown, m?: string) => void logs.push(m ?? ''), error: () => {} },
      now: () => opts.at ?? UTC_NOON,
    });
    return { notifier, sent, appBodies, logs };
  }
  const from = (id: string, fromEmail: string) => ({ id, subject: 's', fromName: null, fromEmail });
  const quietNoon = { enabled: true, start: '11:00', end: '13:00', days: [5], timezone: 'UTC' };

  it('a muted thread pushes neither to browsers nor to the apps, even from an important sender', async () => {
    const s = ruled({ mutedThreads: [{ id: 't-m1', subject: 's' }], notifyVips: ['boss@example.org'] });
    await s.notifier.notifyNewMail('u1', 'acc', [from('m1', 'boss@example.org')]);
    expect(s.sent).toEqual([]);
    expect(s.appBodies).toEqual([]);
    await s.notifier.notifyNewMail('u1', 'acc', [from('m2', 'boss@example.org')]);
    expect(s.sent).toEqual(['m2']);
    expect(s.appBodies.map((b) => b.messageId)).toEqual(['m2']);
  });

  it('quiet hours silence browsers and apps, except for an important sender (Friday 12:00 UTC)', async () => {
    const s = ruled({ quietHours: quietNoon, notifyVips: ['Boss@Example.org'] });
    await s.notifier.notifyNewMail('u1', 'acc', [from('q1', 'ann@example.org')]);
    expect(s.sent).toEqual([]);
    expect(s.appBodies).toEqual([]);
    await s.notifier.notifyNewMail('u1', 'acc', [from('q2', 'BOSS@example.org')]);
    expect(s.sent).toEqual(['q2']);
    expect(s.appBodies).toHaveLength(1);
  });

  it('quiet hours on other days, or disabled, do not silence', async () => {
    const saturday = ruled({ quietHours: quietNoon }, { at: Date.parse('2026-12-05T12:00:00Z') });
    await saturday.notifier.notifyNewMail('u1', 'acc', [from('x1', 'ann@example.org')]);
    const off = ruled({ quietHours: { ...quietNoon, enabled: false } });
    await off.notifier.notifyNewMail('u1', 'acc', [from('x2', 'ann@example.org')]);
    expect([...saturday.sent, ...off.sent]).toEqual(['x1', 'x2']);
  });

  it('an important sender pushes from a folder the account does not notify about, nobody else does', async () => {
    const s = ruled({ notifyVips: ['boss@example.org'] }, { folders: ['INBOX'] });
    await s.notifier.notifyNewMail('u1', 'acc', [from('f1', 'ann@example.org')], 1, 'Work');
    await s.notifier.notifyNewMail('u1', 'acc', [from('f2', 'boss@example.org')], 1, 'Work');
    expect(s.sent).toEqual(['f2']);
    expect(s.appBodies.map((b) => b.folder)).toEqual(['Work']);
    expect(await s.notifier.select('u1', 'acc', [from('f3', 'ann@example.org')], 1, 'Work')).toBeNull();
  });

  it('a spoofed important sender in Junk or Trash never pushes, in INBOX during quiet hours it does', async () => {
    const specialUse = { Junk: '\\Junk', Trash: '\\Trash', Archive: '\\Archive' };
    const s = ruled({ quietHours: quietNoon, notifyVips: ['boss@example.org'] }, { specialUse });
    await s.notifier.notifyNewMail('u1', 'acc', [from('j1', 'boss@example.org')], 1, 'Junk');
    await s.notifier.notifyNewMail('u1', 'acc', [from('t1', 'boss@example.org')], 1, 'Trash');
    expect(s.sent).toEqual([]);
    expect(s.appBodies).toEqual([]);
    await s.notifier.notifyNewMail('u1', 'acc', [from('i1', 'boss@example.org')]);
    await s.notifier.notifyNewMail('u1', 'acc', [from('a1', 'boss@example.org')], 1, 'Archive');
    expect(s.sent).toEqual(['i1', 'a1']);
    // A notified Junk folder still pushes normally outside the quiet hours.
    const open = ruled(
      { notifyVips: ['boss@example.org'] },
      { specialUse, folders: ['INBOX', 'Junk'], at: Date.parse('2026-12-05T12:00:00Z') },
    );
    await open.notifier.notifyNewMail('u1', 'acc', [from('j2', 'ann@example.org')], 1, 'Junk');
    expect(open.sent).toEqual(['j2']);
  });

  it('an unreadable folder special use keeps the override in INBOX only', async () => {
    const s = ruled({ quietHours: quietNoon, notifyVips: ['boss@example.org'] }, { specialUseFails: true });
    await s.notifier.notifyNewMail('u1', 'acc', [from('w1', 'boss@example.org')], 1, 'Work');
    await s.notifier.notifyNewMail('u1', 'acc', [from('i2', 'boss@example.org')]);
    expect(s.sent).toEqual(['i2']);
    expect(s.logs).toContain('push: folder special use unavailable, no important-sender override');
  });

  it('pushes without the rules when they cannot be read, and says so', async () => {
    const s = ruled({ quietHours: quietNoon }, { rulesFail: true });
    await s.notifier.notifyNewMail('u1', 'acc', [from('e1', 'ann@example.org')]);
    expect(s.sent).toEqual(['e1']);
    expect(s.logs).toContain('push: notification rules unavailable, pushing without them');
  });
});

describe('an open page that shows the notifications itself', () => {
  it('gets the payload of the browsers, once per message, with or without subscriptions and VAPID keys', async () => {
    for (const over of [{ subs: 0 }, { subs: 1 }, { noKeys: true }]) {
      const t = setup({ live: true, ...over });
      await t.notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
      await t.notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
      expect(t.live).toHaveLength(1);
      expect(t.live[0]).toMatchObject({ title: 'Ann', body: 'Hello', messageId: 'm1', unreadCount: 7 });
      expect(t.sent).toHaveLength(over.subs ?? 0);
    }
  });

  it('carries the number of the app icon, mail and chat, as a browser push does', async () => {
    const t = setup({ live: true, subs: 0, chat: 5 });
    await t.notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    expect(t.live[0]).toMatchObject({ unreadCount: 7, badgeCount: 12 });
  });

  it('gets nothing for a muted or disabled account, or a folder that does not notify', async () => {
    for (const over of [{ muted: true }, { enabled: false }, { folders: ['Other'] }]) {
      const t = setup({ live: true, subs: 0, ...over });
      await t.notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
      expect(t.live).toEqual([]);
    }
  });
});

describe('where an account notifies', () => {
  const phone = {
    any: async () => true,
    targets: async () =>
      [
        {
          id: 'd1',
          platform: 'ios',
          endpoint: 'https://relay.test/d1',
          p256dh: 'k',
          auth: 'a',
          previews: false,
          xwing: null,
          features: [],
        },
      ] as never,
    removeIds: async () => {},
    touch: async () => {},
  };
  it.each([
    [undefined, ['https://push.test/1', 'https://relay.test/d1'], 1],
    ['all', ['https://push.test/1', 'https://relay.test/d1'], 1],
    ['computer', ['https://push.test/1'], 1],
    ['phone', ['https://relay.test/d1'], 0],
  ] as const)('%s', async (places, reached, open) => {
    const t = setup({ subs: 1, live: true, devices: phone, ...(places ? { places } : {}) });
    await t.notifier.notifyNewMail('u1', 'acc', [msg('m1')]);
    expect(t.sent.map((s) => s.target.endpoint).sort()).toEqual([...reached]);
    expect(t.live).toHaveLength(open);
  });
});
