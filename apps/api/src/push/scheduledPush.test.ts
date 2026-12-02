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

function setup(
  env: NodeJS.ProcessEnv = {},
  state: { muted?: boolean; enabled?: boolean; userId?: string } = {},
) {
  const sent: { endpoint: string; body: string }[] = [];
  const removed: number[][] = [];
  const warns: unknown[] = [];
  const store = {
    list: async () => [
      { id: 1, endpoint: 'https://push.test/1', p256dh: 'k', auth: 'a' },
      { id: 2, endpoint: 'https://push.test/2', p256dh: 'k', auth: 'a' },
    ],
    removeIds: async (ids: number[]) => void removed.push(ids),
    accountState: async () => ({ userId: 'u1', muted: false, enabled: true, ...state }),
  };
  const make = (fail?: number) =>
    scheduledPush({
      store,
      env,
      log: { warn: (o: unknown) => void warns.push(o), error: () => {} },
      send: async (t, body) => {
        if (fail && t.endpoint.endsWith('/2')) throw Object.assign(new Error('x'), { statusCode: fail });
        sent.push({ endpoint: t.endpoint, body });
      },
    });
  return { sent, removed, warns, push: make(), make };
}

describe('scheduledPush', () => {
  it('sends the payload as given to every device', async () => {
    const t = setup();
    await t.push('u1', payload, 'acc');
    expect(t.sent.map((s) => s.endpoint)).toEqual(['https://push.test/1', 'https://push.test/2']);
    expect(JSON.parse(t.sent[0]?.body ?? '')).toEqual(payload);
  });

  it('sends nothing while PUSH_DISABLED or IMAP_READ_ONLY is set', async () => {
    for (const env of [{ PUSH_DISABLED: '1' }, { IMAP_READ_ONLY: 'true' }]) {
      const t = setup(env);
      await t.push('u1', payload, 'acc');
      expect(t.sent).toEqual([]);
    }
  });

  it('sends nothing without VAPID keys', async () => {
    const t = setup();
    const push = scheduledPush({
      store: { list: async () => [], removeIds: async () => {}, accountState: async () => null },
      send: null,
      log: { warn() {}, error() {} },
    });
    await push('u1', payload, 'acc');
    expect(t.sent).toEqual([]);
  });

  it('respects a muted or disabled account, and a foreign one', async () => {
    for (const state of [{ muted: true }, { enabled: false }, { userId: 'other' }]) {
      const t = setup({}, state);
      await t.push('u1', payload, 'acc');
      expect(t.sent).toEqual([]);
    }
  });

  it('prunes expired subscriptions and never throws on a failing device', async () => {
    const t = setup();
    await t.make(410)('u1', payload, 'acc');
    expect(t.sent).toHaveLength(1);
    expect(t.removed).toEqual([[2]]);
    const u = setup();
    await u.make(500)('u1', payload, 'acc');
    expect(u.removed).toEqual([]);
    expect(u.warns).toHaveLength(1);
  });
});
