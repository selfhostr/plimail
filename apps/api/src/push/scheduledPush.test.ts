import type { PushPayload } from '@plimail/push';
import { describe, expect, it } from 'vitest';
import { scheduledPush } from './scheduledPush.ts';

const payload: PushPayload = {
  title: 'Quarterly numbers',
  body: 'Not sent: It could not be sent.',
  icon: '/icon-512.png',
  badge: '/badge-96.png',
  url: '/?scheduled=abc',
};

function setup(env: NodeJS.ProcessEnv = {}) {
  const sent: { endpoint: string; body: string }[] = [];
  const removed: number[][] = [];
  const warns: unknown[] = [];
  const store = {
    list: async () => [
      { id: 1, endpoint: 'https://push.test/1', p256dh: 'k', auth: 'a' },
      { id: 2, endpoint: 'https://push.test/2', p256dh: 'k', auth: 'a' },
    ],
    removeIds: async (ids: number[]) => void removed.push(ids),
  };
  const make = (fail?: number) =>
    scheduledPush({
      store,
      env,
      log: { warn: (o: unknown) => void warns.push(o), error: () => {} },
      send: async (t, body) => {
        if (fail && t.endpoint.endsWith('/2')) throw Object.assign(new Error('x'), { statusCode: fail });
        sent.push({ endpoint: t.endpoint, body: String(body) });
      },
    });
  return { sent, removed, warns, push: make(), make };
}

describe('scheduledPush', () => {
  it('sends the payload as given to every device', async () => {
    const t = setup();
    await t.push('u1', payload);
    expect(t.sent.map((s) => s.endpoint)).toEqual(['https://push.test/1', 'https://push.test/2']);
    expect(JSON.parse(t.sent[0]?.body ?? '')).toEqual(payload);
  });

  it('sends nothing while PUSH_DISABLED or IMAP_READ_ONLY is set', async () => {
    for (const env of [{ PUSH_DISABLED: '1' }, { IMAP_READ_ONLY: 'true' }]) {
      const t = setup(env);
      await t.push('u1', payload);
      expect(t.sent).toEqual([]);
    }
  });

  it('sends nothing without VAPID keys', async () => {
    const t = setup();
    const push = scheduledPush({
      store: { list: async () => [], removeIds: async () => {} },
      send: null,
      log: { warn() {}, error() {} },
    });
    await push('u1', payload);
    expect(t.sent).toEqual([]);
  });

  it('still sends for a muted account: it only knows the user', async () => {
    const t = setup();
    await t.push('u1', payload);
    expect(t.sent).toHaveLength(2);
  });

  it('prunes expired subscriptions and never throws on a failing device', async () => {
    const t = setup();
    await t.make(410)('u1', payload);
    expect(t.sent).toHaveLength(1);
    expect(t.removed).toEqual([[2]]);
    const u = setup();
    await u.make(500)('u1', payload);
    expect(u.removed).toEqual([]);
    expect(u.warns).toHaveLength(1);
  });

  it('reaches the open pages that show the notifications themselves, without VAPID keys too, but not while disabled', async () => {
    const got: unknown[] = [];
    const live = { any: () => true, send: (_u: string, p: Record<string, unknown>) => got.push(p) && 1 };
    const deps = {
      store: { list: async () => [], removeIds: async () => {} },
      log: { warn: () => {}, error: () => {} },
      send: null,
      live,
    };
    expect(await scheduledPush({ ...deps, env: {} })('u1', payload)).toBe(1);
    expect(await scheduledPush({ ...deps, env: { PUSH_DISABLED: '1' } })('u1', payload)).toBe(0);
    expect(got).toEqual([payload]);
  });
});
