import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { WsEventsNotSentInV1, WsServerEvent, type WsServerEventType } from './ws.ts';
import { WsClientMessage } from './wsClient.ts';

const spec = readFileSync(new URL('../../../specs/ws.md', import.meta.url), 'utf8');

const ACCOUNT = '3f1c2b7e-8a4d-4c55-9e0a-1b2c3d4e5f60';
const MESSAGE = '9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

// Payloads as the old backend sent them (see the Source lines of specs/ws.md).
const preview = {
  id: MESSAGE,
  accountId: ACCOUNT,
  folder: 'INBOX',
  uid: 4321,
  messageId: '<abc@example.com>',
  subject: 'Réunion de lundi',
  fromName: 'Alice',
  fromEmail: 'alice@example.com',
  to: [{ name: '', email: 'me@example.com' }],
  date: '2026-11-30T08:15:00.000Z',
  isRead: false,
  isStarred: false,
  hasAttachments: false,
  flags: [],
};

const examples: Record<WsServerEventType, unknown[]> = {
  connected: [{ type: 'connected' }],
  pong: [{ type: 'pong' }],
  new_messages: [
    {
      type: 'new_messages',
      accountId: ACCOUNT,
      folder: 'INBOX',
      messages: [preview],
      count: 1,
      alertMessages: [preview],
      alertCount: 1,
    },
    // A muted account: listed, not alerted.
    {
      type: 'new_messages',
      accountId: ACCOUNT,
      folder: 'INBOX',
      messages: [preview],
      count: 7,
      alertMessages: [],
      alertCount: 0,
    },
  ],
  exists_hint: [{ type: 'exists_hint', accountId: ACCOUNT, delta: 2 }],
  folder_counts: [{ type: 'folder_counts', accountId: ACCOUNT }],
  accounts_changed: [{ type: 'accounts_changed', kind: 'mail' }],
  account_connected: [{ type: 'account_connected', accountId: ACCOUNT }],
  account_error: [
    { type: 'account_error', accountId: ACCOUNT, error: 'Authentication failed.', code: 'auth_failed' },
    { type: 'account_error', accountId: ACCOUNT, error: 'connect ETIMEDOUT', code: 'connection' },
  ],
  folders_synced: [{ type: 'folders_synced', accountId: ACCOUNT }],
  sync_complete: [
    { type: 'sync_complete', accountId: ACCOUNT },
    { type: 'sync_complete', accountId: null },
  ],
  flags_synced: [{ type: 'flags_synced', accountId: ACCOUNT }],
  message_flags: [
    { type: 'message_flags', accountId: ACCOUNT, changes: [{ id: MESSAGE, is_read: true }] },
    { type: 'message_flags', changes: [{ id: MESSAGE, is_starred: false }] },
  ],
  folder_updated: [{ type: 'folder_updated', folder: 'Archive', accountId: ACCOUNT }],
  folder_emptied: [{ type: 'folder_emptied', accountId: ACCOUNT, folder: 'Trash', ok: false }],
  drafts_changed: [{ type: 'drafts_changed', accountId: ACCOUNT }],
  snooze_wakeup: [{ type: 'snooze_wakeup', accountId: ACCOUNT }],
  scheduled_changed: [
    { type: 'scheduled_changed', id: MESSAGE, status: 'sent' },
    { type: 'scheduled_changed', id: MESSAGE, status: 'deleted' },
  ],
  backfill_all_start: [{ type: 'backfill_all_start', accountId: ACCOUNT }],
  backfill_progress: [{ type: 'backfill_progress', accountId: ACCOUNT, synced: 1200, total: 5000 }],
  backfill_complete: [{ type: 'backfill_complete', accountId: ACCOUNT }],
  backfill_all_complete: [{ type: 'backfill_all_complete', accountId: ACCOUNT }],
  mail_import_progress: [
    {
      type: 'mail_import_progress',
      importId: 'imp-1',
      accountId: ACCOUNT,
      folder: 'INBOX',
      imported: 10,
      duplicates: 1,
      failed: 0,
      processed: 11,
      bytesRead: 52000,
      totalBytes: null,
      done: true,
    },
  ],
  rules_run_complete: [
    { type: 'rules_run_complete', ok: true, processed: 120, matched: 4 },
    { type: 'rules_run_complete', ok: false },
  ],
  secure_message_reply: [{ type: 'secure_message_reply', id: MESSAGE }],
  notification: [
    { type: 'notification', id: '5b0d3c3e-2f43-4f6b-9a8e-0c1d2e3f4a5b', kind: 'rule_failed' },
    { type: 'notification', id: '5b0d3c3e-2f43-4f6b-9a8e-0c1d2e3f4a5b', kind: 'new_sign_in' },
  ],
  qr_pairing: [{ type: 'qr_pairing', id: 'q8Jt0b0qJ3d2rWl3m3Hc2yQx0n0Pp1Kk9sVb7cXy5zA', status: 'claimed' }],
  chat: [
    {
      type: 'chat',
      kind: 'message',
      conversationId: '6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
      message: {
        id: '7a1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
        seq: '42',
        conversationId: '6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
        authorId: null,
        authorName: 'Monitoring',
        webhookId: '8b1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
        webhook: true,
        text: 'Disk at 91 %',
        card: { title: 'dev', status: 'warn', fields: [{ label: 'Host', value: 'dev' }] },
        mentions: [],
        createdAt: '2026-12-17T10:00:00.000Z',
        attachments: [
          {
            id: '9c1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
            filename: 'party.gif',
            contentType: 'image/gif',
            size: 48213,
            width: 320,
            height: 240,
            inline: true,
            url: '/api/chat/conversations/6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f/attachments/9c1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
          },
        ],
        reactions: [],
        gifs: [],
      },
    },
    {
      type: 'chat',
      kind: 'reaction',
      conversationId: '6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
      messageId: '7a1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
      reactions: [{ emoji: '\u{1F44D}', count: 2, me: true }],
    },
    {
      type: 'chat',
      kind: 'reaction',
      conversationId: '6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
      messageId: '7a1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
      reactions: [
        {
          emoji: '\u{1F44D}',
          count: 2,
          me: true,
          users: [
            { userId: '6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f', name: 'Claire' },
            { userId: '5f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f', name: 'Julien' },
          ],
        },
      ],
    },
    {
      type: 'chat',
      kind: 'edit',
      conversationId: '6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
      message: {
        id: '7a1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
        seq: '42',
        conversationId: '6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
        authorId: '6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
        authorName: 'Claire',
        webhookId: null,
        webhook: false,
        text: 'Fixed typo',
        card: null,
        mentions: [],
        createdAt: '2026-12-17T10:00:00.000Z',
        attachments: [],
        reactions: [],
        gifs: [],
        editedAt: '2026-12-17T10:05:00.000Z',
        deletedAt: null,
      },
    },
    {
      type: 'chat',
      kind: 'delete',
      conversationId: '6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
      messageId: '7a1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
      seq: '42',
      message: {
        id: '7a1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
        seq: '42',
        conversationId: '6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
        authorId: '6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
        authorName: 'Claire',
        webhookId: null,
        webhook: false,
        text: '',
        card: null,
        mentions: [],
        createdAt: '2026-12-17T10:00:00.000Z',
        attachments: [],
        reactions: [],
        gifs: [],
        editedAt: '2026-12-17T10:05:00.000Z',
        deletedAt: '2026-12-17T10:06:00.000Z',
      },
    },
    { type: 'chat', kind: 'read', conversationId: '6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f', seq: '42' },
    { type: 'chat', kind: 'conversations' },
    { type: 'chat', kind: 'profile', userId: '6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f' },
    {
      type: 'chat',
      kind: 'presence',
      presence: { userId: '6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f', status: 'dnd', source: 'calendar' },
    },
  ],
  push: [
    {
      type: 'push',
      id: 'p1',
      payload: { title: 'Ann', body: 'Lunch?', url: '/?m=m1', messageId: 'm1', count: 1 },
    },
    {
      type: 'push',
      id: 'p2',
      payload: { kind: 'chat_message', title: 'support', key: 'chat:c1', mention: true },
    },
  ],
  chat_typing: [
    {
      type: 'chat_typing',
      conversationId: '6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
      parentId: null,
      userId: '7a1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
      name: 'Claire',
    },
  ],
  calendar_reminder: [
    {
      type: 'calendar_reminder',
      key: '7d1f3c2a-4b5e-4f60-8a9b-0c1d2e3f4a5b||29956380',
      eventId: '7d1f3c2a-4b5e-4f60-8a9b-0c1d2e3f4a5b',
      recurrenceId: null,
      summary: 'Standup',
      location: 'Room 4',
      allDay: false,
      start: '2026-12-17T09:00:00.000Z',
      end: '2026-12-17T09:30:00.000Z',
      at: '2026-12-17T08:00:00.000Z',
      url: '/calendar?view=day&week=2026-12-17&open=7d1f3c2a-4b5e-4f60-8a9b-0c1d2e3f4a5b',
    },
    {
      type: 'calendar_reminder',
      key: 'e||1',
      eventId: 'e',
      recurrenceId: '20261224',
      summary: '',
      location: null,
      allDay: true,
      start: '2026-12-24',
      end: '2026-12-25',
      at: '2026-12-24T08:00:00.000Z',
      url: '/calendar?view=day&week=2026-12-24&open=e',
    },
  ],
};

