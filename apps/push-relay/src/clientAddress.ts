import { isIP } from 'node:net';

/** The first 64 bits of an IPv6 address, written out in full; null when it does not parse. */
function prefix64(address: string): string | null {
  const [head = '', tail, extra] = address.toLowerCase().split('::');
  if (extra !== undefined) return null;
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const missing = 8 - left.length - right.length;
  if (tail === undefined ? missing !== 0 : missing < 1) return null;
  const groups = [...left, ...Array<string>(tail === undefined ? 0 : missing).fill('0'), ...right];
  return `${groups
    .slice(0, 4)
    .map((g) => g.padStart(4, '0'))
    .join(':')}::/64`;
}

/** One key per IPv4 address, and per IPv6 /64: a single host is routinely given a whole /64. */
function bucket(address: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped?.[1]) return mapped[1];
  if (isIP(address) !== 6) return address;
  return prefix64(address) ?? address;
}

/** The IPv6 /48 around a key of `clientAddress`, or null: one customer may be given 65 536 /64s. */
export function clientNetwork(address: string): string | null {
  const m = /^((?:[0-9a-f]{4}:){2}[0-9a-f]{4}):[0-9a-f]{4}::\/64$/.exec(address);
  return m?.[1] ? `${m[1]}::/48` : null;
}

/**
 * The key the per-client rate limits count under. Behind a trusted proxy it is the last
 * X-Forwarded-For entry, the one the proxy appended: the entries before it are whatever the client
 * sent, and taking the first would let a client pick a fresh key on every request.
 */
export function clientAddress(opts: {
  forwardedFor: string | undefined;
  remote: string | undefined;
  trustProxy: boolean;
}): string {
  const forwarded = opts.trustProxy ? opts.forwardedFor?.split(',').at(-1)?.trim() : undefined;
  const address = forwarded || opts.remote;
  return address ? bucket(address) : 'unknown';
}
