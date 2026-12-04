import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SyncChangesBody, SyncChangesQuery, SyncCursor, SyncStatusBody, syncRoutes } from './sync.ts';

/** v2 cursors as the server issues them (sealed positions). */
const C1 = 'v2.q0Zp3HcL8xYt2bVn5mRk1wQe7uIo9aSd';
const C2 = 'v2.Zx8cV7bN6mQ5wE4rT3yU2iO1pA0sD9fG';
const C3 = 'v2.Hj-kL_zX1cV2bN3mQ4wE5rT6yU7iO8pA';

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
    const calendar = {
      id: '1d0c8a51-6f0e-4f5b-9d1b-2a3c4d5e6f70',
      accountId: '2e1d9b62-7a1f-4a6c-8e2c-3b4d5e6f7081',
      accountName: 'Nextcloud',
      name: 'Home',
      serverName: 'Home',
      displayName: null,
      ignored: false,
      color: '#112233',
      visible: true,
      readOnly: false,
    };
    const event = {
      id: '3f2eac73-8b2a-4b7d-9f3d-4c5e6f708192',
      calendarId: calendar.id,
      uid: 'ev-1@example.org',
      etag: '"e1"',
      ical: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n',
      rangeStart: '2026-12-10T09:00:00.000Z',
      rangeEnd: null,
    };
    const book = {
      id: '4a3fbd84-9c3b-4c8e-a04e-5d6f708192a3',
      accountId: '5b40ce95-ad4c-4d9f-b15f-6e708192a3b4',
      accountName: 'Cards',
      name: 'Friends',
      description: null,
      readOnly: false,
      contactCount: 1,
      lastError: null,
    };
    const card = {
      id: '6c51dfa6-be5d-4ea0-826a-7f8192a3b4c5',
      bookId: book.id,
      uid: 'card-1',
      etag: '"c1"',
      formattedName: 'Ann',
      name: null,
      emails: [{ value: 'ann@example.org', types: ['work'], pref: true }],
      phones: [],
      organization: null,
      categories: [],
      hasPhoto: false,
    };
    const own = {
      id: '7d62e0b7-cf6e-4fb1-937b-8192a3b4c5d6',
      uid: 'u-1',
      display_name: 'Bob',
      first_name: null,
      last_name: null,
      primary_email: 'bob@example.org',
      emails: [{ value: 'bob@example.org' }],
      phones: [],
      organization: null,
      notes: null,
      is_auto: true,
      send_count: 2,
      last_sent: '2026-12-01T10:00:00.000Z',
      etag: 'e',
      created_at: '2026-11-01T10:00:00.000Z',
      updated_at: '2026-12-01T10:00:00.000Z',
      has_contact_photo: false,
    };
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
      cursor: C3,
      hasMore: true,
      pending: false,
      changes: [
        { kind: 'message', op: 'upsert', id: message.id, seq: C1, payload: message },
        { kind: 'message', op: 'delete', id: '0b2d6a8e-7e43-4f0b-a1f4-9a3b8d6c1e22', seq: C2 },
        { kind: 'calendar', op: 'upsert', id: calendar.id, seq: C2, payload: calendar },
        { kind: 'event', op: 'upsert', id: event.id, seq: C2, payload: event },
        { kind: 'addressBook', op: 'upsert', id: book.id, seq: C2, payload: book },
        { kind: 'contact', op: 'upsert', id: card.id, seq: C2, payload: card },
        { kind: 'contact', op: 'upsert', id: own.id, seq: C2, payload: own },
        { kind: 'event', op: 'delete', id: event.id, seq: C3 },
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
      changes: [{ kind: 'folder', op: 'upsert', id: message.id, seq: C1, payload: message }],
    };
    expect(SyncChangesBody.safeParse(wrong).success).toBe(false);
    expect(SyncChangesBody.safeParse({ ...page, changes: [{ ...page.changes[0], seq: '17' }] }).success).toBe(
      false,
    );
    expect(SyncCursor.safeParse('v1.1.2').success).toBe(true);
    expect(SyncCursor.safeParse(C1).success).toBe(true);
    expect(SyncCursor.safeParse(`${C1}x`).success).toBe(false);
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
