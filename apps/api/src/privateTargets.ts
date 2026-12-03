// What a user-supplied CalDAV or CardDAV server may be, beyond the private-host switch.
// `allow_private_hosts` (or ALLOW_PRIVATE_IMAP_HOSTS) lets people reach a server on the instance's own network,
// for a self-hosted Radicale or Nextcloud. It never opens:
// - loopback, link-local, the unspecified address, multicast and broadcast, and the known cloud metadata
//   addresses (169.254.169.254, fd00:ec2::254 and the others), in any spelling that carries one of them;
// - on a private address, any port but the usual DAV ones (80, 443, 5232, 8008, 8443) and the ones the admin
//   lists in PLIMAIL_DAV_PRIVATE_PORTS, and never the port this server listens on (PORT).
// A public address keeps any port: the rule is about the instance's own network.
import { BlockList, isIPv4, isIPv6 } from 'node:net';
import { isBlockedAddress } from '@plimail/core';

/** The ports a DAV server on a private address may use without the admin listing more. */
export const DAV_PRIVATE_PORTS: readonly number[] = [80, 443, 5232, 8008, 8443];

const never4 = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], // unspecified, "this network"
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, metadata at 169.254.169.254
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved and broadcast
  ['100.100.100.200', 32], // metadata (Alibaba Cloud)
  ['192.0.0.192', 32], // metadata (Oracle Cloud)
] as const) {
  never4.addSubnet(net, bits, 'ipv4');
}

const never6 = new BlockList();
for (const [net, bits] of [
  ['::', 96], // unspecified, loopback, IPv4-compatible
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local, deprecated
  ['ff00::', 8], // multicast
  ['fd00:ec2::254', 128], // metadata (AWS, IPv6)
  ['64:ff9b:1::', 48], // local-use NAT64: the carried address cannot be read back reliably
  ['2001::', 32], // Teredo: tunnels to an arbitrary IPv4 address
] as const) {
  never6.addSubnet(net, bits, 'ipv6');
}

