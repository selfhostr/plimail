import type { Logger } from '@plimail/core';
import type { LivePush, PushPayload, PushSender, PushSendOptions, PushStore } from '@plimail/push';
import { pushDisabled } from './guard.ts';

export type ScheduledPushDeps = {
  store: Pick<PushStore, 'list' | 'removeIds'>;
  /** Null when VAPID is not configured: nothing can be sent. */
  send: PushSender | null;
  /** The user's open pages that show the notifications themselves (specs/api/push.md#without-web-push). */
  live?: LivePush;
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
  const { store, send, live, log } = deps;
  return async (userId: string, payload: PushPayload, options?: PushSendOptions): Promise<number> => {
    try {
      if (pushDisabled(deps.env ?? process.env)) return 0;
      let reached = live?.send(userId, payload) ?? 0;
      if (!send) return reached;
      const subs = await store.list(userId);
      if (subs.length === 0) return reached;
      const body = JSON.stringify(payload);
      const stale: number[] = [];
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
