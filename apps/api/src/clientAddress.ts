// The caller's address, for rate limits and the security log. One function for every route, so a
// limit cannot be dodged on one route by a header another route ignores.
import type { Context } from 'hono';
import { isPrivateAddress } from './accounts/hosts.ts';
import type { AppEnv } from './env.ts';

/**
 * Express's `req.ip` with `trust proxy` set to a number of hops: the chain is the socket address
 * followed by the `X-Forwarded-For` entries read from the right; the first `hops` entries are our
 * own proxies, the next one is the client. Entries further left are written by the client and never
 * read, so a forged `X-Forwarded-For` cannot pick the address. With `hops` = 0 the header is ignored.
 */
export function resolveClientAddress(socket: string, forwardedFor: string | undefined, hops: number): string {
  if (hops <= 0 || !forwardedFor) return socket;
  const forwarded = forwardedFor
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .reverse();
  if (forwarded.length === 0) return socket;
  const chain = [socket, ...forwarded];
  return chain[Math.min(hops, chain.length - 1)] ?? socket;
}

/** The address of the request: the socket's, or the client's behind `TRUST_PROXY_HOPS` proxies. */
export function clientAddress(c: Context<AppEnv>): string {
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  const socket = env?.incoming?.socket?.remoteAddress ?? '';
  return resolveClientAddress(socket, c.req.header('x-forwarded-for'), c.get('deps').config.trustProxyHops);
}

type WarnLog = { warn: (obj: object, msg: string) => void };

/**
 * A middleware that logs one warning, the first time a request carries `X-Forwarded-For` over a socket that is
 * neither private nor loopback while `TRUST_PROXY_HOPS` > 0: a proxy of ours sits on a private network, so this
 * looks like the API reached directly, where anyone can forge the header and pick the address that rate limits
 * and the security log see. The default of 1 stays (production runs behind a proxy); this only says so.
 */
export function warnOnExposedProxyTrust(
  log: WarnLog,
  hops: number,
): (c: Context<AppEnv>, next: () => Promise<void>) => Promise<void> {
  let warned = false;
  return async (c, next) => {
    if (!warned && hops > 0 && c.req.header('x-forwarded-for')) {
      const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
      const socket = env?.incoming?.socket?.remoteAddress;
      if (socket && !isPrivateAddress(socket)) {
        warned = true;
        log.warn(
          { socket, hops },
          'X-Forwarded-For received from a public address while TRUST_PROXY_HOPS > 0: the API looks directly exposed, so the header can be forged; set TRUST_PROXY_HOPS=0 or put it behind a proxy',
        );
      }
    }
    await next();
  };
}
