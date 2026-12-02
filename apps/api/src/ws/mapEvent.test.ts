import { ENGINE_EVENT_TYPES, type EngineEvent, WsServerEvent } from '@plimail/contract';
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
