// Finds the CalDAV and CardDAV servers of a mail account with its own credentials
// (specs/api/dav-discovery.md#davdiscover), so Add account can offer the calendar and the contacts.
//
// Where it looks, best first (the first that answers wins, per kind):
// 1. RFC 6764 well-known URLs on the address's domain;
// 2. RFC 6764 DNS records of that domain (`_caldavs._tcp`, `_carddavs._tcp`, with the TXT `path=`);
// 3. the known providers (providers.ts) the domain or the IMAP host belongs to;
// 4. the well-known URLs on the registrable domain of the address, the IMAP host and its registrable domain;
// 5. the paths self-hosted suites use (Nextcloud, SOGo, Zimbra) on the IMAP host and the address's domain.
// A candidate is confirmed only by the DAV answers themselves: PROPFIND current-user-principal, then
// calendar-home-set / addressbook-home-set on the principal (RFC 4791, RFC 6352).
//
// The password is the mail account's, so where it may go is narrow (`mayCarryPassword`):
// - HTTPS only, on every request and every redirect (guardedFetch refuses anything else);
// - only to a host of the address's domain, of its registrable domain, or of the IMAP host's registrable domain (the host itself or
//   below it), to an SRV target the address's domain publishes, or to a known provider's host matched
//   above. A redirect, principal or home elsewhere is not followed: the candidate is dropped;
// - every connection goes through guardedFetch (mail/outbound.ts): host literal checks, every resolved
//   address public, the socket pinned to the checked address (no DNS rebinding), byte cap, deadlines.
//   Private hosts are never probed, whatever the instance allows for mail servers: such a server is
//   added by hand in Réglages;
// - redirects are never followed by the transport: each hop is checked here before the password is sent.
// Bounded: every request has its own deadlines, all of them share one budget (8 s by default), and at
// most CONCURRENCY run at once. Nothing is logged here; the route logs counts only.
import { isIP } from 'node:net';
import { parseHref } from '@plimail/calendar';
import { normalizeDomain, splitAddress } from '../accounts/autodiscover.ts';
import { type GuardedResponse, guardedFetch, type Outbound } from '../mail/outbound.ts';
import { registrableDomain } from '../mail/senderFavicon.ts';
import { DAV_PATHS, providersFor } from './providers.ts';

export const DISCOVERY_BUDGET_MS = 8000;
export const PROBE_HEADERS_TIMEOUT_MS = 3000;
export const PROBE_TIMEOUT_MS = 4000;
/** SRV and TXT lookups together, before any probe. */
export const SRV_TIMEOUT_MS = 2500;
export const PROBE_MAX_BYTES = 256 * 1024;
const MAX_HOPS = 3;
const CONCURRENCY = 6;
/** The ports an SRV record may send a probe to. */
const SRV_PORTS = new Set([443, 8443]);

export type DavKind = 'caldav' | 'carddav';
export type DavSource = 'well-known' | 'srv' | 'provider' | 'path';
export type DavFound = {
  /** The URL to create the account with (where the principal was found, redirects followed). */
  serverUrl: string;
  homeUrl: string;
  source: DavSource;
  provider: string | null;
};
export type DavDiscovery = {
  caldav: DavFound | null;
  carddav: DavFound | null;
  /** A trusted server answered 401 to these credentials. */
  authFailed: boolean;
};

export type DavDiscoveryInput = {
  email: string;
  imapHost: string | null;
  username: string;
  password: string;
};

export type SrvDns = {
  resolveSrv(name: string): Promise<{ name: string; port: number; priority: number; weight: number }[]>;
  resolveTxt(name: string): Promise<string[][]>;
};

export type DavDiscoveryDeps = {
  outbound: Outbound;
  dns: SrvDns;
  budgetMs?: number;
  probeTimeoutMs?: number;
  headersTimeoutMs?: number;
  srvTimeoutMs?: number;
  /** The client went away. */
  signal?: AbortSignal;
};

/** Where the password may be sent: exact hosts, and zones (the host itself or any name below it). */
export type Trust = { hosts: ReadonlySet<string>; zones: readonly string[] };

type Candidate = { url: string; source: DavSource; provider: string | null };
type Outcome = { kind: 'found'; serverUrl: string; homes: Partial<Record<DavKind, string>> } | 'auth' | null;

const hostOf = (url: URL) =>
  url.hostname
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
    .replace(/\.+$/, '');

/** True when the password may go to this URL: HTTPS, no userinfo, a trusted host. */
export function mayCarryPassword(url: URL, trust: Trust): boolean {
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  const host = hostOf(url);
  if (!host) return false;
  if (trust.hosts.has(host)) return true;
  if (isIP(host)) return false;
  return trust.zones.some((zone) => host === zone || host.endsWith(`.${zone}`));
}