/** The eight 16-bit groups of a valid IPv6 address, whatever its spelling. */
function groups(ip: string): number[] {
  let text = ip;
  const tail = text.slice(text.lastIndexOf(':') + 1);
  if (isIPv4(tail)) {
    const [a, b, c, d] = tail.split('.').map(Number) as [number, number, number, number];
    text = `${text.slice(0, -tail.length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const parse = (s: string) => (s ? s.split(':').map((g) => Number.parseInt(g, 16)) : []);
  const [head = '', rest] = text.split('::');
  if (rest === undefined) return parse(head);
  const hi = parse(head);
  const lo = parse(rest);
  return [...hi, ...new Array<number>(8 - hi.length - lo.length).fill(0), ...lo];
}

const dotted = (hi: number, lo: number) => `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;

/** The IPv4 address an IPv6 form hands traffic to: mapped, translated, 6to4, well-known NAT64. */
function carriedIPv4(g: number[]): string | null {
  const at = (i: number) => g[i] as number;
  const zero = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  if (zero(0, 5) && at(5) === 0xffff) return dotted(at(6), at(7));
  if (zero(0, 4) && at(4) === 0xffff && at(5) === 0) return dotted(at(6), at(7));
  if (at(0) === 0x2002) return dotted(at(1), at(2));
  if (at(0) === 0x64 && at(1) === 0xff9b && zero(2, 6)) return dotted(at(6), at(7));
  return null;
}

function loopback(ip: string): boolean {
  const address = ip.trim().split('%')[0] as string;
  if (isIPv4(address)) return address.startsWith('127.');
  if (!isIPv6(address)) return false;
  const g = groups(address);
  const v4 = carriedIPv4(g);
  if (v4) return v4.startsWith('127.');
  return g.slice(0, 7).every((x) => x === 0) && g[7] === 1;
}

/**
 * True for an address no user-supplied server may be, whatever the instance allows: loopback, link-local,
 * unspecified, multicast, broadcast, cloud metadata. A string that is not an IP address is refused too.
 */
export function isNeverReachable(ip: string): boolean {
  const address = ip.trim().split('%')[0] as string;
  if (isIPv4(address)) return never4.check(address, 'ipv4');
  if (!isIPv6(address)) return true;
  const v4 = carriedIPv4(groups(address));
  if (v4 !== null) return never4.check(v4, 'ipv4');
  return never6.check(address, 'ipv6');
}

/** Which ports a private address may use, and a test-only way to reach a loopback test server. */
export type TargetRule = {
  portAllowed(port: number): boolean;
  /** Tests only: a throwaway server on 127.0.0.1. Never set by production code. */
  allowLoopback?: boolean;
};

/** Parses PLIMAIL_DAV_PRIVATE_PORTS: comma-separated ports, anything else ignored. */
export function parsePortList(raw: string | undefined): number[] {
  return (raw ?? '')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 65535);
}

/** The production rule: the DAV ports and the admin's list, never this server's own port. */
export function davTargetRule(env: NodeJS.ProcessEnv = process.env): TargetRule {
  const own = Number(env.PORT ?? 3000);
  const allowed = new Set([...DAV_PRIVATE_PORTS, ...parsePortList(env.PLIMAIL_DAV_PRIVATE_PORTS)]);
  return { portAllowed: (port) => port !== own && allowed.has(port) };
}

export const NEVER_REACHABLE = 'Host is a loopback, link-local or reserved address';
export const PRIVATE_PORT_REFUSED = 'This port is not allowed for a server on a private address';

/**
 * The verdict on the addresses a DAV connection would use, on top of the private-host switch (which the
 * caller applies): null means go ahead. `port` is the port the connection would use.
 */
export function davTargetRefusal(
  addresses: readonly string[],
  port: number,
  rule: TargetRule = davTargetRule(),
): string | null {
  for (const a of addresses) {
    if (rule.allowLoopback && loopback(a)) continue;
    if (isNeverReachable(a)) return NEVER_REACHABLE;
  }
  if (addresses.some((a) => isBlockedAddress(a)) && !rule.portAllowed(port)) return PRIVATE_PORT_REFUSED;
  return null;
}

/** The port a URL connects to. */
export const urlPort = (url: URL): number =>
  url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;

/**
 * The host-name side of the rule, for the early check of a server URL: a reserved name, a literal or any
 * resolved address that is never reachable. Null when the host passes (or does not resolve: the
 * connection, checked again on the address it uses, fails later).
 */
export async function neverReachableHost(
  hostname: string,
  resolve: (host: string) => Promise<string[]>,
): Promise<string | null> {
  let h = hostname.trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  const name = h.replace(/\.+$/, '');
  if (name === 'localhost' || name.endsWith('.localhost')) return NEVER_REACHABLE;
  let literal: string | null = isIPv4(h) || isIPv6(h) ? h : null;
  if (!literal && /^[0-9a-fx.]+$/.test(h)) {
    // inet_aton forms (2130706433, 0x7f.1): read them the way the resolver would.
    try {
      const parsed = new URL(`http://${h}/`).hostname;
      if (isIPv4(parsed)) literal = parsed;
    } catch {
      // Not an address.
    }
  }
  if (literal) return isNeverReachable(literal) ? NEVER_REACHABLE : null;
  const addresses = await resolve(name).catch(() => [] as string[]);
  return addresses.some(isNeverReachable) ? NEVER_REACHABLE : null;
}

/** A DAV transport's `validateHost` with the never-reachable addresses refused even when private ones pass. */
export function withNeverReachable(
  validate: (hostname: string, opts: { allowPrivate: boolean }) => Promise<string | null>,
  resolve: (host: string) => Promise<string[]>,
): (hostname: string, opts: { allowPrivate: boolean }) => Promise<string | null> {
  return async (hostname, opts) =>
    (await validate(hostname, opts)) ?? (opts.allowPrivate ? neverReachableHost(hostname, resolve) : null);
}
