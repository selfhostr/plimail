import type { MailEngine } from '@plimail/contract';
import type { Logger } from '@plimail/core';
import type { NewMailNotifier } from './notify.ts';
import type { PushStore } from './store.ts';

/**
 * Pushes `new_messages` alerts of INBOX (other folders sync old or filtered mail). The engine already
 * leaves `alertMessages` empty for a muted account and for mail a mark_read rule silenced; the notifier
 * re-reads the mute anyway. Returns the unsubscribe function.
 */
export function attachPushToEngine(
  engine: Pick<MailEngine, 'on'>,
  deps: { notifier: NewMailNotifier; store: Pick<PushStore, 'accountState'>; log: Pick<Logger, 'error'> },
): () => void {
  return engine.on('new_messages', (e) => {
    if (e.folder !== 'INBOX' || e.alertMessages.length === 0) return;
    // The event does not carry the user: the account row says whose it is.
    void deps.store
      .accountState(e.accountId)
      .then((state) =>
        state
          ? deps.notifier.notifyNewMail(state.userId, e.accountId, e.alertMessages, e.alertCount)
          : undefined,
      )
      .catch((err) => deps.log.error({ err, accountId: e.accountId }, 'push: new_messages handler failed'));
  });
}
