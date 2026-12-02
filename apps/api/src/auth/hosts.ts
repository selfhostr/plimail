// SSRF guard for hosts a user or admin gives us (push endpoints, system SMTP): no local name, and no
// private or reserved address among those the name resolves to (core's `isBlockedAddress`).
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import { isBlockedAddress } from '@plimail/core';

export type Resolver = (host: string) => Promise<string[]>;

const resolveAll: Resolver = async (host) => {
  try {
    return (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);
  } catch {
    return [];
  }
};

const LOCAL_NAME = /(^localhost$|\.localhost$|\.local$|\.internal$)/;

function hostName(host: string): string {
  return domainToASCII(host.trim()).toLowerCase().replace(/\.+$/, '');
}

/**
 * The addresses to connect to for a host that passes the check below, every one of them checked; null for
 * a host that must not be reached. A literal is its own answer; a name that does not resolve gives `[]`.
 * A caller connects to these addresses, never to the name again, so a DNS answer that changes after the
 * check is never followed.
 */
export async function publicAddresses(
  host: string,
  resolve: Resolver = resolveAll,
): Promise<string[] | null> {
  const name = hostName(host);
  if (!name) return null;
  if (LOCAL_NAME.test(name)) return null;
  const bare = name.replace(/^\[|\]$/g, '');
  if (isIP(bare)) return isBlockedAddress(bare) ? null : [bare];
  const addresses = await resolve(bare);
  return addresses.some((address) => isBlockedAddress(address)) ? null : addresses;
}

/**
 * False for a local name (`localhost`, `*.local`, `*.internal`), a private or reserved literal, or a
 * name that resolves to one. A name that does not resolve passes, as with the old backend: the
 * connection then simply fails.
 */
export async function isPublicHost(host: string, resolve: Resolver = resolveAll): Promise<boolean> {
  return (await publicAddresses(host, resolve)) !== null;
}
