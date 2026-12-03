// What a user-supplied CalDAV or CardDAV server may be, beyond the private-host switch.
// `allow_private_hosts` (or ALLOW_PRIVATE_IMAP_HOSTS) lets people reach a server on the instance's own network,
// for a self-hosted Radicale or Nextcloud. It never opens:
// - loopback, link-local, the unspecified address, multicast and broadcast, and the known cloud metadata
//   addresses (169.254.169.254, fd00:ec2::254, 168.63.129.16 and the others), in any spelling that carries
//   one of them (the IPv6 forms are read by core's ipv4CarriedBy, the parser of the blocked ranges);
// - on a private address, any port but the usual DAV ones (80, 443, 5232, 8008, 8443) and the ones the admin
//   lists in PLIMAIL_DAV_PRIVATE_PORTS, and never the port this server listens on (PORT).
// A public address keeps any port: the rule is about the instance's own network.
// Mail servers (IMAP, SMTP, ManageSieve) get the same never-reachable list (mailTargetRefusal), without the
// port rule, which the mail host policy has its own way.
import { BlockList, isIPv4, isIPv6 } from 'node:net';
import { ipv4CarriedBy, isBlockedAddress } from '@plimail/core';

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
  ['168.63.129.16', 32], // platform endpoint (Azure), a public-range address
] as const) {
  never4.addSubnet(net, bits, 'ipv4');
}

const LOOPBACK6 = new BlockList();
LOOPBACK6.addAddress('::1', 'ipv6');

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

function loopback(ip: string): boolean {
  const address = ip.trim().split('%')[0] as string;
  if (isIPv4(address)) return address.startsWith('127.');
  if (!isIPv6(address)) return false;
  const v4 = ipv4CarriedBy(address);
  if (v4) return v4.startsWith('127.');
  return LOOPBACK6.check(address, 'ipv6');
}

/**
 * True for an address no user-supplied server may be, whatever the instance allows: loopback, link-local,
 * unspecified, multicast, broadcast, cloud metadata. A string that is not an IP address is refused too.
 */
export function isNeverReachable(ip: string): boolean {
  const address = ip.trim().split('%')[0] as string;
  if (isIPv4(address)) return never4.check(address, 'ipv4');
  if (!isIPv6(address)) return true;
  const v4 = ipv4CarriedBy(address);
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

/**
 * Loopback mail servers for the lab and the end-to-end stacks: PLIMAIL_LAB_LOOPBACK_MAIL_HOSTS=1, never
 * honoured when NODE_ENV is production (the container image sets it).
 */
export function labLoopbackMailHosts(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.PLIMAIL_LAB_LOOPBACK_MAIL_HOSTS;
  return env.NODE_ENV !== 'production' && (v === '1' || v === 'true');
}

export const MAIL_NEVER_REACHABLE = 'Host is a loopback, link-local or reserved address';

/**
 * The never-reachable list for a mail server (IMAP, SMTP, ManageSieve), applied whatever the private-host
 * switch says. Null means go ahead.
 */
export function mailTargetRefusal(
  addresses: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const lab = labLoopbackMailHosts(env);
  for (const a of addresses) {
    if (lab && loopback(a)) continue;
    if (isNeverReachable(a)) return MAIL_NEVER_REACHABLE;
  }
  return null;
}

/** mailTargetRefusal on a host name: reserved names, literals (inet_aton forms too), then its addresses. */
export async function mailHostRefusal(
  hostname: string,
  resolve: (host: string) => Promise<string[]>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  if (labLoopbackMailHosts(env)) {
    let h = hostname.trim().toLowerCase();
    if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
    if (isIPv4(h) || isIPv6(h)) return mailTargetRefusal([h], env);
    const name = h.replace(/\.+$/, '');
    if (name === 'localhost') return null;
    return mailTargetRefusal(await resolve(name).catch(() => [] as string[]), env);
  }
  return neverReachableHost(hostname, resolve);
}