/** The zones and hosts trusted for an address and an IMAP host, before the SRV targets are known. */
export function baseTrust(
  mailDomain: string,
  imapHost: string | null,
  extraHosts: Iterable<string> = [],
): Trust {
  const zones = new Set<string>([mailDomain]);
  const mailReg = registrableDomain(mailDomain);
  if (mailReg) zones.add(mailReg);
  const hosts = new Set<string>(extraHosts);
  if (imapHost) {
    hosts.add(imapHost);
    const reg = isIP(imapHost) ? null : registrableDomain(imapHost);
    if (reg) zones.add(reg);
  }
  for (const p of providersFor(mailDomain, imapHost)) {
    for (const u of [p.caldav, p.carddav]) if (u) hosts.add(hostOf(new URL(u)));
  }
  return { hosts, zones: [...zones] };
}

const PRINCIPAL_BODY =
  '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>';
const HOMES_BODY =
  '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="urn:ietf:params:xml:ns:carddav"><d:prop><c:calendar-home-set/><a:addressbook-home-set/></d:prop></d:propfind>';

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** The SRV target of `_<kind>s._tcp.<domain>` as a URL (RFC 6764 section 3 and 4), or null. */
export async function srvCandidate(domain: string, kind: DavKind, dns: SrvDns): Promise<URL | null> {
  const name = `_${kind}s._tcp.${domain}`;
  const records = await dns.resolveSrv(name).catch(() => []);
  const best = [...records].sort((x, y) => x.priority - y.priority || y.weight - x.weight)[0];
  if (!best) return null;
  const target = normalizeDomain(best.name);
  // "." means the service is not offered; a port outside the usual HTTPS ones is not probed.
  if (!target || !SRV_PORTS.has(best.port)) return null;
  const txt = await dns.resolveTxt(name).catch(() => [] as string[][]);
  const path = txt.map((chunks) => chunks.join('')).find((t) => t.startsWith('path='));
  let pathPart = path ? path.slice(5).trim() : `/.well-known/${kind}`;
  if (!pathPart.startsWith('/')) pathPart = `/.well-known/${kind}`;
  try {
    const url = new URL(`https://${target}${best.port === 443 ? '' : `:${best.port}`}${pathPart}`);
    return hostOf(url) === target ? url : null;
  } catch {
    return null;
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.catch(() => fallback),
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** The candidates in the order of preference, deduplicated. */
export function candidatesFor(
  mailDomain: string,
  imapHost: string | null,
  srv: Partial<Record<DavKind, URL>>,
): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const add = (url: string, source: DavSource, provider: string | null = null) => {
    const href = new URL(url).href;
    if (seen.has(href)) return;
    seen.add(href);
    out.push({ url: href, source, provider });
  };
  const wellKnown = (host: string) => {
    add(`https://${host}/.well-known/caldav`, 'well-known');
    add(`https://${host}/.well-known/carddav`, 'well-known');
  };
  wellKnown(mailDomain);
  for (const kind of ['caldav', 'carddav'] as const) {
    const url = srv[kind];
    if (url) add(url.href, 'srv');
  }
  for (const p of providersFor(mailDomain, imapHost)) {
    if (p.caldav) add(p.caldav, 'provider', p.name);
    if (p.carddav) add(p.carddav, 'provider', p.name);
  }
  const hosts = [registrableDomain(mailDomain)];
  if (imapHost && !isIP(imapHost)) hosts.push(imapHost, registrableDomain(imapHost));
  for (const host of hosts) if (host) wellKnown(host);
  const pathHosts = [imapHost && !isIP(imapHost) ? imapHost : null, mailDomain];
  for (const host of pathHosts) {
    if (host) for (const path of DAV_PATHS) add(`https://${host}${path}`, 'path');
  }
  return out;
}

const decoder = new TextDecoder();

/** Looks for the CalDAV and CardDAV servers of an account. Never throws. */
export async function discoverDav(input: DavDiscoveryInput, deps: DavDiscoveryDeps): Promise<DavDiscovery> {
  const none: DavDiscovery = { caldav: null, carddav: null, authFailed: false };
  const who = splitAddress(input.email);
  if (!who || !input.password) return none;
  const mailDomain = who.domain;
  const imapHost = input.imapHost ? normalizeDomain(input.imapHost) : null;
  const budget = deps.budgetMs ?? DISCOVERY_BUDGET_MS;
  const started = Date.now();
  const stop = new AbortController();
  const signals = [AbortSignal.timeout(budget), stop.signal];
  if (deps.signal) signals.push(deps.signal);
  const signal = AbortSignal.any(signals);

  const srvTimeout = Math.min(deps.srvTimeoutMs ?? SRV_TIMEOUT_MS, budget);
  const [calSrv, cardSrv] = await Promise.all(
    (['caldav', 'carddav'] as const).map((kind) =>
      withTimeout(srvCandidate(mailDomain, kind, deps.dns), srvTimeout, null),
    ),
  );
  const srv: Partial<Record<DavKind, URL>> = {};
  if (calSrv) srv.caldav = calSrv;
  if (cardSrv) srv.carddav = cardSrv;
  const trust = baseTrust(
    mailDomain,
    imapHost,
    Object.values(srv).map((u) => hostOf(u)),
  );
  const candidates = candidatesFor(mailDomain, imapHost, srv);

  const authorization = `Basic ${Buffer.from(`${input.username}:${input.password}`, 'utf8').toString('base64')}`;
  const request = (url: URL, body: string): Promise<GuardedResponse> => {
    const left = budget - (Date.now() - started);
    return guardedFetch(deps.outbound, url.href, {
      method: 'PROPFIND',
      headers: {
        Authorization: authorization,
        Depth: '0',
        'Content-Type': 'application/xml; charset=utf-8',
        'User-Agent': 'plimail-dav-discovery',
      },
      body,
      followRedirects: false,
      headersTimeoutMs: Math.max(1, Math.min(deps.headersTimeoutMs ?? PROBE_HEADERS_TIMEOUT_MS, left)),
      timeoutMs: Math.max(1, Math.min(deps.probeTimeoutMs ?? PROBE_TIMEOUT_MS, left)),
      signal,
    });
  };
  const multistatus = async (res: GuardedResponse): Promise<string | null> => {
    if (res.status !== 207) {
      res.cancel();
      return null;
    }
    return decoder.decode(await res.read(PROBE_MAX_BYTES));
  };

  async function probe(candidate: Candidate): Promise<Outcome> {
    let url = new URL(candidate.url);
    let res: GuardedResponse;
    for (let hop = 0; ; hop++) {
      if (!mayCarryPassword(url, trust)) return null;
      res = await request(url, PRINCIPAL_BODY);
      const location = res.headers.get('location');
      if (!REDIRECTS.has(res.status) || !location) break;
      res.cancel();
      if (hop >= MAX_HOPS) return null;
      url = new URL(location, url);
    }
    if (res.status === 401) {
      res.cancel();
      return 'auth';
    }
    const text = await multistatus(res);
    const principalHref = text && parseHref(text, 'current-user-principal', url.href);
    if (!principalHref) return null;
    const principal = new URL(principalHref);
    if (!mayCarryPassword(principal, trust)) return null;
    const homesRes = await request(principal, HOMES_BODY);
    if (homesRes.status === 401) {
      homesRes.cancel();
      return 'auth';
    }
    const homesText = await multistatus(homesRes);
    if (!homesText) return null;
    const homes: Partial<Record<DavKind, string>> = {};
    for (const [kind, key] of [
      ['caldav', 'calendar-home-set'],
      ['carddav', 'addressbook-home-set'],
    ] as const) {
      const href = parseHref(homesText, key, principal.href);
      if (href && mayCarryPassword(new URL(href), trust)) homes[kind] = href;
    }
    return homes.caldav || homes.carddav ? { kind: 'found', serverUrl: url.href, homes } : null;
  }

  const outcomes: (Outcome | undefined)[] = new Array(candidates.length).fill(undefined);
  /** The best candidate of each kind, once every better one has settled. */
  const decided = (kind: DavKind): number | null | undefined => {
    for (let i = 0; i < outcomes.length; i++) {
      const o = outcomes[i];
      if (o === undefined) return undefined;
      if (o && o !== 'auth' && o.homes[kind]) return i;
    }
    return null;
  };
  let next = 0;
  const worker = async () => {
    while (next < candidates.length && !signal.aborted) {
      const i = next++;
      const candidate = candidates[i] as Candidate;
      outcomes[i] = await probe(candidate).catch(() => null);
      if (decided('caldav') !== undefined && decided('carddav') !== undefined) stop.abort();
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, candidates.length) }, worker));

  const result: DavDiscovery = { caldav: null, carddav: null, authFailed: outcomes.includes('auth') };
  for (const kind of ['caldav', 'carddav'] as const) {
    // Past the budget, the best of what answered.
    const i = outcomes.findIndex((o) => o && o !== 'auth' && o.homes[kind]);
    const o = outcomes[i];
    const candidate = candidates[i];
    if (!o || o === 'auth' || !candidate) continue;
    result[kind] = {
      serverUrl: o.serverUrl,
      homeUrl: o.homes[kind] as string,
      source: candidate.source,
      provider: candidate.provider,
    };
  }
  return result;
}
