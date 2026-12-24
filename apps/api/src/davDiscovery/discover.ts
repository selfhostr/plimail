// Finds the CalDAV and CardDAV servers of a mail account with its own credentials
// (specs/api/dav-discovery.md#davdiscover), so Add account can offer the calendar and the contacts.
//
// Where it looks, best first (the first that answers wins, per kind):
// 1. RFC 6764 well-known URLs on the address's domain;
// 2. RFC 6764 DNS records of that domain (`_caldavs._tcp`, `_carddavs._tcp`, with the TXT `path=`);
// 3. the known providers (providers.ts) the domain or the IMAP host belongs to;
// 4. the well-known URLs on the IMAP host;
// 5. the paths self-hosted suites use (Nextcloud, SOGo, Zimbra) on the IMAP host and the address's domain.
// A candidate is confirmed only by the DAV answers themselves: PROPFIND current-user-principal, then
// calendar-home-set / addressbook-home-set on the principal (RFC 4791, RFC 6352).
//
// The password is the mail account's, so where it may go is narrow:
// - never sent first: every request goes out without credentials, and they are added only to answer a
//   401 that carries a challenge (Digest preferred, Basic only when offered), from a trusted host;
// - trusted hosts (`Trust`, exact names only): the address's domain, the IMAP and SMTP hosts, an SRV target
//   that is one of those or a name below the address's domain, and the hosts of a known provider matched
//   above. No registrable-domain or sibling trust. An SRV target elsewhere is never contacted: it is
//   returned as a suggestion, which the user confirms by seeing its host;
// - HTTPS on port 443 or 8443 only, on every request, redirect, principal and home (`allowedUrl`);
// - every connection goes through guardedFetch (mail/outbound.ts): host literal checks, every resolved
//   address public, the socket pinned to the checked address (no DNS rebinding), byte cap, deadlines.
//   Private hosts are never probed, whatever the instance allows for mail servers: such a server is
//   added by hand in Réglages;
// - redirects are never followed by the transport: each hop is checked here, and one leaving the trusted
//   hosts drops the candidate.
// Bounded: every request has its own deadlines, all of them share one budget (8 s by default), and at
// most CONCURRENCY run at once. Nothing is logged here; the route logs counts only.
import { isIP } from 'node:net';
import { digestHeader, parseHref } from '@plimail/calendar';
import { normalizeDomain, splitAddress } from '../accounts/autodiscover.ts';
import { type GuardedResponse, guardedFetch, type Outbound } from '../mail/outbound.ts';
import { parseChallenges } from './challenges.ts';
import { DAV_PATHS, providersFor } from './providers.ts';

export const DISCOVERY_BUDGET_MS = 8000;
export const PROBE_HEADERS_TIMEOUT_MS = 3000;
export const PROBE_TIMEOUT_MS = 4000;
/** SRV and TXT lookups together, before any probe. */
export const SRV_TIMEOUT_MS = 2500;
export const PROBE_MAX_BYTES = 256 * 1024;
const MAX_HOPS = 3;
const CONCURRENCY = 6;
/** The only ports a probe, a redirect, a principal or a home may use. */
const PORTS = new Set([443, 8443]);

export type DavKind = 'caldav' | 'carddav';
export type DavSource = 'well-known' | 'srv' | 'provider' | 'path';
export type DavFound = {
  /** The URL to create the account with (where the principal was found, redirects followed). */
  serverUrl: string;
  homeUrl: string;
  source: DavSource;
  provider: string | null;
};
/** An SRV target outside the trusted hosts: never contacted, shown to the user with its host. */
export type DavSuggestion = { kind: DavKind; serverUrl: string; host: string };
export type DavDiscovery = {
  caldav: DavFound | null;
  carddav: DavFound | null;
  /** For a kind not found: the SRV target the domain names elsewhere, to confirm by hand. */
  suggestions: DavSuggestion[];
  /** A trusted server answered 401 to these credentials (after a challenge it offered). */
  authFailed: boolean;
};

