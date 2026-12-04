// The DAV discovery of one app: the probe (real network in production, a double in tests) and the memory of
// what it found for a mail account. The calendar and address book routes send a mail account's stored
// password to a DAV server only when it is the account's own IMAP or SMTP host, the CalDAV URL its address
// publishes, or an origin this discovery found for that same user and account a short while ago: the URL a
// client sends back is never trusted by itself. An SRV target outside the mail domain (suggested here, or the
// CalDAV URL autodiscovery read from SRV) also needs the mail password typed again (mailPassword.ts).
// In memory, per API process: on another process creation falls back to the other rules (fails closed).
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

/** `confirmed`: answered as DAV with the password; `suggested`: an SRV target outside the domain, never contacted. */
export type FoundStatus = 'confirmed' | 'suggested';

/** Origins (`https://host[:port]`) the discovery found, per user and mail account, in memory. */
export class FoundOrigins {
  readonly #entries = new Map<string, { origins: Map<string, FoundStatus>; expires: number }>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  remember(userId: string, mailAccountId: string, result: DavDiscovery): void {
    const origins = new Map<string, FoundStatus>();
    // An SRV target outside the domain: creating it needs the mail password typed again (RFC 6764 section 8).
    for (const s of result.suggestions) origins.set(new URL(s.serverUrl).origin, 'suggested');
    for (const found of [result.caldav, result.carddav]) {
      if (!found) continue;
      for (const url of [found.serverUrl, found.homeUrl]) origins.set(new URL(url).origin, 'confirmed');
    }
    const key = `${userId}:${mailAccountId}`;
    this.#entries.delete(key);
    if (!origins.size) return;
    if (this.#entries.size >= FOUND_MAX_ENTRIES) {
      const oldest = this.#entries.keys().next().value;
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    this.#entries.set(key, { origins, expires: this.#now() + FOUND_TTL_MS });
  }

  /** What the discovery found at `url`'s origin for this user's mail account, or null. */
  status(userId: string, mailAccountId: string, url: string): FoundStatus | null {
    const entry = this.#entries.get(`${userId}:${mailAccountId}`);
    if (!entry) return null;
    if (entry.expires <= this.#now()) {
      this.#entries.delete(`${userId}:${mailAccountId}`);
      return null;
    }
    let origin: string;
    try {
      origin = new URL(url).origin;
    } catch {
      return null;
    }
    return origin.startsWith('https://') ? (entry.origins.get(origin) ?? null) : null;
  }

  /** Whether the discovery confirmed `url`'s origin (a suggestion does not count). */
  confirmed(userId: string, mailAccountId: string, url: string): boolean {
    return this.status(userId, mailAccountId, url) === 'confirmed';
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
