// The DAV discovery of one app: the probe (real network in production, a double in tests) and the memory of
// what it found for a mail account. The calendar and address book routes send a mail account's stored
// password to a DAV server only when it is the account's own IMAP or SMTP host, the CalDAV URL its address
// publishes, or an origin this discovery found for that same user and account a short while ago (a confirmed
// server, or an SRV target outside the domain that the web shows by its host): the URL a client sends back is
// never trusted by itself. In memory, per API process: on another process creation falls back to the other
// rules (fails closed).
import type { AppDeps } from '../env.ts';
import { systemOutbound } from '../mail/outbound.ts';
import { type DavDiscovery, type DavDiscoveryInput, discoverDav } from './discover.ts';

/** How long a confirmed origin may receive the mail password after the discovery that found it. */
export const FOUND_TTL_MS = 15 * 60_000;
const FOUND_MAX_ENTRIES = 10_000;

export type DavDiscoveryServices = {
  discover(input: DavDiscoveryInput, signal?: AbortSignal): Promise<DavDiscovery>;
  found: FoundOrigins;
};

/** Origins (`https://host[:port]`) the discovery confirmed, per user and mail account, in memory. */
export class FoundOrigins {
  readonly #entries = new Map<string, { origins: Set<string>; expires: number }>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  remember(userId: string, mailAccountId: string, result: DavDiscovery): void {
    const origins = new Set<string>();
    for (const found of [result.caldav, result.carddav]) {
      if (!found) continue;
      for (const url of [found.serverUrl, found.homeUrl]) origins.add(new URL(url).origin);
    }
    // An SRV target outside the domain: the web shows its host and creates it only when the user ticks it.
    for (const s of result.suggestions) origins.add(new URL(s.serverUrl).origin);
    const key = `${userId}:${mailAccountId}`;
    this.#entries.delete(key);
    if (!origins.size) return;
    if (this.#entries.size >= FOUND_MAX_ENTRIES) {
      const oldest = this.#entries.keys().next().value;
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    this.#entries.set(key, { origins, expires: this.#now() + FOUND_TTL_MS });
  }

  /** Whether `url` is on an origin the discovery confirmed for this user's mail account. */
  confirmed(userId: string, mailAccountId: string, url: string): boolean {
    const entry = this.#entries.get(`${userId}:${mailAccountId}`);
    if (!entry) return false;
    if (entry.expires <= this.#now()) {
      this.#entries.delete(`${userId}:${mailAccountId}`);
      return false;
    }
    let origin: string;
    try {
      origin = new URL(url).origin;
    } catch {
      return false;
    }
    return origin.startsWith('https://') && entry.origins.has(origin);
  }
}

const built = new WeakMap<AppDeps, DavDiscoveryServices>();

/** The app's discovery: `deps.davDiscovery` when a test injects one, else the real one, built once. */
export function davDiscoveryOf(deps: AppDeps): DavDiscoveryServices {
  if (deps.davDiscovery) return deps.davDiscovery;
  let services = built.get(deps);
  if (!services) {
    const outbound = systemOutbound();
    const dns = deps.mailAccounts.discoveryDns;
    services = {
      discover: (input, signal) => discoverDav(input, { outbound, dns, signal }),
      found: new FoundOrigins(),
    };
    built.set(deps, services);
  }
  return services;
}
