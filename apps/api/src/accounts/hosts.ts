// Host and port policy for mail servers (specs/api/accounts.md#ports-and-hosts-policy): a host that is
// local, private or reserved is refused unless the instance allows it, by its literal form and by what
// its name resolves to.
import { isIPv4, isIPv6 } from 'node:net';
import { domainToASCII } from 'node:url';

/** Resolves the A and AAAA records of a name. Injected so tests never touch the network. */
export type HostResolver = (host: string) => Promise<string[]>;

function ipv4ToLong(ip: string): number {
  const p = ip.split('.').map(Number) as [number, number, number, number];
  return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0;
}

function inCidr(ip: string, base: string, bits: number): boolean {
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipv4ToLong(ip) & mask) >>> 0 === (ipv4ToLong(base) & mask) >>> 0;
}

const RESERVED_V4: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

function isPrivateIPv4(ip: string): boolean {
  return ip === '255.255.255.255' || RESERVED_V4.some(([base, bits]) => inCidr(ip, base, bits));
}

/** The eight 16-bit groups of an IPv6 address, whatever its spelling (::1, ::ffff:7f00:1, ::ffff:127.0.0.1). */
function ipv6Groups(ip: string): number[] {
  let h = ip.split('%')[0] as string;
  const tail = h.slice(h.lastIndexOf(':') + 1);
  if (isIPv4(tail)) {
    const n = ipv4ToLong(tail);
    h = `${h.slice(0, -tail.length)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head = '', rest] = h.split('::');
  const groups = (s: string) => (s ? s.split(':').map((g) => Number.parseInt(g, 16)) : []);
  if (rest === undefined) return groups(head);
  const hi = groups(head);
  const lo = groups(rest);
  return [...hi, ...new Array<number>(8 - hi.length - lo.length).fill(0), ...lo];
}

function isPrivateIPv6(ip: string): boolean {
  const g = ipv6Groups(ip);
  const at = (i: number) => g[i] as number;
  const zero = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  const embedded = (i: number) => `${at(i) >> 8}.${at(i) & 0xff}.${at(i + 1) >> 8}.${at(i + 1) & 0xff}`;
  // ::/96: unspecified, loopback and the IPv4-compatible forms.
  if (zero(0, 6)) return true;
  // fc00::/7 unique local, fe80::/10 link-local, fec0::/10 site-local (deprecated), ff00::/8 multicast.
  if ((at(0) & 0xfe00) === 0xfc00 || (at(0) & 0xffc0) === 0xfe80) return true;
  if ((at(0) & 0xffc0) === 0xfec0 || (at(0) & 0xff00) === 0xff00) return true;
  // IPv4-mapped (::ffff:0:0/96) and IPv4-translated (::ffff:0:0:0/96) carry an IPv4 address: it must be public.
  if (zero(0, 5) && at(5) === 0xffff) return isPrivateIPv4(embedded(6));
  if (zero(0, 4) && at(4) === 0xffff && at(5) === 0) return isPrivateIPv4(embedded(6));
  // NAT64 well-known prefix 64:ff9b::/96 (RFC 6052).
  if (at(0) === 0x64 && at(1) === 0xff9b && zero(2, 6)) return isPrivateIPv4(embedded(6));
  // NAT64 local-use prefix 64:ff9b:1::/48 (RFC 8215). With a /48 prefix the IPv4 address sits in bits 48 to 63
  // and 72 to 87 (bits 64 to 71 are zero, RFC 6052 section 2.2). Anything else in the range is refused.
  if (at(0) === 0x64 && at(1) === 0xff9b && at(2) === 1) {
    if (at(4) >> 8 !== 0) return true;
    return isPrivateIPv4(`${at(3) >> 8}.${at(3) & 0xff}.${at(4) & 0xff}.${at(5) >> 8}`);
  }
  // 6to4 wraps an IPv4 address in bits 16 to 47.
  if (at(0) === 0x2002 && isPrivateIPv4(embedded(1))) return true;
  // 2001::/32 Teredo tunnels to arbitrary addresses, 2001:2::/48 benchmarking, 2001:db8::/32 and 3fff::/20 documentation.
  if (at(0) === 0x2001 && (at(1) === 0 || (at(1) === 2 && at(2) === 0) || at(1) === 0xdb8)) return true;
  if (at(0) === 0x3fff && (at(1) & 0xf000) === 0) return true;
  // 100::/64 discard-only, 5f00::/16 SRv6 SIDs.
  if (at(0) === 0x100 && zero(1, 4)) return true;
  if (at(0) === 0x5f00) return true;
  return false;
}

/** A private, loopback, link-local or otherwise reserved address, IPv4 or IPv6. */
export function isPrivateAddress(ip: string): boolean {
  if (isIPv4(ip)) return isPrivateIPv4(ip);
  if (isIPv6(ip.split('%')[0] as string)) return isPrivateIPv6(ip);
  return false;
}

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
  if (v4 && isPrivateIPv4(v4)) return PRIVATE;
  if (isIPv6(bare) && isPrivateIPv6(bare)) return PRIVATE;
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
  return addresses.some(isPrivateAddress) ? RESOLVES_PRIVATE : null;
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
