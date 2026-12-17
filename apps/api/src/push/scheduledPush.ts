import type { Logger } from '@plimail/core';
import type { PushPayload, PushSender, PushSendOptions, PushStore } from '@plimail/push';
import { pushDisabled } from './guard.ts';

export type ScheduledPushDeps = {
  store: Pick<PushStore, 'list' | 'removeIds'>;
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
 * by the sender, to every device of the user, resolving to how many it reached. Nothing goes out while `pushDisabled` (read on every call),
 * or without VAPID keys. A muted account still gets it: it alerts about the user's own outgoing mail, not
 * new mail (the legacy backend did not look at the mute either). The payload is sent as given. Never throws: a bad device is logged, an expired one (404/410) is pruned.
 */
export function scheduledPush(deps: ScheduledPushDeps) {
  const { store, send, log } = deps;
  return async (userId: string, payload: PushPayload, options?: PushSendOptions): Promise<number> => {
    try {
      if (!send || pushDisabled(deps.env ?? process.env)) return 0;
      const subs = await store.list(userId);
      if (subs.length === 0) return 0;
      const body = JSON.stringify(payload);
      const stale: number[] = [];
      let reached = 0;
      await Promise.allSettled(
        subs.map(async (s) => {
          try {
            await (options ? send(s, body, options) : send(s, body));
            reached++;
          } catch (err) {
            const status = (err as { statusCode?: number }).statusCode;
            if (status === 404 || status === 410) stale.push(s.id);
            else
              log.warn({ err, userId, endpoint: originOf(s.endpoint) }, 'push: scheduled send alert failed');
          }
        }),
      );
      if (stale.length > 0) await store.removeIds(stale);
      return reached;
    } catch (err) {
      log.error({ err, userId }, 'push: scheduled send alert failed');
      return 0;
    }
  };
}
