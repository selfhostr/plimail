// Engine events are already frames of the wire format (packages/contract/src/mailEngine.ts picks them
// out of packages/contract/src/ws.ts): the default mapping only drops what the frontend ignores.
import type { EngineEvent, WsServerEvent } from '@plimail/contract';
import { isMutedThread, type PushStore } from '@plimail/push';
import type { AccountStore } from '../accounts/store.ts';
import type { VerificationMails } from '../accounts/verificationMails.ts';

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

/** Reads the user's muted threads (`users.preferences.mutedThreads`); `PushStore` in production. */
export type MutedThreadSource = Pick<PushStore, 'notifyRules' | 'threadIds'>;

/**
 * `engineEventToWs`, plus INV-23: a muted account gets `alertCount` 0 and no `alertMessages`, while
 * `messages` and `count` still flow so the list refreshes. The flag is read fresh from the store, so a
 * mute applies without a reconnect. An account that is gone alerts nothing. With `rules`, a message of a
 * muted thread is taken out of the alerts too (no toast, no sound); quiet hours do not apply here, the app
 * is open. When the rules cannot be read, the alerts go out unchanged. A verification mail Plimail is about to
 * read and delete itself (`mails`) alerts nothing either.
 */
export function muteAwareMapper(
  store: Pick<AccountStore, 'find'>,
  rules?: MutedThreadSource,
  mails?: VerificationMails,
) {
  return async (userId: string, event: EngineEvent): Promise<WsServerEvent | null> => {
    const frame = engineEventToWs(mails ? mails.quiet(event) : event);
    if (frame?.type !== 'new_messages' || frame.alertCount === 0) return frame;
    const account = await store.find(userId, frame.accountId);
    if (!account || account.notifications_muted) return { ...frame, alertMessages: [], alertCount: 0 };
    if (!rules || frame.alertMessages.length === 0) return frame;
    try {
      const r = await rules.notifyRules(userId);
      if (r.mutedThreads.size === 0) return frame;
      const threads = await rules.threadIds(frame.alertMessages.map((m) => m.id));
      const kept = frame.alertMessages.filter((m) => !isMutedThread(r, threads.get(m.id)));
      const dropped = frame.alertMessages.length - kept.length;
      if (dropped === 0) return frame;
      const alertCount = kept.length === 0 ? 0 : Math.max(kept.length, frame.alertCount - dropped);
      return { ...frame, alertMessages: kept, alertCount };
    } catch {
      return frame;
    }
  };
}
