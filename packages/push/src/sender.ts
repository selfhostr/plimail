import dns from 'node:dns';
import type { IncomingHttpHeaders } from 'node:http';
import { Agent, request } from 'node:https';
import { isIP } from 'node:net';
import { isBlockedAddress } from '@plimail/core';
// web-push 4 is ESM with named exports only: a default import is undefined and every send would throw.
import { generateRequestDetails, WebPushError } from 'web-push';
import { APP_BADGE_HEADER, isOnRelay, type PushRelay, relayHeaders } from './relay.ts';
import { instanceRelayBudget, RELAY_LIMIT_HEADER, type RelayBudget } from './relayBudget.ts';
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
  /** With the relay's `sync` topic: nothing is unread, the iPhone's icon goes to 0. Said to the relay only. */
  clearBadge?: boolean;
};

/** How long (seconds) the push service keeps an undelivered message: a day, then it is no longer timely. */
export const PUSH_TTL_SECONDS = 86400;

/** Longest silence on the socket to a push service before the send fails. */
export const PUSH_SOCKET_TIMEOUT_MS = 10_000;

/** Longest a send may take in all, name lookup and answer included, however the push service answers. */
export const PUSH_TOTAL_TIMEOUT_MS = 15_000;

/** How much of a refusal's body is kept (for the log); the rest is never read. */
const MAX_REFUSAL_BYTES = 4 * 1024;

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
  /** Tests only: a shorter PUSH_TOTAL_TIMEOUT_MS. */
  totalTimeoutMs?: number;
  /** Told the limit the relay gives with its answers. Default: the one every fan-out of this process shares. */
  budget?: Pick<RelayBudget, 'learn'>;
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

type Exchange = {
  endpoint: string;
  headers: Record<string, string | number>;
  body: Buffer | null;
  agent?: Agent;
  timeoutMs: number;
  totalTimeoutMs: number;
};

/**
 * One POST to a push service, which any user can choose: its status line decides, no redirect is followed, a
 * success's body is not read, a refusal's body is cut at MAX_REFUSAL_BYTES, and the connection is destroyed as soon
 * as the outcome is known, at the latest after `totalTimeoutMs`. (web-push's own `sendNotification` reads the whole
 * answer into memory, for as long as it lasts.)
 */
function post(x: Exchange): Promise<IncomingHttpHeaders> {
  return new Promise((resolve, reject) => {
    let settled = false;
    /** Rejects with the refusal once its status is known. */
    let refuse: (() => void) | undefined;
    const settle = (end: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      req.destroy();
      end();
    };
    // The message is the one web-push used, which mobile.ts reads as a transient failure.
    const giveUp = () => (refuse ? refuse() : settle(() => reject(new Error('Socket timeout'))));
    const req = request(
      x.endpoint,
      {
        method: 'POST',
        headers: x.headers,
        timeout: x.timeoutMs,
        ...(x.agent ? { agent: x.agent } : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 200 && status <= 299) return settle(() => resolve(res.headers));
        const chunks: Buffer[] = [];
        let size = 0;
        refuse = () =>
          settle(() =>
            reject(
              new WebPushError(
                'Received unexpected response code',
                status,
                res.headers as Record<string, string>,
                Buffer.concat(chunks).toString('utf8'),
                x.endpoint,
              ),
            ),
          );
        res.on('data', (chunk: Buffer) => {
          const part = chunk.subarray(0, MAX_REFUSAL_BYTES - size);
          chunks.push(part);
          size += part.length;
          if (size >= MAX_REFUSAL_BYTES) refuse?.();
        });
        res.on('end', refuse);
        res.on('error', refuse);
        res.on('close', refuse);
      },
    );
    const deadline = setTimeout(giveUp, x.totalTimeoutMs);
    req.on('timeout', giveUp);
    // Stays after the outcome: destroying the connection may report an error of its own.
    req.on('error', (err) => (refuse ? refuse() : settle(() => reject(err))));
    req.end(x.body ?? undefined);
  });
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
    const toRelay = isOnRelay(relay, target.endpoint);
    const details = generateRequestDetails(
      { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
      body,
      {
        TTL: options?.ttl ?? PUSH_TTL_SECONDS,
        ...(options?.urgency ? { urgency: options.urgency } : {}),
        ...(options?.topic ? { topic: options.topic } : {}),
        vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
        headers: {
          ...relayHeaders(relay, target.endpoint),
          ...(toRelay && options?.clearBadge ? { [APP_BADGE_HEADER]: '0' } : {}),
        },
      },
    );
    const learn = (headers: Record<string, unknown> | undefined) => {
      if (toRelay) (network.budget ?? instanceRelayBudget).learn(headers?.[RELAY_LIMIT_HEADER]);
    };
    const answer = post({
      endpoint: target.endpoint,
      headers: details.headers as Record<string, string | number>,
      body: details.body,
      ...(agent ? { agent } : {}),
      timeoutMs: network.timeoutMs ?? PUSH_SOCKET_TIMEOUT_MS,
      totalTimeoutMs: network.totalTimeoutMs ?? PUSH_TOTAL_TIMEOUT_MS,
    });
    try {
      learn(await answer);
    } catch (err) {
      // Only an answer about the limit says something of it.
      if (err instanceof WebPushError && err.statusCode === 429) learn(err.headers);
      throw err;
    }
  };
}
