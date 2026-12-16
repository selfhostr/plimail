// Sender favicons (specs/api/sender-favicons.md): the small icon of a sender's domain, shown in the
// message list. The domain comes from a From address, so a sender chooses it: every fetch goes through
// the outbound guard (mail/outbound.ts: public addresses on every hop, socket pinned to the checked address,
// deadlines, byte caps), in its lenient mode: redirects are followed, plain http is allowed and a broken or
// missing TLS certificate is accepted, because an icon is a public picture and many sites get TLS wrong.
// Only the domain's own server is asked by default; an icon service as last fallback
// (PLIMAIL_FAVICON_PROVIDER) is opt-in, since it learns every correspondent's domain.
//
// For a domain, then for `www.<domain>` (https, then http when nothing answered on https):
// `/favicon.ico`, the `<link rel="icon">` and Apple touch icons of its home page (first 512 KiB),
// the icons of its web app manifest, `/apple-touch-icon.png`; last, when the operator set one, an icon
// service (the old backend always asked twenty-icons.com). Redirects are followed to any public host, and
// a URL a redirect already reached is not asked twice. Only raster images recognized by their first bytes
// are kept (PNG, ICO, JPEG, GIF, WebP; never SVG); an ICO is served as the PNG of its best entry when it
// can be read (mail/faviconIco.ts: the iPhone app shows the first entry of an ICO, often 16 px), so a
// multi-size favicon.ico of up to FAVICON_FETCH_MAX_BYTES is read; what is served is at most
// FAVICON_MAX_BYTES. Results are cached in memory, the misses too, with a TTL per kind, and one
// resolution per domain runs at a time.
//
// Only the registrable domain (eTLD+1, ICANN section of the Public Suffix List) is ever fetched, never the
// sender's subdomain: a sender who writes a per-recipient host (`victim42.track.evil.example`) in From
// would otherwise learn, from our request to that exact host, when the user's message list was shown.
// The private section of the list is left out on purpose: with it, `victim42.github.io` would be its own
// registrable domain, a free per-recipient host again.

import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import { netMeter } from '@plimail/core';
import { icoAsPng } from './faviconIco.ts';
import { sniffImageType } from './imageProxy.ts';
import { type GuardedResponse, guardedFetch, type Outbound, OutboundError } from './outbound.ts';
import { ICANN_PUBLIC_SUFFIXES } from './publicSuffixList.ts';

/** Largest icon served (and cached). */
export const FAVICON_MAX_BYTES = 100 * 1024;
/** Largest icon file read: a multi-size favicon.ico is often bigger than the entry kept from it. */
export const FAVICON_FETCH_MAX_BYTES = 512 * 1024;
/** The home page is read this far: WordPress pages inline enough CSS to push the icon links past 200 KB. */
export const HOMEPAGE_MAX_BYTES = 512 * 1024;
const MANIFEST_MAX_BYTES = 64 * 1024;
export const FAVICON_FETCH_TIMEOUT_MS = 5000;
export const FAVICON_HEADERS_TIMEOUT_MS = 4000;
/** The whole resolution of one domain. */
export const FAVICON_BUDGET_MS = 15_000;
export const FAVICON_TTL_MS = {
  image: 7 * 24 * 3600_000,
  'not-found': 6 * 3600_000,
  transient: 5 * 60_000,
} as const;
/** Per user: 300 requests a minute (old backend). */
export const FAVICON_RATE = { max: 300, windowMs: 60_000 } as const;
/** Icon links of the home page tried, at most. */
const MAX_LINK_ICONS = 3;
/** Icons of the web app manifest tried, at most. */
const MAX_MANIFEST_ICONS = 2;
const MAX_LABELS = 10;
const CACHE_MAX_ENTRIES = 5000;
const CACHE_MAX_BYTES = 16 * 1024 * 1024;

/** Accepted types, by their first bytes. */
const RASTER = new Set(['image/png', 'image/x-icon', 'image/jpeg', 'image/gif', 'image/webp']);

/** Names that never resolve on the public internet (RFC 2606, 6761, 6762, 7686 and common LAN ones). */
const RESERVED_TLDS = new Set([
  'localhost',
  'local',
  'localdomain',
  'internal',
  'intranet',
  'lan',
  'home',
  'corp',
  'invalid',
  'test',
  'example',
  'onion',
  'arpa',
]);

