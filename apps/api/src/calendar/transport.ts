// The real network side of CalDAV: a fetch that resolves the host itself, refuses private addresses
// (unless the admin allowed them) and pins the socket to the address it checked, so DNS cannot answer
// differently between the check and the connection. Redirects are left to the CalDAV client, which
// re-enters here for every hop. Written here because @plimail/core offers no safe fetch yet.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { assertCaldavMethodAllowed, type CaldavTransport, ResponseTooLargeError } from '@plimail/calendar';
import { isBlockedAddress, netMeter } from '@plimail/core';
import { type HostResolver, validateHost, validateHostLiteral } from '../accounts/hosts.ts';
import {
  davTargetRefusal,
  PRIVATE_PORT_REFUSED,
  type TargetRule,
  urlPort,
  withNeverReachable,
} from '../privateTargets.ts';

type Lookup = (
  hostname: string,
  options: dns.LookupOptions,
  cb: (err: Error | null, address?: string | dns.LookupAddress[], family?: number) => void,
) => void;

export type Policy = {
  allowPrivate: boolean;
  plaintextPrivateOnly: boolean;
  maxBytes?: number;
  /** Ports and never-reachable addresses beyond the switch (privateTargets.ts); the production rule by default. */
  targets?: TargetRule;

  /** Deadline for a request whose caller passed no signal (default DEFAULT_TIMEOUT_MS). */
  timeoutMs?: number;
};

/** A request whose caller names no signal still ends: a silent server cannot hold the socket forever. */
export const DEFAULT_TIMEOUT_MS = 60 * 1000;

/** The most a remote answer may hold when the caller names no cap (the CalDAV listing cap). */
export const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;

const PRIVATE_REFUSED = 'Host resolves to a private or reserved IP address';
const PLAINTEXT_REFUSED = 'Plaintext HTTP is only allowed for a private address';

/**
 * The verdict on the addresses a connection would use: any private one is refused unless the admin allowed
 * them, and plaintext is let through only when every address is itself private (so a public host, or a name
 * that resolves to one, needs HTTPS even when private hosts are allowed). Even when they are allowed, the
 * addresses and ports of privateTargets.ts stay refused (`port`: the port the connection uses, when known).
 * Null means go ahead.
 */
export function checkAddresses(
  addresses: readonly string[],
  policy: Policy,
  plain: boolean,
  port?: number,
): string | null {
  if (!policy.allowPrivate && addresses.some(isBlockedAddress)) return PRIVATE_REFUSED;
  const target = davTargetRefusal(addresses, port ?? 443, policy.targets);
  if (target && (port !== undefined || target !== PRIVATE_PORT_REFUSED)) return target;
  if (plain && policy.plaintextPrivateOnly && !addresses.every(isBlockedAddress)) return PLAINTEXT_REFUSED;
  return null;
}

type Resolve = (
  hostname: string,
  opts: { all: true },
  cb: (err: Error | null, a: dns.LookupAddress[]) => void,
) => void;

export function guardedLookup(
  policy: Policy,
  plain: boolean,
  resolve: Resolve = dns.lookup as Resolve,
  timeoutMs = 15_000,
  port?: number,
): Lookup {
  return (hostname, options, cb0) => {
    // INV-18: a resolver that never answers fails the request after 15 s
    let done = false;
    const timer = setTimeout(() => {
      done = true;
      cb0(Object.assign(new Error('Host resolution timed out'), { code: 'ETIMEOUT' }));
    }, timeoutMs);
    const cb: typeof cb0 = (...args) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      cb0(...args);
    };
    resolve(hostname, { all: true }, (err, addresses) => {
      if (err) return cb(err);
      const refusal = checkAddresses(
        addresses.map((a) => a.address),
        policy,
        plain,
        port,
      );
      if (refusal) return cb(new Error(refusal));
      const first = addresses[0];
      if (!first) return cb(new Error('No address'));
      if (options?.all) return cb(null, addresses);
      cb(null, first.address, first.family);
    });
  };
}

/**
 * One request, body fully buffered, as a Response. The body is counted as it arrives and the request is
 * destroyed past `policy.maxBytes` (default 50 MB), rejecting with ResponseTooLargeError.
 */
