// Outbound HTTPS to third parties named by an email: the remote image proxy (mail.getImage) and the
// one-click unsubscribe POST (mail.unsubscribe). The sender of an email chooses these URLs, so every
// connection is guarded the same way, whatever the instance allows for mail servers:
// - https only, on every hop;
// - the host as written is checked first (reserved names, IP literals in any spelling the resolver
//   accepts: inet_aton forms, IPv4-mapped, 6to4, NAT64, Teredo; policy of accounts/hosts.ts);
// - the name is then resolved here, every address must be public, and the socket is opened to the
//   address that was checked (no second lookup, so DNS rebinding cannot swap it); TLS still verifies
//   the certificate against the host name;
// - each redirect goes through the same checks, at most MAX_REDIRECTS of them;
// - no cookie, no referrer, a deadline for the answer to start and one for the whole exchange, and
//   a byte cap on the body.
// One exception, for sender favicons only (`lenient`): plain http is allowed too and the TLS certificate is
// not verified, since a favicon is a public picture and many small sites serve it over a broken or missing
// certificate. The address checks above stay on every hop. The link previews of the chat (`plainHttp`) read http
// pages too, with the certificate of an https one verified as usual.
// DNS and the transport are injected: tests never touch the network.
import { promises as dnsPromises } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { isBlockedAddress, netMeter } from '@plimail/core';
import { validateHostLiteral } from '../accounts/hosts.ts';

export type ResolvedAddress = { address: string; family: 4 | 6 };

/** Every address a name resolves to (as the connection would see them). */
export type Resolve = (host: string) => Promise<ResolvedAddress[]>;

export type TransportRequest = {
  url: URL;
  /** The checked address the socket must connect to. */
  address: ResolvedAddress;
  method: OutboundMethod;
  headers: Record<string, string>;
  body?: string | Uint8Array;
  signal: AbortSignal;
  /** The TLS certificate is not verified (`lenient` requests only). */
  insecureTls?: boolean;
};

export type TransportResponse = {
  status: number;
  headers: Headers;
  body: AsyncIterable<Uint8Array>;
  /** Stops reading and releases the connection. */
  cancel(): void;
};

/** PROPFIND: the CalDAV and CardDAV discovery (davDiscovery/discover.ts), never with redirects followed. */
export type OutboundMethod = 'GET' | 'POST' | 'PROPFIND';

/** One HTTP exchange, no redirect handling. */
export type Transport = (req: TransportRequest) => Promise<TransportResponse>;

export type Outbound = { resolve: Resolve; transport: Transport };

export class OutboundError extends Error {
  override name = 'OutboundError';
  readonly reason: 'blocked' | 'protocol' | 'redirects' | 'timeout' | 'network' | 'too_large';

  constructor(reason: OutboundError['reason'], message: string) {
    super(message);
    this.reason = reason;
  }
}

export const MAX_REDIRECTS = 5;

export type GuardedRequest = {
  method: OutboundMethod;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  /** The answer (status line and headers) must arrive within this time. */
  headersTimeoutMs: number;
  /** The whole exchange, body included, must end within this time. */
  timeoutMs: number;
  /** Aborts the exchange (the client went away); reported as a timeout. */
  signal?: AbortSignal;
  /**
   * false: a redirect is not followed but answered as is (status 3xx). For requests that carry a
   * credential, which must not be repeated to another host.
   */
  followRedirects?: boolean;
  /**
   * Sender favicons only: http is allowed on every hop as well as https, and the TLS certificate is not
   * verified. The address checks (public addresses only, pinned socket) still apply.
   */
  lenient?: boolean;
  /** http is allowed on every hop as well as https; a certificate is still verified (chat link previews). */
  plainHttp?: boolean;
  /** Asked on every hop, redirects included, before the name is even resolved: false refuses the address. */
  allow?: (url: URL) => boolean;
  /**
   * Any port, not only 80 and 443: for an address the user or the administrator typed. An address a mail's
   * sender chose (images, favicons, unsubscribe links) must not make this server knock on others' services.
   */
  anyPort?: boolean;
  /** Redirects followed at most (default MAX_REDIRECTS). */
  maxRedirects?: number;
};

