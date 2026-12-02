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
  if (isIP(bare)) return !isBlockedAddress(bare);
  return (await resolve(bare)).every((address) => !isBlockedAddress(address));
}
