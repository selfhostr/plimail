import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SyncChangesBody, SyncChangesQuery, SyncCursor, SyncStatusBody, syncRoutes } from './sync.ts';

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

  it('accepts a page of changes and a reset', () => {
    const message = {
      id: '9b2f6c1e-3d4a-4b5c-8d6e-7f8091a2b3c4',
      uid: '412',
      folder: 'INBOX',
      message_id: '<abc@example.org>',
      subject: 'Lunch',
      from_name: 'Ann',
      from_email: 'ann@example.org',
      to_addresses: [{ name: '', email: 'me@example.org' }],
      cc_addresses: [],
      reply_to: [],
      in_reply_to: null,
      thread_references: null,
      date: '2026-12-02T18:20:00.000Z',
      snippet: 'Shall we?',
      is_read: false,
      is_starred: false,
      has_attachments: false,
      account_id: '6f1c1b1e-0f3a-4c55-9c41-3d1c4f4f2a10',
      account_name: 'Work',
      account_email: 'me@example.org',
      account_color: '#6366f1',
      delivery_addresses: null,
      category: null,
      list_unsubscribe: null,
      list_unsubscribe_post: null,
      is_bulk: null,
      reaction_emoji: null,
      has_contact_photo: false,
      thread_id: '9b2f6c1e-3d4a-4b5c-8d6e-7f8091a2b3c4',
    };
    const page = {
      reset: false,
      cursor: 'v1.461051.18',
      hasMore: true,
      pending: false,
      changes: [
        { kind: 'message', op: 'upsert', id: message.id, seq: '17', payload: message },
        { kind: 'message', op: 'delete', id: '0b2d6a8e-7e43-4f0b-a1f4-9a3b8d6c1e22', seq: '18' },
      ],
    };
    expect(SyncChangesBody.safeParse(page).success).toBe(true);
    expect(
      SyncChangesBody.safeParse({
        reset: true,
        cursor: 'v1.5.0',
        hasMore: false,
        pending: false,
        changes: [],
      }).success,
    ).toBe(true);
    // an upsert carries the payload of its kind
    const wrong = {
      ...page,
      changes: [{ kind: 'folder', op: 'upsert', id: message.id, seq: '1', payload: message }],
    };
    expect(SyncChangesBody.safeParse(wrong).success).toBe(false);
    expect(SyncCursor.safeParse('v1.1.2').success).toBe(true);
    expect(SyncCursor.safeParse('1.2').success).toBe(false);
    expect(SyncChangesQuery.safeParse({ cursor: 'v1.1.2', limit: '50' }).success).toBe(true);
    expect(SyncChangesQuery.safeParse({ limit: 'many' }).success).toBe(false);
  });

  it('keeps the public model names of the generated clients (no `*Output` copy of a reused schema)', () => {
    const doc = JSON.parse(readFileSync(new URL('../../openapi.json', import.meta.url), 'utf8')) as {
      components: { schemas: Record<string, unknown> };
    };
    const names = Object.keys(doc.components.schemas);
    expect(names.filter((n) => n.endsWith('Output'))).toEqual([]);
    expect(names).toContain('AccountWithAliases');
    expect(names).toContain('SyncAccount');
  });
});
