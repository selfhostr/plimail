import type { Logger } from '@plimail/core';
import type { PushPayload, PushSender, PushStore } from '@plimail/push';
import { pushDisabled } from './guard.ts';

export type ScheduledPushDeps = {
  store: Pick<PushStore, 'list' | 'removeIds' | 'accountState'>;
  /** Null when VAPID is not configured: nothing can be sent. */
  send: PushSender | null;
  log: Pick<Logger, 'warn' | 'error'>;
  env?: NodeJS.ProcessEnv;
};

/** Cuts the endpoint to its origin: its path is a capability, so logs never carry it. */
function originOf(endpoint: string): string {
  try {
    return new URL(endpoint).origin;
  } catch {
    return 'invalid';
  }
}

/**
 * The `push` of the scheduled sender (specs/api/mail-send.md, "The scheduled sender"): one Web Push, built
 * by the sender, to every device of the user. Nothing goes out while `pushDisabled` (read on every call),
 * without VAPID keys, for a muted or disabled account, or for an account that is not the user's. The payload
 * is sent as given. Never throws: a bad device is logged, an expired one (404/410) is pruned.
 */
export function scheduledPush(deps: ScheduledPushDeps) {
  const { store, send, log } = deps;
  return async (userId: string, payload: PushPayload, accountId?: string): Promise<void> => {
    try {
      if (!send || pushDisabled(deps.env ?? process.env)) return;
      if (accountId) {
        const state = await store.accountState(accountId);
        if (!state || state.userId !== userId || state.muted || !state.enabled) return;
      }
      const subs = await store.list(userId);
      if (subs.length === 0) return;
      const body = JSON.stringify(payload);
      const stale: number[] = [];
      await Promise.allSettled(
        subs.map(async (s) => {
          try {
            await send(s, body);
          } catch (err) {
            const status = (err as { statusCode?: number }).statusCode;
            if (status === 404 || status === 410) stale.push(s.id);
            else
              log.warn({ err, userId, endpoint: originOf(s.endpoint) }, 'push: scheduled send alert failed');
          }
        }),
      );
      if (stale.length > 0) await store.removeIds(stale);
    } catch (err) {
      log.error({ err, userId }, 'push: scheduled send alert failed');
    }
  };
}