type SuffixRules = { rules: Set<string>; exceptions: Set<string> };

let suffixRules: SuffixRules | null = null;

/** The list's rules in ASCII (IDNA), read once. */
function rulesOf(): SuffixRules {
  if (suffixRules) return suffixRules;
  const rules = new Set<string>();
  const exceptions = new Set<string>();
  for (const line of ICANN_PUBLIC_SUFFIXES.split('\n')) {
    const exception = line.startsWith('!');
    const wildcard = line.startsWith('*.');
    const name = line.slice(exception ? 1 : wildcard ? 2 : 0);
    const ascii = domainToASCII(name).toLowerCase();
    if (!ascii) continue;
    if (exception) exceptions.add(ascii);
    else rules.add(wildcard ? `*.${ascii}` : ascii);
  }
  suffixRules = { rules, exceptions };
  return suffixRules;
}

/**
 * The registrable domain (public suffix plus one label) of a normalized domain, by the Public Suffix List
 * algorithm on its ICANN section (longest rule wins, an exception rule beats a wildcard, an unlisted TLD is
 * a one-label suffix). Null when the domain is itself a public suffix.
 */
export function registrableDomain(domain: string): string | null {
  const { rules, exceptions } = rulesOf();
  const labels = domain.split('.');
  let suffixLength = 1;
  for (let i = 0; i < labels.length; i++) {
    const candidate = labels.slice(i).join('.');
    if (exceptions.has(candidate)) {
      suffixLength = labels.length - i - 1;
      break;
    }
    const rest = labels.slice(i + 1).join('.');
    if (rules.has(candidate) || (rest && rules.has(`*.${rest}`))) {
      suffixLength = labels.length - i;
      break;
    }
  }
  if (labels.length <= suffixLength) return null;
  return labels.slice(-(suffixLength + 1)).join('.');
}

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * The domain as fetched (lowercase ASCII, IDNA), or null: an address, an IP, a port, a path, a single
 * label, a reserved name, more than 10 labels or 253 characters, or a label that is not a host label.
 */
export function normalizeSenderDomain(value: string): string | null {
  let raw = value.trim();
  if (!raw || raw.length > 253 || /[@/:\\\s?#%[\]]/.test(raw)) return null;
  if (raw.endsWith('.')) raw = raw.slice(0, -1);
  const ascii = domainToASCII(raw).toLowerCase();
  if (!ascii || ascii.length > 253 || isIP(ascii) || !ascii.includes('.')) return null;
  const labels = ascii.split('.');
  if (labels.length > MAX_LABELS || !labels.every((l) => LABEL.test(l))) return null;
  const tld = labels[labels.length - 1] as string;
  // A numeric last label is an IPv4 in another spelling (`127.1`, `0x7f.1`): no real TLD is numeric.
  if (/^(?:\d+|0x[0-9a-f]*)$/.test(tld) || RESERVED_TLDS.has(tld)) return null;
  if (labels.length >= 2 && labels.slice(-2).join('.') === 'home.arpa') return null;
  return ascii;
}

const ENTITIES: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : all;
    }
    return ENTITIES[e.toLowerCase()] ?? all;
  });
}

function attributes(tag: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const m of tag.slice(5).matchAll(re)) {
    const name = (m[1] as string).toLowerCase();
    if (!out.has(name)) out.set(name, decodeEntities(m[2] ?? m[3] ?? m[4] ?? ''));
  }
  return out;
}

/** How close a `sizes` value is to the 32 px the list shows (lower is better; unknown in between). */
function sizeScore(sizes: string | undefined): number {
  if (!sizes) return 40;
  if (sizes.toLowerCase().includes('any')) return 500;
  const best = Math.min(
    ...sizes
      .split(/\s+/)
      .map((s) => /^(\d+)x(\d+)$/i.exec(s))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => {
        const n = Number(m[1]);
        return n < 32 ? (32 - n) * 4 : n - 32;
      }),
  );
  return Number.isFinite(best) ? best : 40;
}

/**
 * The raster icon URLs a home page declares, best first: `rel` holding `icon` (`icon`, `shortcut icon`),
 * then the Apple touch icons; SVG (by `type` or extension), `data:` and `mask-icon` are left out.
 * https and http URLs are kept (a protocol-relative one resolves against the page).
 */