export type GuardedResponse = {
  status: number;
  headers: Headers;
  /** The final URL, after redirects. */
  url: string;
  /** Reads the body, at most `maxBytes`; throws OutboundError('too_large') past it. */
  read(maxBytes: number): Promise<Uint8Array>;
  /** The body as it arrives, at most `maxBytes` in all; throws OutboundError like `read`. */
  stream(maxBytes: number): AsyncIterable<Uint8Array>;
  /** Reads at most the first `maxBytes` of the body and drops the rest (no error past it). */
  readPrefix(maxBytes: number): Promise<Uint8Array>;
  cancel(): void;
};

/** The host checks: literal form first, then every resolved address. Returns the address to use. */
export async function checkedAddress(url: URL, resolve: Resolve): Promise<ResolvedAddress> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (validateHostLiteral(host)) throw new OutboundError('blocked', 'host not allowed');
  const family = isIP(host);
  if (family === 4 || family === 6) {
    if (isBlockedAddress(host)) throw new OutboundError('blocked', 'host not allowed');
    return { address: host, family };
  }
  let addresses: ResolvedAddress[];
  try {
    addresses = await resolve(host);
  } catch {
    throw new OutboundError('network', 'host not found');
  }
  const first = addresses[0];
  if (!first) throw new OutboundError('network', 'host not found');
  if (addresses.some((a) => isBlockedAddress(a.address))) {
    throw new OutboundError('blocked', 'host resolves to a private or reserved address');
  }
  return first;
}

/** `task`, or a timeout as soon as the deadline passes: a name server that never answers holds nobody. */
async function untilAborted<T>(task: Promise<T>, deadline: AbortSignal): Promise<T> {
  let stop = () => {};
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(new OutboundError('timeout', 'timed out'));
    if (deadline.aborted) stop();
    else deadline.addEventListener('abort', stop, { once: true });
  });
  try {
    return await Promise.race([task, aborted]);
  } finally {
    deadline.removeEventListener('abort', stop);
  }
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** An HTTPS request that refuses private and reserved addresses on every hop. */
export async function guardedFetch(
  outbound: Outbound,
  target: string,
  opts: GuardedRequest,
): Promise<GuardedResponse> {
  const deadline = opts.signal
    ? AbortSignal.any([AbortSignal.timeout(opts.timeoutMs), opts.signal])
    : AbortSignal.timeout(opts.timeoutMs);
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    throw new OutboundError('protocol', 'invalid URL');
  }
  let method = opts.method;
  let body = opts.body;
  for (let hop = 0; ; hop++) {
    const plainOk = (opts.lenient === true || opts.plainHttp === true) && url.protocol === 'http:';
    if (url.protocol !== 'https:' && !plainOk) throw new OutboundError('protocol', 'only https is fetched');
    if (url.username || url.password) throw new OutboundError('protocol', 'credentials in URL');
    // the scheme's own port reads as ''
    if (!opts.anyPort && url.port !== '' && url.port !== '80' && url.port !== '443')
      throw new OutboundError('blocked', 'port not allowed');
    if (opts.allow && !opts.allow(url)) throw new OutboundError('blocked', 'address not allowed');
    const address = await untilAborted(checkedAddress(url, outbound.resolve), deadline);
    if (deadline.aborted) throw new OutboundError('timeout', 'timed out');
    netMeter.count('https', url.hostname, method);
    const headersDeadline = AbortSignal.timeout(opts.headersTimeoutMs);
    let res: TransportResponse;
    try {
      res = await outbound.transport({
        url,
        address,
        method,
        headers: opts.headers ?? {},
        body,
        signal: AbortSignal.any([deadline, headersDeadline]),
        insecureTls: opts.lenient === true,
      });
    } catch (err) {
      if (deadline.aborted || headersDeadline.aborted) throw new OutboundError('timeout', 'timed out');
      throw err instanceof OutboundError ? err : new OutboundError('network', 'request failed');
    }
    const location = res.headers.get('location');
    if (REDIRECTS.has(res.status) && location && opts.followRedirects !== false) {
      res.cancel();
      if (hop >= (opts.maxRedirects ?? MAX_REDIRECTS))
        throw new OutboundError('redirects', 'too many redirects');
      try {
        url = new URL(location, url);
      } catch {
        throw new OutboundError('protocol', 'invalid redirect');
      }
      // As browsers do: 307 and 308 repeat the request, the others turn it into a GET.
      if (res.status !== 307 && res.status !== 308) {
        method = 'GET';
        body = undefined;
      }
      continue;
    }
    return {
      status: res.status,
      headers: res.headers,
      url: url.toString(),
      cancel: () => res.cancel(),
      read: (maxBytes) => readLimited(res, maxBytes, deadline),
      stream: (maxBytes) => streamLimited(res, maxBytes, deadline),
      readPrefix: (maxBytes) => readLimited(res, maxBytes, deadline, true),
    };
  }
}

