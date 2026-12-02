// The live state that is not server data: whether the socket is down and since when, and the backfill
// progress of each account. A pure reducer plus a small store that React reads with useSyncExternalStore.
// The last successful sync and the account errors are server data: they live in `accounts.list`, which
// `applyEvent` keeps current.
import type { WsServerEvent } from '@plimail/contract';
import type { WsStatus } from './ws.ts';

/** How long the socket may be down before the UI says so. */
export const RECONNECTING_AFTER_MS = 5_000;

export type BackfillProgress = { synced: number; total: number | null };

export type SyncState = {
  status: WsStatus;
  /**
   * Since when live updates are not arriving: from the first attempt or the drop, until the server's
   * `connected` frame. An open socket alone does not count: a server that accepts then refuses the session
   * (1008) or closes at once opens sockets that never carry an event. Null while live or stopped.
   */
  downSince: number | null;
  /** Accounts with a backfill running. */
  backfill: Readonly<Record<string, BackfillProgress>>;
};

export const initialSyncState: SyncState = { status: 'idle', downSince: null, backfill: {} };

/** The state after the connection manager reported `status` at `now`. */
export function withStatus(state: SyncState, status: WsStatus, now: number): SyncState {
  if (status === state.status) return state;
  if (status === 'open') return { ...state, status };
  const down = status === 'connecting' || status === 'reconnecting';
  return { ...state, status, downSince: down ? (state.downSince ?? now) : null };
}

function withBackfill(state: SyncState, accountId: string, progress: BackfillProgress | null): SyncState {
  const { [accountId]: _, ...others } = state.backfill;
  return { ...state, backfill: progress ? { ...others, [accountId]: progress } : others };
}

/** The state after a server event: `connected` ends a cut, the backfill events track progress. */
export function reduceSync(state: SyncState, event: WsServerEvent): SyncState {
  switch (event.type) {
    case 'connected':
      // After a cut, a backfill's progress may be stale: its `backfill_all_complete` may have been sent while
      // the socket was down. A backfill still running sends its progress again soon; a finished one never does.
      return state.downSince === null ? state : { ...state, downSince: null, backfill: {} };
    case 'backfill_all_start':
      return withBackfill(state, event.accountId, { synced: 0, total: null });
    case 'backfill_progress':
      return withBackfill(state, event.accountId, { synced: event.synced, total: event.total });
    case 'backfill_all_complete':
      return event.accountId in state.backfill ? withBackfill(state, event.accountId, null) : state;
    default:
      return state;
  }
}

/** Milliseconds until the "reconnecting" notice is due: 0 when it shows, null when the socket is not down. */
export function reconnectingIn(state: SyncState, now: number): number | null {
  if (state.downSince === null) return null;
  return Math.max(0, state.downSince + RECONNECTING_AFTER_MS - now);
}

export type SyncStore = {
  getSnapshot(): SyncState;
  subscribe(listener: () => void): () => void;
  dispatch(event: WsServerEvent): void;
  setStatus(status: WsStatus, now?: number): void;
};

export function createSyncStore(initial: SyncState = initialSyncState): SyncStore {
  let state = initial;
  const listeners = new Set<() => void>();
  const set = (next: SyncState) => {
    if (next === state) return;
    state = next;
    for (const l of listeners) l();
  };
  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispatch: (event) => set(reduceSync(state, event)),
    setStatus: (status, now = Date.now()) => set(withStatus(state, status, now)),
  };
}
