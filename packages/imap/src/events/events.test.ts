import { describe, expect, it } from 'vitest';
import { COUNT_REFRESH_EVENTS, countRefreshTarget, WS_EVENT_TYPES, ws } from './events.ts';

describe('ws events', () => {
  it('lists the 22 event types of the spec, once each', () => {
    expect(WS_EVENT_TYPES).toHaveLength(22);
    expect(new Set(WS_EVENT_TYPES).size).toBe(22);
  });

  it('keeps the field names the frontend reads', () => {
    expect(ws.existsHint('a', 7, 4)).toEqual({ type: 'exists_hint', accountId: 'a', delta: 3 });
    expect(ws.folderEmptied('a', 'Trash', true)).toEqual({
      type: 'folder_emptied',
      accountId: 'a',
      folder: 'Trash',
      ok: true,
    });
    expect(ws.accountError('a', 'boom', 'auth_failed')).toEqual({
      type: 'account_error',
      accountId: 'a',
      error: 'boom',
      code: 'auth_failed',
    });
    expect(ws.backfillProgress('a', 10, 50)).toEqual({
      type: 'backfill_progress',
      accountId: 'a',
      synced: 10,
      total: 50,
    });
    expect(ws.scheduledChanged('s1', 'sent')).toEqual({
      type: 'scheduled_changed',
      id: 's1',
      status: 'sent',
    });
    expect(ws.syncComplete(null)).toEqual({ type: 'sync_complete', accountId: null });
    expect(ws.messageFlags([{ id: 'm', is_read: true }])).toEqual({
      type: 'message_flags',
      changes: [{ id: 'm', is_read: true }],
    });
  });

  it('cuts new_messages previews to the last 5', () => {
    const mk = (n: number) => ({ id: `m${n}`, accountId: 'a', folder: 'INBOX' });
    const all = [1, 2, 3, 4, 5, 6, 7].map(mk);
    const ev = ws.newMessages({
      accountId: 'a',
      folder: 'INBOX',
      messages: all,
      count: 7,
      alertMessages: all,
      alertCount: 7,
    });
    if (ev.type !== 'new_messages') throw new Error('type');
    expect(ev.messages.map((m) => m.id)).toEqual(['m3', 'm4', 'm5', 'm6', 'm7']);
    expect(ev.alertMessages).toHaveLength(5);
    expect(ev.count).toBe(7);
  });

  it('asks for a count refresh only for the events of rule 81', () => {
    expect(COUNT_REFRESH_EVENTS).toHaveLength(6);
    expect(countRefreshTarget(ws.folderUpdated('a', 'Archive'))).toEqual({
      accountId: 'a',
      folder: 'Archive',
    });
    expect(countRefreshTarget(ws.flagsSynced('a'))).toEqual({ accountId: 'a', folder: null });
    expect(countRefreshTarget(ws.foldersSynced('a'))).toBeNull();
  });
});
