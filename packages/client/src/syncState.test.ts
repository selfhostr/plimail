import { WsServerEvent } from '@plimail/contract';
import { describe, expect, it, vi } from 'vitest';
import {
  type BackfillProgress,
  createSyncStore,
  initialSyncState,
  RECONNECTING_AFTER_MS,
  reconnectingIn,
  reduceSync,
  type SyncState,
  withStatus,
} from './syncState.ts';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const ev = (e: Record<string, unknown>) => WsServerEvent.parse(e);

type Backfill = Record<string, BackfillProgress>;

describe('reduceSync', () => {
  it.each<{ name: string; before: Backfill; event: Record<string, unknown>; after: Backfill }>([
    {
      name: 'backfill_all_start starts at 0 of unknown',
      before: {},
      event: { type: 'backfill_all_start', accountId: A },
      after: { [A]: { synced: 0, total: null } },
    },
    {
      name: 'backfill_progress sets the numbers',
      before: { [A]: { synced: 0, total: null } },
      event: { type: 'backfill_progress', accountId: A, synced: 400, total: 1000 },
      after: { [A]: { synced: 400, total: 1000 } },
    },
    {
      name: 'backfill_complete (one folder) keeps the account in progress',
      before: { [A]: { synced: 400, total: 1000 } },
      event: { type: 'backfill_complete', accountId: A },
      after: { [A]: { synced: 400, total: 1000 } },
    },
    {
      name: 'backfill_all_complete clears that account only',
      before: { [A]: { synced: 1000, total: 1000 }, [B]: { synced: 1, total: 9 } },
      event: { type: 'backfill_all_complete', accountId: A },
      after: { [B]: { synced: 1, total: 9 } },
    },
    {
      name: 'other events change nothing',
      before: { [A]: { synced: 1, total: 2 } },
      event: { type: 'sync_complete', accountId: A },
      after: { [A]: { synced: 1, total: 2 } },
    },
  ])('$name', ({ before, event, after }) => {
    const state: SyncState = { ...initialSyncState, backfill: before };
    expect(reduceSync(state, ev(event)).backfill).toEqual(after);
  });

  it('forgets backfill progress after a cut: the end of a backfill may have been missed', () => {
    const store = createSyncStore();
    store.setStatus('connecting', 0);
    store.setStatus('open', 10);
    store.dispatch(ev({ type: 'connected' }));
    store.dispatch(ev({ type: 'backfill_all_start', accountId: A }));
    store.dispatch(ev({ type: 'backfill_progress', accountId: A, synced: 400, total: 1000 }));
    store.dispatch(ev({ type: 'connected' })); // a duplicate while live changes nothing
    expect(store.getSnapshot().backfill).toEqual({ [A]: { synced: 400, total: 1000 } });

    store.setStatus('reconnecting', 20); // backfill_all_complete is sent now, and lost
    store.setStatus('open', 30);
    store.dispatch(ev({ type: 'connected' }));
    expect(store.getSnapshot().backfill).toEqual({});
  });

  it('follows a first sync in the order the backend sends it', () => {
    const order = [
      { type: 'backfill_complete', accountId: A }, // INBOX beyond the newest 20, right after new_messages
      { type: 'backfill_all_start', accountId: A },
      { type: 'backfill_progress', accountId: A, synced: 0, total: 300 },
      { type: 'backfill_progress', accountId: A, synced: 200, total: 300 },
      { type: 'backfill_complete', accountId: A },
    ];
    const state = order.map(ev).reduce(reduceSync, initialSyncState);
    expect(state.backfill).toEqual({ [A]: { synced: 200, total: 300 } });
    expect(reduceSync(state, ev({ type: 'backfill_all_complete', accountId: A })).backfill).toEqual({});
  });
});

describe('connection status', () => {
  it('counts as down from the first attempt or the drop until the server says connected', () => {
    const connected = ev({ type: 'connected' });
    let s = withStatus(initialSyncState, 'connecting', 1000);
    expect(s.downSince).toBe(1000);
    s = withStatus(s, 'reconnecting', 2000);
    expect(s.downSince).toBe(1000);
    // Open but refused or closed at once: no `connected` frame, still down since the start.
    s = withStatus(s, 'open', 3000);
    expect(s.downSince).toBe(1000);
    s = withStatus(s, 'reconnecting', 3500);
    expect(s.downSince).toBe(1000);
    s = reduceSync(withStatus(s, 'open', 3800), connected);
    expect(s.downSince).toBeNull();
    s = withStatus(s, 'reconnecting', 4000);
    expect(s.downSince).toBe(4000);
    expect(withStatus(s, 'stopped', 5000).downSince).toBeNull();
  });

  it('is due after 5 s down', () => {
    const s = withStatus(initialSyncState, 'reconnecting', 10_000);
    expect(reconnectingIn(s, 10_000)).toBe(RECONNECTING_AFTER_MS);
    expect(reconnectingIn(s, 14_999)).toBe(1);
    expect(reconnectingIn(s, 15_000)).toBe(0);
    expect(reconnectingIn(reduceSync(s, ev({ type: 'connected' })), 16_000)).toBeNull();
  });
});

describe('createSyncStore', () => {
  it('notifies only on a change', () => {
    const store = createSyncStore();
    const listener = vi.fn();
    const off = store.subscribe(listener);
    store.setStatus('connecting', 1);
    store.setStatus('connecting', 2);
    store.dispatch(ev({ type: 'pong' }));
    store.dispatch(ev({ type: 'backfill_all_start', accountId: A }));
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot()).toEqual({
      status: 'connecting',
      downSince: 1,
      backfill: { [A]: { synced: 0, total: null } },
    });
    off();
    store.dispatch(ev({ type: 'connected' }));
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