describe('WsServerEvent', () => {
  for (const [type, payloads] of Object.entries(examples)) {
    it(`accepts real ${type} payloads`, () => {
      for (const payload of payloads) expect(WsServerEvent.parse(payload)).toMatchObject({ type });
    });

    it(`documents ${type} in specs/ws.md`, () => {
      expect(spec).toContain(`\n### ${type}\n`);
    });
  }

  it('has an example for every event of the union', () => {
    const types = WsServerEvent.options.map((o) => o.shape.type.value).sort();
    expect(Object.keys(examples).sort()).toEqual(types);
  });

  it('rejects an unknown type and a missing field', () => {
    expect(WsServerEvent.safeParse({ type: 'nope' }).success).toBe(false);
    expect(WsServerEvent.safeParse({ type: 'account_error', accountId: ACCOUNT, error: 'x' }).success).toBe(
      false,
    );
    expect(WsServerEvent.safeParse({ type: 'folder_updated', accountId: ACCOUNT }).success).toBe(false);
  });

  it('caps the previews of new_messages at five', () => {
    const six = Array.from({ length: 6 }, () => preview);
    const payload = { ...(examples.new_messages[0] as object), messages: six };
    expect(WsServerEvent.safeParse(payload).success).toBe(false);
  });

  it('lists only known events as not sent in V1', () => {
    for (const type of WsEventsNotSentInV1) expect(examples[type]).toBeDefined();
  });

  it('does not list events the backend sends', () => {
    expect(WsEventsNotSentInV1).not.toContain('rules_run_complete');
    expect(WsEventsNotSentInV1).toEqual(['mail_import_progress', 'secure_message_reply']);
  });
});