export function iconLinks(html: string, pageUrl: string): string[] {
  const found: { url: string; score: number; at: number }[] = [];
  let at = 0;
  // `[^<>]`, not `[^>]`: a failed attempt stops at the next `<`, so a page of `<link` with no `>` is read in
  // linear time (with `[^>]*` each attempt ran to the end of the 128 KB: over a second of blocked event loop).
  for (const m of html.matchAll(/<link\b[^<>]*>/gi)) {
    const attrs = attributes(m[0]);
    const rel = (attrs.get('rel') ?? '').toLowerCase().split(/\s+/);
    const touch = rel.includes('apple-touch-icon') || rel.includes('apple-touch-icon-precomposed');
    if (!rel.includes('icon') && !touch) continue;
    const href = (attrs.get('href') ?? '').trim();
    if (!href || /^data:/i.test(href)) continue;
    if ((attrs.get('type') ?? '').toLowerCase().includes('svg')) continue;
    let url: URL;
    try {
      url = new URL(href, pageUrl);
    } catch {
      continue;
    }
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || /\.svgz?$/i.test(url.pathname)) continue;
    url.hash = '';
    found.push({ url: url.toString(), score: (touch ? 1000 : 0) + sizeScore(attrs.get('sizes')), at: at++ });
  }
  found.sort((a, b) => a.score - b.score || a.at - b.at);
  return [...new Set(found.map((f) => f.url))];
}

export type FaviconImage = { kind: 'image'; bytes: Uint8Array; type: string };
export type FaviconMiss = { kind: 'miss'; reason: 'not-found' | 'transient' };
export type FaviconResult = FaviconImage | FaviconMiss;

const NOT_FOUND: FaviconMiss = { kind: 'miss', reason: 'not-found' };
const TRANSIENT: FaviconMiss = { kind: 'miss', reason: 'transient' };

/** A failure of one URL: `host` when the name does not resolve (nothing else on it can work). */
type Failure = { kind: 'miss'; reason: 'not-found' | 'transient'; host?: true };

function failureOf(err: unknown): Failure {
  if (!(err instanceof OutboundError)) return TRANSIENT;
  switch (err.reason) {
    case 'timeout':
      return TRANSIENT;
    case 'network':
      // Only a name that does not resolve is definitive (mail-only subdomains have no A record).
      return err.message === 'host not found' ? { ...NOT_FOUND, host: true } : TRANSIENT;
    default:
      // blocked (private address), protocol (http, credentials), redirects, too_large.
      return NOT_FOUND;
  }
}

/** Upstream status other than 200: 429 and 5xx are worth a retry, the rest are absence. */
const statusMiss = (status: number): FaviconMiss => (status === 429 || status >= 500 ? TRANSIENT : NOT_FOUND);

type Fetcher = (url: string, accept: string) => Promise<GuardedResponse>;

/**
 * One domain's resolution: every URL asked, and every URL a redirect ended on, is asked once only
 * (`revolut.com/favicon.ico` that redirects to `www.revolut.com/favicon.ico` is not asked again for `www.`).
 * `answered` is set when any server answered with a status, whatever it was.
 */
class Visit {
  readonly seen = new Set<string>();
  answered = false;
  private readonly get: Fetcher;

  constructor(get: Fetcher) {
    this.get = get;
  }

  /** The answer, a failure, or null when the URL was already asked in this resolution. */
  async fetch(url: string, accept: string): Promise<GuardedResponse | Failure | null> {
    if (this.seen.has(url)) return null;
    this.seen.add(url);
    try {
      const res = await this.get(url, accept);
      this.answered = true;
      this.seen.add(res.url);
      return res;
    } catch (err) {
      return failureOf(err);
    }
  }
}

const isFailure = (r: GuardedResponse | Failure): r is Failure => 'kind' in r;

/** The bytes as served: an ICO becomes the PNG of its best entry when it can be read, else stays as is. */
function servedIcon(bytes: Uint8Array): FaviconImage | null {
  const type = sniffImageType(bytes);
  if (!type || !RASTER.has(type)) return null;
  if (type === 'image/x-icon') {
    const png = icoAsPng(bytes, FAVICON_MAX_BYTES);
    if (png) return { kind: 'image', bytes: png, type: 'image/png' };
  }
  return bytes.byteLength <= FAVICON_MAX_BYTES ? { kind: 'image', bytes, type } : null;
}