export function pinnedFetch(url: string, init: RequestInit, policy: Policy): Promise<Response> {
  // The network end of the point of control (CALDAV_READ_ONLY), whoever calls: before any lookup or socket.
  try {
    assertCaldavMethodAllowed(init.method ?? 'GET');
  } catch (err) {
    return Promise.reject(err);
  }
  return pinnedRequest(url, init, policy);
}

/**
 * pinnedFetch with another write switch: `assertAllowed` runs on the verb before any lookup or socket. The
 * CardDAV transport passes CARDDAV_READ_ONLY's check here (addressBooks/transport.ts).
 */
export function guardedPinnedFetch(
  assertAllowed: (method: string) => void,
): (url: string, init: RequestInit, policy: Policy) => Promise<Response> {
  return (url, init, policy) => {
    // The network end of the point of control, whoever calls: before any lookup or socket.
    try {
      assertAllowed(init.method ?? 'GET');
    } catch (err) {
      return Promise.reject(err);
    }
    return pinnedRequest(url, init, policy);
  };
}

function pinnedRequest(url: string, init: RequestInit, policy: Policy): Promise<Response> {
  const target = new URL(url);
  const host = target.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !policy.allowPrivate && validateHostLiteral(host)) {
    return Promise.reject(new Error('Host is a private or reserved IP address'));
  }
  const plain = target.protocol === 'http:';
  const port = urlPort(target);
  // A literal is checked here; a name is checked on the addresses it resolves to, in the pinned lookup.
  if (isIP(host)) {
    const refusal = checkAddresses([host], policy, plain, port);
    if (refusal) return Promise.reject(new Error(refusal));
  }
  netMeter.count('dav', host, init.method ?? 'GET');
  return new Promise((resolve, reject) => {
    const mod = plain ? http : https;
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => {
      headers[k] = v;
    });
    const body = typeof init.body === 'string' ? init.body : undefined;
    if (body !== undefined) headers['content-length'] = String(Buffer.byteLength(body));
    const req = mod.request(
      target,
      {
        method: init.method,
        headers,
        lookup: guardedLookup(policy, plain, undefined, undefined, port) as never,
      },
      (res) => {
        const maxBytes = policy.maxBytes ?? DEFAULT_MAX_BYTES;
        const declared = Number(res.headers['content-length']);
        if (Number.isFinite(declared) && declared > maxBytes) {
          req.destroy();
          return reject(new ResponseTooLargeError(maxBytes));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > maxBytes) {
            chunks.length = 0;
            req.destroy();
            return reject(new ResponseTooLargeError(maxBytes));
          }
          chunks.push(c);
        });
        res.on('error', reject);
        res.on('end', () => {
          const status = res.statusCode ?? 502;
          const h = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (Array.isArray(v)) for (const x of v) h.append(k, x);
            else if (v !== undefined) h.set(k, v);
          }
          const noBody =
            status === 204 || status === 205 || status === 304 || (status >= 100 && status < 200);
          resolve(
            new Response(noBody ? null : Buffer.concat(chunks), {
              status,
              statusText: res.statusMessage,
              headers: h,
            }),
          );
        });
      },
    );
    req.on('error', reject);
    const signal = init.signal ?? AbortSignal.timeout(policy.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    if (signal.aborted) req.destroy(new Error('The CalDAV request timed out'));
    else signal.addEventListener('abort', () => req.destroy(new Error('The CalDAV request timed out')));
    req.end(body);
  });
}

/**
 * The CalDAV network side. `targets` replaces the production rule of privateTargets.ts: only the lab tests
 * pass one, to reach the lab Radicale on 127.0.0.1.
 */
export function caldavTransport(
  resolveHost: HostResolver,
  dnsSrv?: Pick<CaldavTransport, 'resolveSrv' | 'resolveTxt'>,
  targets?: TargetRule,
): CaldavTransport {
  const check = (hostname: string, opts: { allowPrivate: boolean }) =>
    validateHost(hostname, resolveHost, opts);
  return {
    fetch: targets ? (url, init, policy) => pinnedFetch(url, init, { ...policy, targets }) : pinnedFetch,
    validateHost: targets?.allowLoopback ? check : withNeverReachable(check, resolveHost),
    ...dnsSrv,
  };
}
