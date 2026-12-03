import { describe, expect, it } from 'vitest';
import { notificationsRoutes } from './notifications.ts';

const [list, markRead] = notificationsRoutes;

describe('notifications contract', () => {
  it('has unique ids and a session', () => {
    expect(new Set(notificationsRoutes.map((r) => r.id)).size).toBe(notificationsRoutes.length);
    for (const r of notificationsRoutes) expect(r.auth).toBe('session');
  });

  it('accepts a rule failure in the list', () => {
    const body = {
      notifications: [
        {
          id: '5b0d3c3e-2f43-4f6b-9a8e-0c1d2e3f4a5b',
          kind: 'rule_failed',
          at: '2026-12-02T18:30:00.000Z',
          title: 'Receipts',
          detail: 'The folder "Receipts" could not take the message.',
          accountId: '6f1c1b1e-0f3a-4c55-9c41-3d1c4f4f2a10',
          ref: '0b2d6a8e-7e43-4f0b-a1f4-9a3b8d6c1e22',
          read: false,
        },
      ],
      unread: 1,
    };
    expect(list?.responses[200]?.safeParse(body).success).toBe(true);
  });

  it('takes ids or all, nothing else', () => {
    const body = markRead?.body;
    expect(body?.safeParse({ ids: ['a'] }).success).toBe(true);
    expect(body?.safeParse({ all: true }).success).toBe(true);
    expect(body?.safeParse({ ids: [] }).success).toBe(false);
    expect(body?.safeParse({ all: false }).success).toBe(false);
  });
});