async function fetchIcon(visit: Visit, url: string): Promise<FaviconResult | Failure | null> {
  const res = await visit.fetch(
    url,
    'image/png,image/x-icon,image/webp,image/gif,image/jpeg;q=0.9,image/*;q=0.5',
  );
  if (!res || isFailure(res)) return res;
  if (res.status !== 200) {
    res.cancel();
    return statusMiss(res.status);
  }
  const declared = (res.headers.get('content-type') ?? '').toLowerCase();
  const length = Number(res.headers.get('content-length'));
  if (declared.includes('svg') || (Number.isFinite(length) && length > FAVICON_FETCH_MAX_BYTES)) {
    res.cancel();
    return NOT_FOUND;
  }
  let bytes: Uint8Array;
  try {
    bytes = await res.read(FAVICON_FETCH_MAX_BYTES);
  } catch (err) {
    return failureOf(err);
  }
  // The declared type is not trusted: an HTML "soft 404" or an SVG served as image/png is refused here.
  return servedIcon(bytes) ?? NOT_FOUND;
}

/**
 * The first HOMEPAGE_MAX_BYTES of the home page. Not cut at the first `</head>`: inline scripts carry that
 * string well before the real end of the head (dyg.agency).
 */
async function fetchHomepage(
  visit: Visit,
  origin: string,
): Promise<{ html: string; url: string } | Failure | null> {
  const res = await visit.fetch(`${origin}/`, 'text/html,application/xhtml+xml;q=0.9');
  if (!res || isFailure(res)) return res;
  const type = (res.headers.get('content-type') ?? '').toLowerCase();
  if (res.status !== 200 || !/text\/html|application\/xhtml\+xml/.test(type)) {
    res.cancel();
    return res.status === 200 ? NOT_FOUND : statusMiss(res.status);
  }
  try {
    const head = await res.readPrefix(HOMEPAGE_MAX_BYTES);
    return { html: new TextDecoder('latin1').decode(head), url: res.url };
  } catch (err) {
    return failureOf(err);
  }
}

/** The web app manifest a page links to (`<link rel="manifest">`), resolved against the page. */
export function manifestLink(html: string, pageUrl: string): string | null {
  for (const m of html.matchAll(/<link\b[^<>]*>/gi)) {
    const attrs = attributes(m[0]);
    if (!(attrs.get('rel') ?? '').toLowerCase().split(/\s+/).includes('manifest')) continue;
    try {
      const url = new URL((attrs.get('href') ?? '').trim(), pageUrl);
      if (url.protocol === 'https:' || url.protocol === 'http:') return url.toString();
    } catch {}
  }
  return null;
}

/**
 * The raster icons of a web app manifest, smallest that is still sharp (48 px or more) first; SVG, `data:`
 * and monochrome-only icons left out.
 */
export function manifestIcons(json: string, manifestUrl: string): string[] {
  let icons: unknown;
  try {
    icons = (JSON.parse(json) as { icons?: unknown })?.icons;
  } catch {
    return [];
  }
  if (!Array.isArray(icons)) return [];
  const found: { url: string; score: number }[] = [];
  for (const icon of icons.slice(0, 50) as Array<Record<string, unknown>>) {
    if (!icon || typeof icon.src !== 'string' || /^data:/i.test(icon.src)) continue;
    if (typeof icon.type === 'string' && icon.type.toLowerCase().includes('svg')) continue;
    if (typeof icon.purpose === 'string' && icon.purpose.trim().toLowerCase() === 'monochrome') continue;
    let url: URL;
    try {
      url = new URL(icon.src, manifestUrl);
    } catch {
      continue;
    }
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || /\.svgz?$/i.test(url.pathname)) continue;
    const side = Math.max(
      0,
      ...String(icon.sizes ?? '')
        .split(/\s+/)
        .map((s) => Number(/^(\d+)x\d+$/i.exec(s)?.[1] ?? 0)),
    );
    found.push({ url: url.toString(), score: side >= 48 ? side : 10_000 - side });
  }
  found.sort((a, b) => a.score - b.score);
  return [...new Set(found.map((f) => f.url))];
}

async function fetchManifestIcons(visit: Visit, url: string): Promise<string[]> {
  const res = await visit.fetch(url, 'application/manifest+json,application/json;q=0.9,*/*;q=0.1');
  if (!res || isFailure(res)) return [];
  if (res.status !== 200) {
    res.cancel();
    return [];
  }
  try {
    const body = await res.read(MANIFEST_MAX_BYTES);
    return manifestIcons(new TextDecoder().decode(body), res.url);
  } catch {
    return [];
  }
}

