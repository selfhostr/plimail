// Engine events (packages/contract/src/mailEngine.ts) to the frames the frontend reads
// (packages/contract/src/ws.ts). The gaps between the two are listed in specs/ws.md#gaps-vs-mailengine.
import type { EngineEvent, WsServerEvent } from '@plimail/contract';

/** Pending `folder_counts` timers, one per user and account. */
export type FolderCountsCoalescer = Map<string, ReturnType<typeof setTimeout>>;

/**
 * Default mapping, good enough until the engine closes the gaps:
 * - `new_messages` (G1) has no previews: the frame says how many arrived but lists none and raises no
 *   alert, so the frontend refreshes the counts without a toast. The mail domain replaces this mapper
 *   once it can read the rows back.
 * - `account_error` (G4) has no code: `connection`, the generic copy.
 * - `folder_counts` (G3) is coalesced per account by the hub before it gets here.
 */
export function engineEventToWs(event: EngineEvent): WsServerEvent | null {
  switch (event.type) {
    case 'new_messages':
      return {
        type: 'new_messages',
        accountId: event.accountId,
        folder: event.folder,
        messages: [],
        count: event.count,
        alertMessages: [],
        alertCount: 0,
      };
    case 'sync_complete':
      return { type: 'sync_complete', accountId: event.accountId };
    case 'flags_synced':
      return { type: 'flags_synced', accountId: event.accountId };
    case 'folders_synced':
      return { type: 'folders_synced', accountId: event.accountId };
    case 'folder_counts':
      return { type: 'folder_counts', accountId: event.accountId };
    case 'account_error':
      return { type: 'account_error', accountId: event.accountId, error: event.error, code: 'connection' };
    default:
      return null;
  }
}
