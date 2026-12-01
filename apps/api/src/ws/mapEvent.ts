// Engine events are already frames of the wire format (packages/contract/src/mailEngine.ts picks them
// out of packages/contract/src/ws.ts): the default mapping only drops what the frontend ignores.
import type { EngineEvent, WsServerEvent } from '@plimail/contract';

/** Pending `folder_counts` timers, one per user and account. */
export type FolderCountsCoalescer = Map<string, ReturnType<typeof setTimeout>>;

/**
 * Default mapping:
 * - `exists_hint` is dropped: the frontend ignores it (specs/ws.md).
 * - `folder_counts` is coalesced per account by the hub before it gets here.
 * - `new_messages` goes out with the engine's alert selection; the mail domain replaces this mapper to
 *   apply muting.
 */
export function engineEventToWs(event: EngineEvent): WsServerEvent | null {
  if (event.type === 'exists_hint') return null;
  return event;
}
