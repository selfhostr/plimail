// Finds the session URL of an address (RFC 8620 §2.2): a URL typed by the user first, then the SRV record
// `_jmap._tcp.<domain>`, then `https://<domain>/.well-known/jmap`. Every probe goes out without credentials:
// redirects are followed here (at most MAX_HOPS, each through the guarded transport), and the URL where they
// end is the session URL the credentials will be sent to. DNS alone is not proof: a server outside the address's
// domain that only an SRV record names is reported as `unconfirmed`, and the caller sends it nothing until the
// user gives that address (RFC 6764 §8 asks the same of CalDAV).
import { JmapDiscoveryError, JmapTransportError } from './errors.ts';
import type { JmapTransport } from './transport.ts';

export const MAX_HOPS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export type SrvRecord = { name: string; port: number; priority: number; weight: number };
export type ResolveSrv = (name: string) => Promise<SrvRecord[]>;

export type DiscoveryOptions = {
  transport: JmapTransport;
  resolveSrv?: ResolveSrv;
  /** Deadline of each probe. */
  timeoutMs?: number;
};

export type DiscoveredSession = {
  sessionUrl: string;
  source: 'url' | 'srv' | 'well-known';
  /** Only DNS names this server for the domain: no credentials before the user confirms it. */
  unconfirmed?: true;
};

const inDomain = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/** A typed URL: kept when it has a path, `/.well-known/jmap` added to a bare origin. */
function fromTyped(url: string): URL {
  const u = new URL(url.includes('://') ? url : `https://${url}`);
  if (u.pathname === '/' && !u.search) u.pathname = '/.well-known/jmap';
  return u;
}

/**
 * Follows the redirects of `start` without credentials. A 401 or a 200 ends it: the session resource
 * answers 401 to an anonymous request, some servers serve it anyway. Anything else fails the candidate.
 */
export async function resolveSessionUrl(
  start: URL,
  transport: JmapTransport,
  timeoutMs: number = 8_000,
): Promise<string> {
  let url = start;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const signal = AbortSignal.timeout(timeoutMs);
    const res = await transport({ method: 'GET', url, headers: { Accept: 'application/json' }, signal });
    res.cancel();
    if (res.status === 401 || res.status === 200) return url.toString();
    const location = res.headers.get('location');
    if (!REDIRECTS.has(res.status) || !location) {
      throw new JmapDiscoveryError(`JMAP discovery: HTTP ${res.status} at ${url.host}`);
    }
    let next: URL;
    try {
      next = new URL(location, url);
    } catch {
      throw new JmapDiscoveryError('JMAP discovery: invalid redirect');
    }
    if (url.protocol === 'https:' && next.protocol !== 'https:') {
      throw new JmapDiscoveryError(`JMAP discovery: ${url.host} leads to an address without encryption`);
    }
    url = next;
  }
  throw new JmapDiscoveryError('JMAP discovery: too many redirects');
}

/** The session URL for an address, or a typed URL. Throws JmapDiscoveryError when nothing answered. */
export async function discoverSession(
  input: { email?: string; url?: string },
  opts: DiscoveryOptions,
): Promise<DiscoveredSession> {
  const timeoutMs = opts.timeoutMs ?? 8_000;
  if (input.url) {
    return {
      sessionUrl: await resolveSessionUrl(fromTyped(input.url), opts.transport, timeoutMs),
      source: 'url',
    };
  }
  const domain = input.email?.split('@').pop()?.trim().toLowerCase();
  if (!domain || !input.email?.includes('@')) throw new JmapDiscoveryError('JMAP discovery: no address');
  const candidates: Array<{ url: URL; source: DiscoveredSession['source'] }> = [];
  if (opts.resolveSrv) {
    try {
      const records = await opts.resolveSrv(`_jmap._tcp.${domain}`);
      records.sort((a, b) => a.priority - b.priority || b.weight - a.weight);
      for (const r of records) {
        // "." as target: the domain says it has no such service
        if (!r.name || r.name === '.') continue;
        const host = r.name.replace(/\.$/, '');
        candidates.push({ url: new URL(`https://${host}:${r.port}/.well-known/jmap`), source: 'srv' });
      }
    } catch {
      // no SRV record: the well-known URL is next
    }
  }
  candidates.push({ url: new URL(`https://${domain}/.well-known/jmap`), source: 'well-known' });
  let last: unknown = null;
  for (const c of candidates) {
    try {
      const sessionUrl = await resolveSessionUrl(c.url, opts.transport, timeoutMs);
      // A redirect of a server of the domain is that server's word, over TLS; an SRV target's is not.
      const unconfirmed =
        c.source === 'srv' &&
        !inDomain(c.url.hostname, domain) &&
        !inDomain(new URL(sessionUrl).hostname, domain);
      return { sessionUrl, source: c.source, ...(unconfirmed ? { unconfirmed } : {}) };
    } catch (err) {
      if (!(err instanceof JmapDiscoveryError || err instanceof JmapTransportError)) throw err;
      last = err;
    }
  }
  throw new JmapDiscoveryError(
    `JMAP discovery: no session found for ${domain}${last instanceof Error ? ` (${last.message})` : ''}`,
  );
}
