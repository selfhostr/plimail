import { ENGINE_EVENT_TYPES, type EngineEvent, WsServerEvent } from '@plimail/contract';
import { notifyRulesOf } from '@plimail/push';
import { describe, expect, it } from 'vitest';
import type { AccountRow } from '../accounts/store.ts';
import { engineEventToWs, muteAwareMapper } from './mapEvent.ts';

const preview = {
  id: 'm1',
  accountId: 'a',
  folder: 'INBOX',
  subject: 'Hi',
  fromName: 'Ann',
  fromEmail: 'ann@x',
};

const events: EngineEvent[] = [
  {
    type: 'new_messages',
    accountId: 'a',
    folder: 'INBOX',
    messages: [preview],
    count: 1,
    alertMessages: [preview],
    alertCount: 1,
  },
  { type: 'sync_complete', accountId: 'a' },
  { type: 'flags_synced', accountId: 'a' },
  { type: 'folders_synced', accountId: 'a' },
  { type: 'folder_counts', accountId: 'a' },
  { type: 'account_connected', accountId: 'a' },
  { type: 'account_error', accountId: 'a', error: 'Connection refused', code: 'connection' },
  { type: 'backfill_all_start', accountId: 'a' },
  { type: 'backfill_progress', accountId: 'a', synced: 10, total: 20 },
  { type: 'backfill_complete', accountId: 'a' },
  { type: 'backfill_all_complete', accountId: 'a' },
  { type: 'drafts_changed', accountId: 'a' },
];

it('covers every engine event type but exists_hint', () => {
  expect(new Set(events.map((e) => e.type))).toEqual(
    new Set(ENGINE_EVENT_TYPES.filter((t) => t !== 'exists_hint')),
  );
});

it.each(events)('forwards $type as is, as a frame the frontend accepts', (event) => {
  const frame = engineEventToWs(event);
  expect(frame).toBe(event);
  expect(WsServerEvent.safeParse(frame).success).toBe(true);
});

it('drops exists_hint, which the frontend ignores', () => {
  expect(engineEventToWs({ type: 'exists_hint', accountId: 'a', delta: 2 })).toBeNull();
});

describe('muteAwareMapper (INV-23)', () => {
  const newMessages = events.find((e) => e.type === 'new_messages') as EngineEvent;
  const store = (muted: boolean | null) => ({
    find: async (_userId: string, id: string) =>
      muted === null || id !== 'a' ? null : ({ notifications_muted: muted } as AccountRow),
  });

  it('keeps the alert of an unmuted account', async () => {
    expect(await muteAwareMapper(store(false))('u1', newMessages)).toBe(newMessages);
  });

  it('zeroes the alert of a muted account but keeps the list refresh', async () => {
    const frame = await muteAwareMapper(store(true))('u1', newMessages);
    expect(frame).toMatchObject({ type: 'new_messages', count: 1, alertCount: 0, alertMessages: [] });
    expect((frame as { messages: unknown[] }).messages).toHaveLength(1);
    expect(WsServerEvent.safeParse(frame).success).toBe(true);
  });

  it('alerts nothing for an account that is gone', async () => {
    expect(await muteAwareMapper(store(null))('u1', newMessages)).toMatchObject({ alertCount: 0 });
  });

  it('leaves other events alone', async () => {
    const e: EngineEvent = { type: 'sync_complete', accountId: 'a' };
    expect(await muteAwareMapper(store(true))('u1', e)).toBe(e);
    expect(
      await muteAwareMapper(store(true))('u1', { type: 'exists_hint', accountId: 'a', delta: 1 }),
    ).toBeNull();
  });
});

describe('muteAwareMapper with muted threads', () => {
  const p2 = { ...preview, id: 'm2' };
  const frame: EngineEvent = {
    type: 'new_messages',
    accountId: 'a',
    folder: 'INBOX',
    messages: [preview, p2],
    count: 2,
    alertMessages: [preview, p2],
    alertCount: 3,
  };
  const accounts = { find: async () => ({ notifications_muted: false }) as AccountRow };
  const rules = (muted: string[], fail = false) => ({
    notifyRules: async () => {
      if (fail) throw new Error('db down');
      return notifyRulesOf({
        mutedThreads: muted.map((id) => ({ id, subject: '' })),
        quietHours: {
          enabled: true,
          start: '00:00',
          end: '23:59',
          days: [0, 1, 2, 3, 4, 5, 6],
          timezone: 'UTC',
        },
      });
    },
    threadIds: async (ids: string[]) =>
      new Map(ids.map((id) => [id, { threadKey: `t-${id}`, threadId: null, messageId: null }])),
  });

  it('takes a muted thread out of the alerts and keeps the list refresh', async () => {
    const out = await muteAwareMapper(accounts, rules(['t-m1']))('u1', frame);
    expect(out).toMatchObject({ count: 2, alertCount: 2, alertMessages: [p2] });
    expect((out as { messages: unknown[] }).messages).toHaveLength(2);
    expect(WsServerEvent.safeParse(out).success).toBe(true);
  });

  it('zeroes the alert when every alert is muted', async () => {
    const out = await muteAwareMapper(accounts, rules(['t-m1', 't-m2']))('u1', frame);
    expect(out).toMatchObject({ alertCount: 0, alertMessages: [], count: 2 });
  });

  it('quiet hours never touch the WebSocket alerts, and a read error keeps them', async () => {
    expect(await muteAwareMapper(accounts, rules([]))('u1', frame)).toBe(frame);
    expect(await muteAwareMapper(accounts, rules(['t-m1'], true))('u1', frame)).toBe(frame);
  });
});
