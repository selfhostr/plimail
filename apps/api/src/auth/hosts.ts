// SSRF guard for hosts a user or admin gives us (push endpoints, system SMTP): no local name, and no
// private or reserved address among those the name resolves to.
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { domainToASCII } from 'node:url';

const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, bits, 'ipv4');
}
for (const [net, bits] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, bits, 'ipv6');
}

/** False for a private, loopback, link-local, reserved or documentation address. */
export function isPublicAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped?.[1]) return isPublicAddress(mapped[1]);
  const family = isIP(address);
  if (family === 0) return false;
  return !blocked.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

export type Resolver = (host: string) => Promise<string[]>;

const resolveAll: Resolver = async (host) => {
  try {
    return (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);
  } catch {
    return [];
  }
};

const LOCAL_NAME = /(^localhost$|\.localhost$|\.local$|\.internal$)/;

/**
 * False for a local name (`localhost`, `*.local`, `*.internal`), a private or reserved literal, or a
 * name that resolves to one. A name that does not resolve passes, as with the old backend: the
 * connection then simply fails.
 */
export async function isPublicHost(host: string, resolve: Resolver = resolveAll): Promise<boolean> {
  const name = domainToASCII(host.trim()).toLowerCase().replace(/\.+$/, '');
  if (!name) return false;
  if (LOCAL_NAME.test(name)) return false;
  const bare = name.replace(/^\[|\]$/g, '');
  if (isIP(bare)) return isPublicAddress(bare);
  return (await resolve(bare)).every(isPublicAddress);
}
