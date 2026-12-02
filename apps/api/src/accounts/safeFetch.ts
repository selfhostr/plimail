// Reads a small text document over HTTPS for the autodiscovery. Every connection, the first and each
// redirect hop, is checked: the name is resolved here, every address must be public (unless the instance
// allows private hosts) and the socket is pinned to the address that was checked, so DNS cannot answer
// differently between the check and the connection.
import dns from 'node:dns';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { isBlockedAddress } from '@plimail/core';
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
      const first = addresses[0];
      if (!first) return callback(Object.assign(new Error('No address'), { code: 'ENOTFOUND' }));
      if (options?.all) return callback(null, addresses);
      callback(null, first.address, first.family);
    });
  };
}

function once(
  url: URL,
  allowPrivate: boolean,
  timeoutMs: number,
  maxBytes: number,
): Promise<{ status: number; location?: string; body?: string }> {
  return new Promise((resolve, reject) => {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) && !allowPrivate && validateHostLiteral(host)) {
      return reject(new Error('Host is a private or reserved IP address'));
    }
    const req = request(
      url,
      {
        method: 'GET',
        headers: { Accept: 'application/xml, text/xml;q=0.9', 'User-Agent': 'plimail-autoconfig' },
        lookup: guardedLookup(allowPrivate) as never,
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          return resolve({ status, location: res.headers.location });
        }
        const length = Number(res.headers['content-length']);
        if (status !== 200 || (Number.isFinite(length) && length > maxBytes)) {
          res.destroy();
          return resolve({ status: status === 200 ? 413 : status });
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            res.destroy();
            return resolve({ status: 413 });
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve({ status, body: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

export const fetchTextSafe: FetchText = async (url, { allowPrivate }) => {
  const deadline = Date.now() + FETCH_TIMEOUT_MS;
  try {
    let current = new URL(url);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (current.protocol !== 'https:') return null;
      const left = deadline - Date.now();
      if (left <= 0) return null;
      const res = await once(current, allowPrivate, left, FETCH_MAX_BYTES);
      if (res.status >= 300 && res.status < 400 && res.location) {
        current = new URL(res.location, current);
        continue;
      }
      return res.status === 200 ? (res.body ?? null) : null;
    }
    return null;
  } catch {
    return null;
  }
};