async function* streamLimited(
  res: TransportResponse,
  maxBytes: number,
  deadline: AbortSignal,
): AsyncIterable<Uint8Array> {
  let size = 0;
  let ended = false;
  try {
    for await (const chunk of res.body) {
      if (deadline.aborted) throw new OutboundError('timeout', 'timed out');
      size += chunk.byteLength;
      if (size > maxBytes) throw new OutboundError('too_large', 'body too large');
      yield chunk;
    }
    ended = true;
  } catch (err) {
    if (err instanceof OutboundError) throw err;
    throw new OutboundError(deadline.aborted ? 'timeout' : 'network', 'body failed');
  } finally {
    // An error, or a reader that stopped early: the connection is not read to its end.
    if (!ended) res.cancel();
  }
}

async function readLimited(
  res: TransportResponse,
  maxBytes: number,
  deadline: AbortSignal,
  truncate = false,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of res.body) {
      if (deadline.aborted) throw new OutboundError('timeout', 'timed out');
      if (truncate && size + chunk.byteLength >= maxBytes) {
        chunks.push(chunk.subarray(0, maxBytes - size));
        size = maxBytes;
        res.cancel();
        break;
      }
      size += chunk.byteLength;
      if (size > maxBytes) throw new OutboundError('too_large', 'body too large');
      chunks.push(chunk);
    }
  } catch (err) {
    res.cancel();
    if (err instanceof OutboundError) throw err;
    throw new OutboundError(deadline.aborted ? 'timeout' : 'network', 'body failed');
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

// ── The real network ─────────────────────────────────────────────────────────

/** getaddrinfo, every address: what a plain connection would use (it reads /etc/hosts too). */
export const systemResolve: Resolve = async (host) => {
  const found = await dnsPromises.lookup(host, { all: true, verbatim: true });
  return found.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }));
};

/**
 * node:https, connected to the checked address (TLS SNI and certificate still use the host name); node:http
 * for the plain URLs a lenient request allows.
 */
export const httpsTransport: Transport = (req) =>
  new Promise((resolve, reject) => {
    const plain = req.url.protocol === 'http:';
    const send = (plain ? httpRequest : request) as typeof request;
    const r = send(
      req.url,
      {
        ...(plain ? {} : { rejectUnauthorized: req.insecureTls !== true }),
        method: req.method,
        headers:
          req.body !== undefined
            ? { ...req.headers, 'Content-Length': String(Buffer.byteLength(req.body)) }
            : req.headers,
        signal: req.signal,
        // The socket goes to the address that was checked, never to a second answer of the resolver.
        lookup: ((_host: string, options: { all?: boolean }, cb: (...args: unknown[]) => void) => {
          if (options?.all) cb(null, [{ address: req.address.address, family: req.address.family }]);
          else cb(null, req.address.address, req.address.family);
        }) as never,
        agent: false,
      },
      (res) => {
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (Array.isArray(v)) for (const one of v) headers.append(k, one);
          else if (v !== undefined) headers.set(k, v);
        }
        resolve({
          status: res.statusCode ?? 0,
          headers,
          body: res as AsyncIterable<Uint8Array>,
          cancel: () => res.destroy(),
        });
      },
    );
    r.on('error', reject);
    r.end(req.body);
  });

export const systemOutbound = (): Outbound => ({ resolve: systemResolve, transport: httpsTransport });