export type DavDiscoveryInput = {
  email: string;
  imapHost: string | null;
  smtpHost?: string | null;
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

/** The exact host names the password may go to. */
export type Trust = { hosts: ReadonlySet<string> };

type Candidate = { url: string; source: DavSource; provider: string | null };
type Outcome = { kind: 'found'; serverUrl: string; homes: Partial<Record<DavKind, string>> } | 'auth' | null;

const hostOf = (url: URL) =>
  url.hostname
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
    .replace(/\.+$/, '');

const portOf = (url: URL) => (url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80);

/** True for a URL a probe may reach at all: HTTPS, no userinfo, port 443 or 8443, a trusted host. */
export function allowedUrl(url: URL, trust: Trust): boolean {
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  if (!PORTS.has(portOf(url))) return false;
  const host = hostOf(url);
  return host !== '' && trust.hosts.has(host);
}

const below = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/** The trusted hosts of an account, SRV targets aside. */
export function baseTrust(
  mailDomain: string,
  imapHost: string | null,
  smtpHost: string | null = null,
): Trust {
  const hosts = new Set<string>([mailDomain]);
  for (const h of [imapHost, smtpHost]) if (h) hosts.add(h);
  for (const p of providersFor(mailDomain, imapHost)) {
    for (const u of [p.caldav, p.carddav]) if (u) hosts.add(hostOf(new URL(u)));
  }
  return { hosts };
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
  if (!target || !PORTS.has(best.port)) return null;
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

/** The candidates in the order of preference, deduplicated. `srv` holds the trusted SRV targets only. */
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
  const imap = imapHost && !isIP(imapHost) ? imapHost : null;
  if (imap) wellKnown(imap);
  for (const host of [imap, mailDomain]) {
    if (host) for (const path of DAV_PATHS) add(`https://${host}${path}`, 'path');
  }
  return out;
}

const decoder = new TextDecoder();

/** Looks for the CalDAV and CardDAV servers of an account. Never throws. */
export async function discoverDav(input: DavDiscoveryInput, deps: DavDiscoveryDeps): Promise<DavDiscovery> {
  const none: DavDiscovery = { caldav: null, carddav: null, suggestions: [], authFailed: false };
  const who = splitAddress(input.email);
  if (!who || !input.password) return none;
  const mailDomain = who.domain;
  const imapHost = input.imapHost ? normalizeDomain(input.imapHost) : null;
  const smtpHost = input.smtpHost ? normalizeDomain(input.smtpHost) : null;
  const budget = deps.budgetMs ?? DISCOVERY_BUDGET_MS;
  const started = Date.now();
  const stop = new AbortController();
  const signals = [AbortSignal.timeout(budget), stop.signal];
  if (deps.signal) signals.push(deps.signal);
  const signal = AbortSignal.any(signals);

  const base = baseTrust(mailDomain, imapHost, smtpHost);
  const srvTimeout = Math.min(deps.srvTimeoutMs ?? SRV_TIMEOUT_MS, budget);
  const srvFound = await Promise.all(
    (['caldav', 'carddav'] as const).map((kind) =>
      withTimeout(srvCandidate(mailDomain, kind, deps.dns), srvTimeout, null),
    ),
  );
  const hosts = new Set(base.hosts);
  const srv: Partial<Record<DavKind, URL>> = {};
  const offDomain: DavSuggestion[] = [];
  (['caldav', 'carddav'] as const).forEach((kind, i) => {
    const url = srvFound[i];
    if (!url) return;
    const target = hostOf(url);
    // RFC 6764 section 8: without DNSSEC, a target outside the domain is confirmed by the user.
    if (base.hosts.has(target) || below(target, mailDomain)) {
      hosts.add(target);
      srv[kind] = url;
    } else {
      offDomain.push({ kind, serverUrl: url.href, host: url.host });
    }
  });
  const trust: Trust = { hosts };
  const candidates = candidatesFor(mailDomain, imapHost, srv);

  const basic = `Basic ${Buffer.from(`${input.username}:${input.password}`, 'utf8').toString('base64')}`;
  const send = (url: URL, body: string, authorization: string | null): Promise<GuardedResponse> => {
    const left = budget - (Date.now() - started);
    return guardedFetch(deps.outbound, url.href, {
      method: 'PROPFIND',
      headers: {
        ...(authorization ? { Authorization: authorization } : {}),
        Depth: '0',
        'Content-Type': 'application/xml; charset=utf-8',
        'User-Agent': 'plimail-dav-discovery',
      },
      body,
      followRedirects: false,
      anyPort: true,
      headersTimeoutMs: Math.max(1, Math.min(deps.headersTimeoutMs ?? PROBE_HEADERS_TIMEOUT_MS, left)),
      timeoutMs: Math.max(1, Math.min(deps.probeTimeoutMs ?? PROBE_TIMEOUT_MS, left)),
      signal,
    });
  };
  /**
   * One PROPFIND: first without credentials; a 401 with a challenge is answered once (Digest when offered,
   * else Basic when offered). `refused`: the credentials were sent and refused.
   */
  const request = async (url: URL, body: string): Promise<{ res: GuardedResponse; refused: boolean }> => {
    const first = await send(url, body, null);
    if (first.status !== 401) return { res: first, refused: false };
    const challenges = parseChallenges(first.headers.get('www-authenticate') ?? '');
    let authorization: string | null = null;
    for (const c of challenges) {
      if (c.scheme !== 'digest') continue;
      authorization = digestHeader(c.raw, {
        username: input.username,
        password: input.password,
        method: 'PROPFIND',
        url: url.href,
      });
      if (authorization) break;
    }
    if (!authorization && challenges.some((c) => c.scheme === 'basic')) authorization = basic;
    if (!authorization) return { res: first, refused: false };
    first.cancel();
    const res = await send(url, body, authorization);
    return { res, refused: res.status === 401 };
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
    let answer: { res: GuardedResponse; refused: boolean };
    for (let hop = 0; ; hop++) {
      if (!allowedUrl(url, trust)) return null;
      answer = await request(url, PRINCIPAL_BODY);
      const location = answer.res.headers.get('location');
      if (!REDIRECTS.has(answer.res.status) || !location) break;
      answer.res.cancel();
      if (hop >= MAX_HOPS) return null;
      url = new URL(location, url);
    }
    if (answer.refused) {
      answer.res.cancel();
      return 'auth';
    }
    const text = await multistatus(answer.res);
    const principalHref = text && parseHref(text, 'current-user-principal', url.href);
    if (!principalHref) return null;
    const principal = new URL(principalHref);
    if (!allowedUrl(principal, trust)) return null;
    const homesAnswer = await request(principal, HOMES_BODY);
    if (homesAnswer.refused) {
      homesAnswer.res.cancel();
      return 'auth';
    }
    const homesText = await multistatus(homesAnswer.res);
    if (!homesText) return null;
    const homes: Partial<Record<DavKind, string>> = {};
    for (const [kind, key] of [
      ['caldav', 'calendar-home-set'],
      ['carddav', 'addressbook-home-set'],
    ] as const) {
      const href = parseHref(homesText, key, principal.href);
      if (href && allowedUrl(new URL(href), trust)) homes[kind] = href;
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

  const result: DavDiscovery = {
    caldav: null,
    carddav: null,
    suggestions: [],
    authFailed: outcomes.includes('auth'),
  };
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
  result.suggestions = offDomain.filter((s) => result[s.kind] === null);
  return result;
}
