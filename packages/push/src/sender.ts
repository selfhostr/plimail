import dns from 'node:dns';
import { Agent } from 'node:https';
import { isIP } from 'node:net';
import { isBlockedAddress } from '@plimail/core';
// web-push 4 is ESM with named exports only: a default import is undefined and every send would throw.
import { sendNotification } from 'web-push';
import { type PushRelay, relayHeaders } from './relay.ts';
import type { Vapid } from './vapid.ts';

export type PushTarget = { endpoint: string; p256dh: string; auth: string };

/**
 * Rejects with a `statusCode` when the push service answers an error (404/410: the subscription is gone).
 * The body is JSON, or the binary X-Wing frame of a native app (xwing.ts); either is encrypted with RFC 8291.
 */
export type PushSender = (
  target: PushTarget,
  body: string | Buffer,
  options?: PushSendOptions,
) => Promise<void>;

/** What differs from a new-mail alert: a silent "look again" push (the relay's `sync` topic) is short-lived and low urgency. */
export type PushSendOptions = {
  /** Seconds the push service keeps it. Default PUSH_TTL_SECONDS. */
  ttl?: number;
  urgency?: 'very-low' | 'low' | 'normal' | 'high';
  /** Collapses a waiting push with the same topic; at most 32 characters of base64url. */
  topic?: string;
};

/** How long (seconds) the push service keeps an undelivered message: a day, then it is no longer timely. */
export const PUSH_TTL_SECONDS = 86400;

/** Longest silence on the socket to a push service before the send fails (web-push waits forever by default). */
export const PUSH_SOCKET_TIMEOUT_MS = 10_000;

/** Resolves a push service's name to its addresses. Injected in tests so they never touch the network. */
export type PushLookup = (hostname: string) => Promise<dns.LookupAddress[]>;

export type PushNetworkOptions = {
  lookup?: PushLookup;
  /**
   * Tests only (a local push service on 127.0.0.1 and a random port): no address or port check, and the
   * default agent. Never set in production.
   */
  allowLocal?: boolean;
  /** Tests only: a shorter PUSH_SOCKET_TIMEOUT_MS. */
  timeoutMs?: number;
};

/** The endpoint was refused before any connection: private or reserved address, or a port other than 443. */
export class PushEndpointRefused extends Error {
  override name = 'PushEndpointRefused';
  readonly code = 'ERR_PUSH_ENDPOINT_REFUSED';
}

const systemLookup: PushLookup = (hostname) => dns.promises.lookup(hostname, { all: true, verbatim: true });

type LookupCallback = (err: Error | null, address?: string | dns.LookupAddress[], family?: number) => void;

/**
 * An agent whose sockets connect only to addresses checked at that very connection: the name is resolved
 * once, every address must be public, and the socket uses those addresses. A subscription is checked when
 * it is saved, but its DNS can be re-pointed afterwards; this is the check that counts.
 */
function guardedAgent(lookup: PushLookup): Agent {
  const guarded = (hostname: string, options: dns.LookupOptions, callback: LookupCallback): void => {
    lookup(hostname).then(
      (addresses) => {
        if (addresses.length === 0) {
          return callback(Object.assign(new Error(`${hostname} did not resolve`), { code: 'ENOTFOUND' }));
        }
        if (addresses.some((a) => isBlockedAddress(a.address))) {
          return callback(new PushEndpointRefused('Push endpoint resolves to a private or reserved address'));
        }
        if (options?.all) return callback(null, addresses);
        const [first] = addresses as [dns.LookupAddress];
        callback(null, first.address, first.family);
      },
      (err: Error) => callback(err),
    );
  };
  // Agent options reach the socket's connect options, `lookup` included; no keep-alive across endpoints.
  return new Agent({ lookup: guarded as never, keepAlive: false });
}

/** Refuses an endpoint the agent alone cannot: a literal address (no lookup) and a port other than 443. */
function checkEndpoint(endpoint: string): void {
  const url = new URL(endpoint);
  if (url.protocol !== 'https:') throw new PushEndpointRefused('Push endpoint must use HTTPS');
  if (url.port !== '' && url.port !== '443') throw new PushEndpointRefused('Push endpoint port is not 443');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && isBlockedAddress(host)) {
    throw new PushEndpointRefused('Push endpoint is a private or reserved address');
  }
}

/**
 * The only place that talks to a real push service. Tests use a fake PushSender. With a `relay`, an
 * endpoint on that relay also gets the instance token (a native app's subscription); other endpoints do not.
 */
export function webPushSender(
  vapid: Vapid,
  relay: PushRelay | null = null,
  network: PushNetworkOptions = {},
): PushSender {
  const agent = network.allowLocal ? undefined : guardedAgent(network.lookup ?? systemLookup);
  return async (target, body, options) => {
    if (!network.allowLocal) checkEndpoint(target.endpoint);
    await sendNotification(
      { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
      body,
      {
        TTL: options?.ttl ?? PUSH_TTL_SECONDS,
        ...(options?.urgency ? { urgency: options.urgency } : {}),
        ...(options?.topic ? { topic: options.topic } : {}),
        timeout: network.timeoutMs ?? PUSH_SOCKET_TIMEOUT_MS,
        vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
        headers: relayHeaders(relay, target.endpoint),
        ...(agent ? { agent } : {}),
      },
    );
  };
}
