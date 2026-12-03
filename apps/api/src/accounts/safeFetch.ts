// Reads a small text document over HTTPS (the autodiscovery, the category lists). Every connection, the first and each
// redirect hop, is checked: the name is resolved here, every address must be public (unless the instance
// allows private hosts) and the socket is pinned to the address that was checked, so DNS cannot answer
// differently between the check and the connection.
import dns from 'node:dns';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { isBlockedAddress } from '@plimail/core';
import { davTargetRefusal, urlPort } from '../privateTargets.ts';
import { validateHostLiteral } from './hosts.ts';

export const FETCH_TIMEOUT_MS = 6000;
export const FETCH_MAX_BYTES = 256 * 1024;
const MAX_REDIRECTS = 3;

/** Fetches a URL as text; null for any failure (refused, slow, too large, not 200). Injected in tests. */
export type FetchText = (url: string, opts: { allowPrivate: boolean }) => Promise<string | null>;

type LookupCallback = (err: Error | null, address?: string | dns.LookupAddress[], family?: number) => void;

export function guardedLookup(
  allowPrivate: boolean,
  resolve: typeof dns.lookup = dns.lookup,
  timeoutMs = 15_000,
  port = 443,
) {
  return (hostname: string, options: dns.LookupOptions, cb0: LookupCallback): void => {
    // INV-18: a resolver that never answers fails the request after 15 s
    let done = false;
    const timer = setTimeout(() => {
      done = true;
      cb0(Object.assign(new Error('Host resolution timed out'), { code: 'ETIMEOUT' }));
    }, timeoutMs);
    const callback: LookupCallback = (...args) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      cb0(...args);
    };
    resolve(hostname, { all: true }, (err, addresses) => {
      if (err) return callback(err);
      if (!allowPrivate && addresses.some((a) => isBlockedAddress(a.address))) {
        return callback(
          Object.assign(new Error('Host resolves to a private or reserved IP address'), {
            code: 'ERR_BLOCKED_PRIVATE_IP',
          }),
        );
      }
      // Even when private hosts are allowed: never loopback, link-local or metadata, usual ports only.
      const refusal = davTargetRefusal(
        addresses.map((a) => a.address),
        port,
      );
      if (refusal) return callback(Object.assign(new Error(refusal), { code: 'ERR_BLOCKED_PRIVATE_IP' }));
      const first = addresses[0];
      if (!first) return callback(Object.assign(new Error('No address'), { code: 'ENOTFOUND' }));
      if (options?.all) return callback(null, addresses);
      callback(null, first.address, first.family);
    });
  };
}

type Hop = { status: number; location?: string; body?: string; tooLarge?: true };

function once(
  url: URL,
  allowPrivate: boolean,
  timeoutMs: number,
  maxBytes: number,
  headers: Record<string, string>,
): Promise<Hop> {
  return new Promise<Hop>((resolve, reject) => {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) && !allowPrivate && validateHostLiteral(host)) {
      return reject(new Error('Host is a private or reserved IP address'));
    }
    if (isIP(host)) {
      const refusal = davTargetRefusal([host], urlPort(url));
      if (refusal) return reject(new Error(refusal));
    }
    const req = request(
      url,
      {
        method: 'GET',
        headers,
        lookup: guardedLookup(allowPrivate, undefined, undefined, urlPort(url)) as never,
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          return resolve({ status, location: res.headers.location });
        }
        const length = Number(res.headers['content-length']);
        if (status !== 200) {
          res.destroy();
          return resolve({ status });
        }
        if (Number.isFinite(length) && length > maxBytes) {
          res.destroy();
          return resolve({ status, tooLarge: true });
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            res.destroy();
            return resolve({ status, tooLarge: true });
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve({ status, body: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      },
    );
    // `timeout` only bounds a silent socket: a server sending a byte now and then would never trip it.
    // The deadline bounds the whole hop, headers and body.
    const deadline = setTimeout(() => req.destroy(new Error('timeout')), timeoutMs);
    req.on('close', () => clearTimeout(deadline));
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

/** What `fetchTextChecked` got: the text, or why not, in words the user may be shown. */
export type FetchOutcome = { ok: true; text: string } | { ok: false; error: string };

export type FetchCheckedOptions = {
  allowPrivate: boolean;
  /** For the whole fetch, redirects included. */
  timeoutMs: number;
  maxBytes: number;
  headers: Record<string, string>;
};

/**
 * HTTPS GET of a text document, every hop checked (see the top of the file), at most 3 redirects. Never
 * throws: a failure is `{ ok: false, error }` (`HTTP <status>`, `Response too large`, `Request timed out`,
 * `URL host not allowed`, `URL must use HTTPS`, or the network error's text).
 */
export async function fetchTextChecked(url: string, opts: FetchCheckedOptions): Promise<FetchOutcome> {
  const deadline = Date.now() + opts.timeoutMs;
  const timedOut = { ok: false, error: 'Request timed out' } as const;
  try {
    let current = new URL(url);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (current.protocol !== 'https:') return { ok: false, error: 'URL must use HTTPS' };
      const left = deadline - Date.now();
      if (left <= 0) return timedOut;
      const res = await once(current, opts.allowPrivate, left, opts.maxBytes, opts.headers);
      if (res.status >= 300 && res.status < 400 && res.location) {
        current = new URL(res.location, current);
        continue;
      }
      if (res.tooLarge) {
        return { ok: false, error: `Response too large (max ${Math.floor(opts.maxBytes / 1024)} KB)` };
      }
      if (res.status !== 200) return { ok: false, error: `HTTP ${res.status}` };
      return { ok: true, text: res.body ?? '' };
    }
    return { ok: false, error: 'Too many redirects' };
  } catch (err) {
    const e = err as { code?: string; message?: string };
    if (e.message === 'timeout') return timedOut;
    if (e.code === 'ERR_BLOCKED_PRIVATE_IP' || e.message === 'Host is a private or reserved IP address') {
      return { ok: false, error: 'URL host not allowed' };
    }
    return { ok: false, error: e.message || 'Request failed' };
  }
}

const AUTOCONFIG_HEADERS = { Accept: 'application/xml, text/xml;q=0.9', 'User-Agent': 'plimail-autoconfig' };

export const fetchTextSafe: FetchText = async (url, { allowPrivate }) => {
  const out = await fetchTextChecked(url, {
    allowPrivate,
    timeoutMs: FETCH_TIMEOUT_MS,
    maxBytes: FETCH_MAX_BYTES,
    headers: AUTOCONFIG_HEADERS,
  });
  return out.ok ? out.text : null;
};
