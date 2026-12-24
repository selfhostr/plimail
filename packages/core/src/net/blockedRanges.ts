// The one list of addresses a user-supplied host must never reach: private, loopback, link-local, shared,
// multicast, reserved, documentation and benchmarking ranges, and every IPv6 form that carries one of those
// IPv4 addresses. It is the union of what the SSRF guards of apps/api and packages/imap used to block, each
// with its own copy, and the copies had drifted apart.
import { BlockList, isIPv4, isIPv6 } from 'node:net';

const v4 = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, cloud metadata at 169.254.169.254
  ['172.16.0.0', 12],
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.88.99.0', 24], // 6to4 relay anycast
  ['192.168.0.0', 16],
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, and 255.255.255.255 broadcast
] as const) {
  v4.addSubnet(net, bits, 'ipv4');
}

const v6 = new BlockList();
for (const [net, bits] of [
  ['::', 96], // unspecified, loopback, and the deprecated IPv4-compatible form
  // NAT64, well-known (RFC 6052) and local-use (RFC 8215) prefixes: whatever IPv4 address they carry, the
  // translator is a gateway on the instance's own network, and 64:ff9b::a9fe:a9fe is the metadata service.
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64], // discard-only
  ['2001::', 32], // Teredo tunnels to an arbitrary IPv4 address
  ['2001:2::', 48], // benchmarking
  ['2001:db8::', 32], // documentation
  ['3fff::', 20], // documentation (RFC 9637)
  ['5f00::', 16], // SRv6 SIDs
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local, deprecated
  ['ff00::', 8], // multicast
] as const) {
  v6.addSubnet(net, bits, 'ipv6');
}

/** The eight 16-bit groups of a valid IPv6 address, whatever its spelling (`::1`, `::ffff:127.0.0.1`). */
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

/** The IPv4 address an IPv6 address hands traffic to, for the forms that are not refused outright. */
function embeddedIPv4(g: number[]): string | null {
  const at = (i: number) => g[i] as number;
  const zero = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  // ::ffff:0:0/96 IPv4-mapped, ::ffff:0:0:0/96 IPv4-translated (SIIT)
  if (zero(0, 5) && at(5) === 0xffff) return dotted(at(6), at(7));
  if (zero(0, 4) && at(4) === 0xffff && at(5) === 0) return dotted(at(6), at(7));
  // 2002::/16 6to4 wraps an IPv4 address in bits 16 to 47
  if (at(0) === 0x2002) return dotted(at(1), at(2));
  return null;
}

const metadata = new BlockList();
for (const ip of [
  '169.254.169.254', // AWS, Google Cloud, Azure, DigitalOcean, OpenStack and others
  '169.254.170.2', // AWS ECS task credentials
  '169.254.170.23', // AWS EKS pod credentials
  '100.100.100.200', // Alibaba Cloud
  '192.0.0.192', // Oracle Cloud
  '168.63.129.16', // Azure's platform endpoint
]) {
  metadata.addAddress(ip, 'ipv4');
}
for (const ip of ['fd00:ec2::254', 'fd00:ec2::23', 'fd20:ce::254']) metadata.addAddress(ip, 'ipv6');

/**
 * True for an address where a cloud provider hands the machine its own credentials, in any spelling: never a
 * mail, calendar or contacts server, so refused also where the administrator allows private hosts.
 */
export function isMetadataAddress(ip: string): boolean {
  const bare = ip.trim().split('%')[0] as string;
  if (isIPv4(bare)) return metadata.check(bare, 'ipv4');
  if (!isIPv6(bare)) return false;
  const g = groups(bare);
  const nat64 = g[0] === 0x64 && g[1] === 0xff9b ? dotted(g[6] as number, g[7] as number) : null;
  const carried = embeddedIPv4(g) ?? nat64;
  return carried === null ? metadata.check(bare, 'ipv6') : metadata.check(carried, 'ipv4');
}

/**
 * True when a host must not be reached at this address: anything but a public unicast IPv4 or IPv6
 * address. A string that is not an IP address at all is blocked too, so a caller can never mistake a
 * failed parse for a public address. An IPv6 zone index (`fe80::1%eth0`) is ignored.
 */
export function isBlockedAddress(ip: string): boolean {
  const address = ip.trim();
  if (isIPv4(address)) return v4.check(address, 'ipv4');
  const bare = address.split('%')[0] as string;
  if (!isIPv6(bare)) return true;
  const g = groups(bare);
  const carried = embeddedIPv4(g);
  if (carried !== null) return v4.check(carried, 'ipv4');
  return v6.check(bare, 'ipv6');
}
