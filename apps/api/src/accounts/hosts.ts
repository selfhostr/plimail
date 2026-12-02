// Host and port policy for mail servers (specs/api/accounts.md#ports-and-hosts-policy): a host that is
// local, private or reserved is refused unless the instance allows it, by its literal form and by what
// its name resolves to. The ranges are core's `isBlockedAddress`, the one list shared with the engine.
import { isIPv4, isIPv6 } from 'node:net';
import { domainToASCII } from 'node:url';
import { isBlockedAddress } from '@plimail/core';

/** Resolves the A and AAAA records of a name. Injected so tests never touch the network. */
export type HostResolver = (host: string) => Promise<string[]>;

/** getaddrinfo reads 2130706433, 0x7f000001 or 127.1 as IPv4; the URL parser reads the same forms. */
function inetAtonIPv4(host: string): string | null {
  if (!/^[0-9a-fx.]+$/.test(host)) return null;
  try {
    const { hostname } = new URL(`http://${host}/`);
    return isIPv4(hostname) ? hostname : null;
  } catch {
    return null;
  }
}

const LOCAL = 'Host cannot be a local address';
const PRIVATE = 'Host cannot be a private or reserved IP address';
const RESOLVES_PRIVATE = 'Host resolves to a private or reserved IP address';
const BAD_HOST = 'Host is not a valid hostname';

/** Literal check: reserved names and IP literals. Returns the error text, or null when it passes. */
export function validateHostLiteral(host: string, opts: { allowPrivate?: boolean } = {}): string | null {
  if (!host || opts.allowPrivate) return null;
  let h = host.trim();
  // The resolver converts a non-ASCII host before it reads it: check the converted form.
  if (/[^\p{ASCII}]/u.test(h)) {
    h = domainToASCII(h);
    if (!h) return BAD_HOST;
  }
  h = h.toLowerCase();
  const name = h.replace(/\.+$/, '');
  if (name === 'localhost' || /\.(?:local|localhost|internal)$/.test(name)) return LOCAL;
  const bare = h.startsWith('[') && h.endsWith(']') ? h.slice(1, -1) : h;
  const v4 = isIPv4(bare) ? bare : inetAtonIPv4(bare);
  if (v4 && isBlockedAddress(v4)) return PRIVATE;
  if (isIPv6(bare) && isBlockedAddress(bare)) return PRIVATE;
  return null;
}

/** Literal check, then DNS: refused when any A or AAAA record is private. DNS errors are ignored. */
export async function validateHost(
  host: string,
  resolve: HostResolver,
  opts: { allowPrivate?: boolean } = {},
): Promise<string | null> {
  const literal = validateHostLiteral(host, opts);
  if (literal || opts.allowPrivate) return literal;
  const h = host.trim().toLowerCase();
  const bare = h.startsWith('[') && h.endsWith(']') ? h.slice(1, -1) : h;
  if (isIPv4(bare) || isIPv6(bare)) return null;
  let addresses: string[] = [];
  try {
    addresses = await resolve(bare);
  } catch {
    // The connection fails later.
  }
  return addresses.some(isBlockedAddress) ? RESOLVES_PRIVATE : null;
}

export const IMAP_PORTS: readonly number[] = [143, 993];
export const SMTP_PORTS: readonly number[] = [465, 587];

/** Port check: an integer from 1 to 65535, and on the allowed list unless `allowAny`. */
export function validatePort(port: unknown, allowed: readonly number[], allowAny: boolean): string | null {
  const n = Number(port);
  if (!Number.isInteger(n) || n < 1 || n > 65535) return `Port ${port} is not a valid port number`;
  if (allowAny) return null;
  return allowed.includes(n) ? null : `Port ${port} is not allowed. Allowed: ${allowed.join(', ')}`;
}

/** Hosts compare trimmed, lowercased and without trailing dots. */
export function sameHost(a: unknown, b: unknown): boolean {
  const norm = (h: unknown) =>
    String(h ?? '')
      .trim()
      .toLowerCase()
      .replace(/\.+$/, '');
  return norm(a) === norm(b);
}
