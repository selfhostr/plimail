import { describe, expect, it } from 'vitest';
import { SyncStatusBody, syncRoutes } from './sync.ts';

describe('sync contract', () => {
  it('has unique ids and a session', () => {
    expect(new Set(syncRoutes.map((r) => r.id)).size).toBe(syncRoutes.length);
    for (const r of syncRoutes) expect(r.auth).toBe('session');
  });

  it('accepts a polled account with an error and a disabled one', () => {
    const body = {
      accounts: [
        {
          accountId: '6f1c1b1e-0f3a-4c55-9c41-3d1c4f4f2a10',
          state: 'polling',
          mode: 'poll',
          connected: true,
          idling: false,
          pollIntervalSec: 60,
          lastSyncAt: '2026-12-02T18:20:00.000Z',
          cooldownUntil: null,
          recentErrors: [
            { at: '2026-12-02T18:10:00.000Z', code: 'connection', error: 'Connection timed out' },
          ],
          folders: [
            {
              path: 'INBOX',
              lastSyncAt: '2026-12-02T18:20:00.000Z',
              lastMembershipCheckAt: '2026-12-02T18:05:00.000Z',
              synced: true,
            },
          ],
        },
        {
          accountId: '0b2d6a8e-7e43-4f0b-a1f4-9a3b8d6c1e22',
          state: 'stopped',
          mode: null,
          connected: false,
          idling: false,
          pollIntervalSec: null,
          lastSyncAt: null,
          cooldownUntil: null,
          recentErrors: [],
          folders: [],
        },
      ],
    };
    expect(SyncStatusBody.safeParse(body).success).toBe(true);
    expect(SyncStatusBody.safeParse({ accounts: [{ ...body.accounts[0], state: 'odd' }] }).success).toBe(
      false,
    );
  });
});
