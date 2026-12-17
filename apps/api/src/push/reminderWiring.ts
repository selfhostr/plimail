// How main.ts assembles the reminder pusher (specs/api/calendar.md#reminder-push), kept apart so that the end-to-end
// check (apps/api/test/reminderPush.e2e.ts) runs the same assembly against a test relay.
import type { WsServerEvent } from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import {
  fanOutToDevices,
  PushDeviceStore,
  type PushNetworkOptions,
  type PushRelay,
  PushStore,
  type Vapid,
  webPushSender,
} from '@plimail/push';
import {
  mobileReminderPayload,
  REMINDER_FEATURE,
  REMINDER_TTL_SECONDS,
  type ReminderPusherDeps,
  reminderMobileOn,
} from './reminderPush.ts';
import { scheduledPush } from './scheduledPush.ts';

export type ReminderWiring = {
  db: Database;
  log: Pick<Logger, 'info' | 'warn' | 'error'>;
  vapid: Vapid | null;
  relay: PushRelay | null;
  /** The WebSocket hub: `send` to the user's sockets, `isOnline` for the log line. */
  hub: { send(userId: string, event: WsServerEvent): void; isOnline(userId: string): boolean };
  addresses: (userId: string) => Promise<string[]>;
  env?: NodeJS.ProcessEnv;
  /** The push sender's network guard; only a test relay on this machine opts out of it. */
  network?: PushNetworkOptions;
};

/**
 * Web Push to the browsers and the relay to the apps need VAPID keys (the apps also a relay, and
 * REMINDER_PUSH_MOBILE not off); the WebSocket event goes in any case.
 */
export function reminderPusherDeps(w: ReminderWiring): ReminderPusherDeps {
  const { db, log, vapid, relay, hub } = w;
  const env = w.env ?? process.env;
  const send = vapid ? webPushSender(vapid, relay, w.network) : null;
  const options = { ttl: REMINDER_TTL_SECONDS, urgency: 'high' as const };
  const browsers = send ? scheduledPush({ store: new PushStore(db), send, log, env }) : null;
  return {
    db,
    log,
    env,
    live: (userId, event) => {
      hub.send(userId, event);
      return hub.isOnline(userId);
    },
    addresses: w.addresses,
    ...(browsers ? { push: (userId, payload) => browsers(userId, payload, options) } : {}),
    ...(send && relay && reminderMobileOn(env)
      ? {
          mobile: (userId, due) =>
            fanOutToDevices(
              { devices: new PushDeviceStore(db), send, log },
              userId,
              (device) => JSON.stringify(mobileReminderPayload(due, device)),
              { feature: REMINDER_FEATURE, send: options },
            ),
        }
      : {}),
  };
}