/** The apple-touch-icon at the root: many sites declare no `<link>` but serve it. */
const TOUCH_ICON_PATH = '/apple-touch-icon.png';

type HostResult = FaviconResult & { answered: boolean };

/**
 * One origin: favicon.ico, then the icons its home page links to, then those of its manifest, then the
 * root apple-touch-icon. `answered`: some request on it got an HTTP answer.
 */
async function fetchHostFavicon(get: Fetcher, origin: string, seen: Set<string>): Promise<HostResult> {
  const visit = new Visit(get);
  for (const url of seen) visit.seen.add(url);
  const done = (r: FaviconResult): HostResult => {
    for (const url of visit.seen) seen.add(url);
    return { ...r, answered: visit.answered };
  };
  let transient = false;
  const first = await fetchIcon(visit, `${origin}/favicon.ico`);
  if (first?.kind === 'image') return done(first);
  if (first && 'host' in first) return done(NOT_FOUND);
  if (first?.reason === 'transient') transient = true;
  const page = await fetchHomepage(visit, origin);
  const candidates: string[] = [];
  if (page && 'kind' in page) {
    if (page.reason === 'transient') transient = true;
  } else if (page) {
    candidates.push(
      ...iconLinks(page.html, page.url)
        .filter((u) => !visit.seen.has(u))
        .slice(0, MAX_LINK_ICONS),
    );
    const manifest = manifestLink(page.html, page.url);
    if (manifest)
      candidates.push(...(await fetchManifestIcons(visit, manifest)).slice(0, MAX_MANIFEST_ICONS));
  }
  candidates.push(`${origin}${TOUCH_ICON_PATH}`);
  for (const url of candidates) {
    const icon = await fetchIcon(visit, url);
    if (icon?.kind === 'image') return done(icon);
    if (icon?.reason === 'transient') transient = true;
  }
  return done(transient ? TRANSIENT : NOT_FOUND);
}

/**
 * One registrable domain: the domain itself, then `www.` (many sites answer only there), each over https
 * and then over plain http when nothing answered on https at all, then the optional icon service
 * (`provider`, an https origin serving `/<domain>/64`), which is the only step that tells a third party
 * which domain was looked up. Redirects are followed by the fetcher, to another host too.
 */
export async function fetchDomainFavicon(
  get: Fetcher,
  domain: string,
  provider?: string,
): Promise<FaviconResult> {
  let transient = false;
  const seen = new Set<string>();
  for (const host of [domain, `www.${domain}`]) {
    const found = await fetchHostFavicon(get, `https://${host}`, seen);
    if (found.kind === 'image') return image(found);
    // A site with no https at all (nothing on 443) still often serves its icon over http. One that answered
    // on https, even with an error, is not asked again over http: that only spent the budget twice.
    if (found.reason === 'transient' && !found.answered) {
      const plain = await fetchHostFavicon(get, `http://${host}`, seen);
      if (plain.kind === 'image') return image(plain);
      if (plain.reason === 'transient') transient = true;
    } else if (found.reason === 'transient') transient = true;
  }
  if (provider) {
    const icon = await fetchIcon(
      new Visit(get),
      `${provider.replace(/\/+$/, '')}/${encodeURIComponent(domain)}/64`,
    );
    if (icon?.kind === 'image') return icon;
    if (icon?.reason === 'transient') transient = true;
  }
  return transient ? TRANSIENT : NOT_FOUND;
}

const image = (r: FaviconImage): FaviconImage => ({ kind: 'image', bytes: r.bytes, type: r.type });

/** Readers remembered per entry; past this, every other reader is treated as a first reader. */
const MAX_READERS_PER_ENTRY = 256;

type Entry = { until: number; result: FaviconResult; costMs: number; readers: Set<string> };

/** Results by domain (shared by every user: a domain's icon is public), with in-flight deduplication. */
export class FaviconCache {
  private readonly entries = new Map<string, Entry>();
  private bytes = 0;
  private readonly inflight = new Map<string, Promise<FaviconResult>>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  get(domain: string): FaviconResult | null {
    const e = this.entries.get(domain);
    if (!e) return null;
    if (e.until > this.now()) return e.result;
    this.drop(domain, e);
    return null;
  }

