// web-push 4 is ESM with named exports only: a default import is undefined and every send would throw.
import { sendNotification } from 'web-push';
import { type PushRelay, relayHeaders } from './relay.ts';
import type { Vapid } from './vapid.ts';

export type PushTarget = { endpoint: string; p256dh: string; auth: string };

/** Rejects with a `statusCode` when the push service answers an error (404/410: the subscription is gone). */
export type PushSender = (target: PushTarget, body: string) => Promise<void>;

/** How long (seconds) the push service keeps an undelivered message: a day, then it is no longer timely. */
export const PUSH_TTL_SECONDS = 86400;

/**
 * The only place that talks to a real push service. Tests use a fake PushSender. With a `relay`, an
 * endpoint on that relay also gets the instance token (a native app's subscription); other endpoints do not.
 */
export function webPushSender(vapid: Vapid, relay: PushRelay | null = null): PushSender {
  return async (target, body) => {
    await sendNotification(
      { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
      body,
      {
        TTL: PUSH_TTL_SECONDS,
        vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
        headers: relayHeaders(relay, target.endpoint),
      },
    );
  };
}
