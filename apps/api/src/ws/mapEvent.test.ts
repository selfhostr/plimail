import { type EngineEvent, WsServerEvent } from '@plimail/contract';
import { expect, it } from 'vitest';
import { engineEventToWs } from './mapEvent.ts';

const events: EngineEvent[] = [
  { type: 'sync_complete', accountId: 'a', folder: 'INBOX' },
  { type: 'flags_synced', accountId: 'a', folder: 'INBOX' },
  { type: 'folders_synced', accountId: 'a' },
  { type: 'new_messages', accountId: 'a', folder: 'INBOX', count: 3 },
  { type: 'folder_counts', accountId: 'a', folder: 'INBOX', total: 10, unread: 2 },
  { type: 'account_error', accountId: 'a', error: 'Connection refused' },
];

it.each(events)('maps $type to a frame the frontend accepts', (event) => {
  const frame = engineEventToWs(event);
  expect(frame?.type).toBe(event.type);
  expect(WsServerEvent.safeParse(frame).success).toBe(true);
});

it('drops the folder the frontend does not expect', () => {
  expect(engineEventToWs({ type: 'sync_complete', accountId: 'a', folder: 'INBOX' })).toEqual({
    type: 'sync_complete',
    accountId: 'a',
  });
});

it('raises no alert for new mail it cannot preview', () => {
  expect(engineEventToWs({ type: 'new_messages', accountId: 'a', folder: 'INBOX', count: 3 })).toMatchObject({
    count: 3,
    messages: [],
    alertCount: 0,
  });
});