  /**
   * The cached result for `userId`, and how long to wait before answering it: the entry's fetch time the
   * first time this user reads it, else 0. The cache is shared, so an instant answer to a user who never
   * asked for the domain would tell them someone else on the instance got mail from it (audit L2).
   */
  read(domain: string, userId: string): { result: FaviconResult; delayMs: number } | null {
    const result = this.get(domain);
    const e = this.entries.get(domain);
    if (!result || !e) return null;
    if (e.readers.has(userId)) return { result, delayMs: 0 };
    if (e.readers.size < MAX_READERS_PER_ENTRY) e.readers.add(userId);
    return { result, delayMs: e.costMs };
  }

  /** Records that `userId` already waited for this entry (they triggered or joined its fetch). */
  markRead(domain: string, userId: string): void {
    const e = this.entries.get(domain);
    if (e && e.readers.size < MAX_READERS_PER_ENTRY) e.readers.add(userId);
  }

  /** `costMs`: how long the fetch took, replayed to each user's first read of the entry. */
  set(domain: string, result: FaviconResult, costMs = 0): void {
    const old = this.entries.get(domain);
    if (old) this.drop(domain, old);
    const ttl = result.kind === 'image' ? FAVICON_TTL_MS.image : FAVICON_TTL_MS[result.reason];
    this.entries.set(domain, {
      until: this.now() + ttl,
      result,
      costMs: Math.max(0, Math.min(costMs, FAVICON_BUDGET_MS)),
      readers: new Set(),
    });
    if (result.kind === 'image') this.bytes += result.bytes.byteLength;
    while (this.entries.size > CACHE_MAX_ENTRIES || this.bytes > CACHE_MAX_BYTES) {
      const [oldest, e] = this.entries.entries().next().value as [string, Entry];
      this.drop(oldest, e);
    }
  }

  /** The running resolution of `domain`, or a new one. */
  once(domain: string, run: () => Promise<FaviconResult>): Promise<FaviconResult> {
    let p = this.inflight.get(domain);
    if (!p) {
      p = run().finally(() => this.inflight.delete(domain));
      this.inflight.set(domain, p);
    }
    return p;
  }

  private drop(domain: string, e: Entry): void {
    this.entries.delete(domain);
    if (e.result.kind === 'image') this.bytes -= e.result.bytes.byteLength;
  }
}

/**
 * The icon service asked last, only when PLIMAIL_FAVICON_PROVIDER names one (`https://` URL). Off by default:
 * the service would learn the domain of every sender shown in a message list.
 */
export function faviconProviderFrom(env: Record<string, string | undefined>): string | undefined {
  const v = env.PLIMAIL_FAVICON_PROVIDER?.trim();
  if (!v || v.toLowerCase() === 'off' || !v.startsWith('https://')) return undefined;
  return v;
}

export type FaviconDeps = {
  outbound: Outbound;
  cache: FaviconCache;
  now?: () => number;
  provider?: string;
};

/**
 * The favicon of a registrable domain (see registrableDomain: the caller never passes a subdomain), from
 * the cache or fetched.
 */
export function resolveFavicon(domain: string, deps: FaviconDeps): Promise<FaviconResult> {
  const now = deps.now ?? Date.now;
  const hit = deps.cache.get(domain);
  netMeter.count('https', 'favicon cache', hit ? `hit:${hit.kind}` : 'miss');
  if (hit) return Promise.resolve(hit);
  return deps.cache.once(domain, async () => {
    const started = now();
    const deadline = started + FAVICON_BUDGET_MS;
    const get: Fetcher = (url, accept) => {
      const left = deadline - now();
      if (left <= 0) return Promise.reject(new OutboundError('timeout', 'budget spent'));
      return guardedFetch(deps.outbound, url, {
        method: 'GET',
        headers: { Accept: accept, 'User-Agent': 'Mozilla/5.0 (compatible; Plimail favicon)' },
        headersTimeoutMs: Math.min(FAVICON_HEADERS_TIMEOUT_MS, left),
        timeoutMs: Math.min(FAVICON_FETCH_TIMEOUT_MS, left),
        lenient: true,
      });
    };
    const result = await fetchDomainFavicon(get, domain, deps.provider);
    deps.cache.set(domain, result, now() - started);
    return result;
  });
}