describe('WsClientMessage', () => {
  it('accepts the ping the frontend sends', () => {
    expect(WsClientMessage.parse(JSON.parse('{"type":"ping"}'))).toEqual({ type: 'ping' });
  });

  it('accepts the activity of a page, with or without a conversation on screen', () => {
    expect(WsClientMessage.parse({ type: 'activity', visible: true, conversationId: 'c1' })).toEqual({
      type: 'activity',
      visible: true,
      conversationId: 'c1',
    });
    expect(WsClientMessage.parse({ type: 'activity', visible: false })).toEqual({
      type: 'activity',
      visible: false,
    });
    expect(WsClientMessage.safeParse({ type: 'activity', visible: true, conversationId: null }).success).toBe(
      true,
    );
  });

  it('lets a page say that it shows the notifications itself', () => {
    expect(WsClientMessage.parse({ type: 'activity', visible: false, notify: true })).toEqual({
      type: 'activity',
      visible: false,
      notify: true,
    });
  });

  it('rejects an activity without visible or with a too long conversation id', () => {
    expect(WsClientMessage.safeParse({ type: 'activity' }).success).toBe(false);
    expect(
      WsClientMessage.safeParse({ type: 'activity', visible: true, conversationId: 'x'.repeat(65) }).success,
    ).toBe(false);
  });

  it('rejects anything else, which the server ignores', () => {
    const id = '6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f';
    expect(WsClientMessage.safeParse({ type: 'typing', conversationId: id }).success).toBe(true);
    expect(WsClientMessage.safeParse({ type: 'typing', conversationId: id, parentId: id }).success).toBe(
      true,
    );
    expect(WsClientMessage.safeParse({ type: 'typing', conversationId: 'c1' }).success).toBe(false);
    expect(WsClientMessage.safeParse({ type: 'subscribe' }).success).toBe(false);
  });
});
