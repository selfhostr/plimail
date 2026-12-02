// Engine events are already frames of the wire format (packages/contract/src/mailEngine.ts picks them
// out of packages/contract/src/ws.ts): the default mapping only drops what the frontend ignores.
import type { EngineEvent, WsServerEvent } from '@plimail/contract';
import type { AccountStore } from '../accounts/store.ts';

/** Pending `folder_counts` timers, one per user and account. */
export type FolderCountsCoalescer = Map<string, ReturnType<typeof setTimeout>>;

/**
 * Default mapping:
 * - `exists_hint` is dropped: the frontend ignores it (specs/ws.md).
 * - `folder_counts` is coalesced per account by the hub before it gets here.
 * - `new_messages` goes out with the engine's alert selection; `muteAwareMapper` applies muting.
 */
export function engineEventToWs(event: EngineEvent): WsServerEvent | null {
  if (event.type === 'exists_hint') return null;
  return event;
}

/**
 * `engineEventToWs`, plus INV-23: a muted account gets `alertCount` 0 and no `alertMessages`, while
 * `messages` and `count` still flow so the list refreshes. The flag is read fresh from the store, so a
 * mute applies without a reconnect. An account that is gone alerts nothing.
 */
export function muteAwareMapper(store: Pick<AccountStore, 'find'>) {
  return async (userId: string, event: EngineEvent): Promise<WsServerEvent | null> => {
    const frame = engineEventToWs(event);
    if (!frame || frame.type !== 'new_messages' || frame.alertCount === 0) return frame;
    const account = await store.find(userId, frame.accountId);
    if (account && !account.notifications_muted) return frame;
    return { ...frame, alertMessages: [], alertCount: 0 };
  };
}
