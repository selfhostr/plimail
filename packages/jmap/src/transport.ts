// One HTTP exchange of the JMAP client, and the guarded implementation on node:http(s). The client never
// talks to the network otherwise, so tests inject a fake server and the lab a rewriting wrapper.
//
// What the guarded transport enforces on every request (the same policy as the IMAP engine's HostPolicy):
// - https only, unless the instance allows insecure mail servers (`allowInsecureTls`);
// - no credentials in the URL;
// - the host as written and every address it resolves to must be public, unless the instance allows private
//   mail servers (`allowPrivateHosts`); the socket is opened to the address that was checked (no second
//   lookup, so DNS rebinding cannot swap it) and TLS still verifies the certificate against the host name;
// - redirects are never followed here: the caller sees the 3xx and decides.
import { promises as dnsPromises } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { BudgetExceededError, isBlockedAddress, isMetadataAddress } from '@plimail/core';
import { JmapTransportError } from './errors.ts';

export type JmapHttpRequest = {
  method: 'GET' | 'POST';
  url: URL;
  headers: Record<string, string>;
  body?: Uint8Array;
  signal: AbortSignal;
};

export type JmapHttpResponse = {
  status: number;
  headers: Headers;
  body: AsyncIterable<Uint8Array>;
  /** Stops reading and releases the connection. */
  cancel(): void;
};

export type JmapTransport = (req: JmapHttpRequest) => Promise<JmapHttpResponse>;

/** The shape of @plimail/imap's HostPolicy: the admin settings, read before every request. */
export type JmapHostPolicy = { allowInsecureTls?: boolean; allowPrivateHosts?: boolean };
export type JmapHostPolicySource = JmapHostPolicy | (() => Promise<JmapHostPolicy>);

export type ResolvedAddress = { address: string; family: 4 | 6 };
export type Resolve = (host: string) => Promise<ResolvedAddress[]>;

export const systemResolve: Resolve = async (host) => {
  const found = await dnsPromises.lookup(host, { all: true, verbatim: true });
  return found.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }));
};

export type GuardedTransportOptions = {
  policy: JmapHostPolicySource;
  /** Skip the certificate check: only honoured when the policy allows insecure servers. */
  skipTlsVerify?: boolean;
  resolve?: Resolve;
};

/** The host checks: the literal first, then every resolved address. Returns the address to connect to. */
export async function checkedAddress(
  url: URL,
  policy: JmapHostPolicy,
  resolve: Resolve = systemResolve,
): Promise<ResolvedAddress> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const family = isIP(host);
  if (family === 4 || family === 6) {
    if (isMetadataAddress(host) || (!policy.allowPrivateHosts && isBlockedAddress(host)))
      throw new JmapTransportError('blocked', 'host not allowed');
    return { address: host, family };
  }
  if (!host || /^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) {
    if (!policy.allowPrivateHosts) throw new JmapTransportError('blocked', 'host not allowed');
  }
  let addresses: ResolvedAddress[];
  try {
    addresses = await resolve(host);
  } catch {
    throw new JmapTransportError('network', 'host not found');
  }
  const first = addresses[0];
  if (!first) throw new JmapTransportError('network', 'host not found');
  if (
    addresses.some((a) => isMetadataAddress(a.address)) ||
    (!policy.allowPrivateHosts && addresses.some((a) => isBlockedAddress(a.address)))
  ) {
    throw new JmapTransportError('blocked', 'host resolves to a private or reserved address');
  }
  return first;
}

export function guardedTransport(opts: GuardedTransportOptions): JmapTransport {
  const resolve = opts.resolve ?? systemResolve;
  return async (req) => {
    const policy = typeof opts.policy === 'function' ? await opts.policy() : opts.policy;
    const { url } = req;
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && policy.allowInsecureTls)) {
      throw new JmapTransportError('protocol', 'only https is allowed');
    }
    if (url.username || url.password) throw new JmapTransportError('protocol', 'credentials in URL');
    const address = await checkedAddress(url, policy, resolve);
    if (req.signal.aborted) throw new JmapTransportError('timeout', 'timed out');
    const insecure = url.protocol === 'http:';
    const request = insecure ? httpRequest : httpsRequest;
    return new Promise<JmapHttpResponse>((done, fail) => {
      const headers: Record<string, string> = { ...req.headers };
      if (req.body !== undefined) headers['Content-Length'] = String(req.body.byteLength);
      const r = request(
        url,
        {
          method: req.method,
          headers,
          signal: req.signal,
          agent: false,
          rejectUnauthorized: !(opts.skipTlsVerify && policy.allowInsecureTls),
          // The socket goes to the address that was checked, never to a second answer of the resolver.
          lookup: ((_host: string, options: { all?: boolean }, cb: (...args: unknown[]) => void) => {
            if (options?.all) cb(null, [{ address: address.address, family: address.family }]);
            else cb(null, address.address, address.family);
          }) as never,
        },
        (res: IncomingMessage) => {
          const h = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (Array.isArray(v)) for (const one of v) h.append(k, one);
            else if (v !== undefined) h.set(k, v);
          }
          done({
            status: res.statusCode ?? 0,
            headers: h,
            body: res as AsyncIterable<Uint8Array>,
            cancel: () => res.destroy(),
          });
        },
      );
      r.on('error', (err) =>
        fail(
          req.signal.aborted
            ? new JmapTransportError('timeout', 'timed out')
            : new JmapTransportError(
                'network',
                `request failed: ${(err as NodeJS.ErrnoException).code ?? 'error'}`,
              ),
        ),
      );
      r.end(req.body);
    });
  };
}

/**
 * The whole body, at most `maxBytes`; past it the connection is dropped and `too_large` thrown. `onBytes` hears each
 * piece before it is kept, and refuses it by throwing.
 */
export async function readBody(
  res: JmapHttpResponse,
  maxBytes: number,
  signal: AbortSignal,
  onBytes?: (bytes: number) => void,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of res.body) {
      if (signal.aborted) throw new JmapTransportError('timeout', 'timed out');
      size += chunk.byteLength;
      if (size > maxBytes) throw new JmapTransportError('too_large', 'response too large');
      onBytes?.(chunk.byteLength);
      chunks.push(chunk);
    }
  } catch (err) {
    res.cancel();
    if (err instanceof JmapTransportError || err instanceof BudgetExceededError) throw err;
    throw new JmapTransportError(signal.aborted ? 'timeout' : 'network', 'response body failed');
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}
