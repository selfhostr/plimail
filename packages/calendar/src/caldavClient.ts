// CalDAV client. Discovers calendars and reads and writes events over WebDAV.
// Every request goes through the injected pinned-IP fetch and host policy, as server-provided hrefs
// are attacker-influenced.
//
// Credentials are bound to origins. A creds object carries the origins its password may go to: the
// origin of the account's server URL, and nothing else. A redirect, href or SRV target on any other
// origin is not followed but fails with an error naming it, so the user can enter it as the server
// URL if it is right. Same-origin redirects are followed.
//
// Ported from the old backend's services/caldavClient.js (written by laupernoe). Changes: the safe
// fetch, host validation and DNS lookups are injected (CaldavTransport) instead of imported, and
// the per-origin auth scheme cache belongs to a CaldavClient instance instead of the module.

import { createHash, randomBytes } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import { assertCaldavMethodAllowed } from './readOnly.ts';

const parser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  trimValues: false,
  processEntities: { maxTotalExpansions: 10_000_000, maxExpansionDepth: 10 },
});

// The parsed XML is untyped by nature.
type Node = Record<string, unknown>;

const toArray = <T = unknown>(x: unknown): T[] => (Array.isArray(x) ? (x as T[]) : x == null ? [] : [x as T]);
const isNode = (x: unknown): x is Node => typeof x === 'object' && x !== null && !Array.isArray(x);
const textOf = (node: unknown): string => {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (isNode(node) && '#text' in node) return String(node['#text']);
  return '';
};
const absolute = (href: string, base: string): string => {
  try {
    return new URL(href, base).href;
  } catch {
    return href;
  }
};
const escapeXml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const multistatusResponses = (xmlText: string): Node[] => {
  const doc = parser.parse(xmlText) as Node;
  const ms = isNode(doc?.multistatus) ? doc.multistatus : null;
  return toArray<unknown>(ms?.response).filter(isNode);
};

// SabreDAV writes each trailing CR as &#13; and the parser leaves numeric references.
function decodeCharRefs(str: string): string {
  return str.replace(/&#([xX][0-9a-fA-F]+|\d+);/g, (match, code: string) => {
    const cp = /^[xX]/.test(code) ? Number.parseInt(code.slice(1), 16) : Number.parseInt(code, 10);
    if (!Number.isFinite(cp) || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return match;
    return String.fromCodePoint(cp);
  });
}

function propsOf(response: Node): Node {
  const merged: Node = {};
  for (const ps of toArray<unknown>(response.propstat)) {
    if (!isNode(ps)) continue;
    const status = textOf(ps.status);
    if (status && !/\b2\d\d\b/.test(status)) continue;
    if (isNode(ps.prop)) Object.assign(merged, ps.prop);
  }
  return merged;
}

export type CaldavErrorFlags = {
  status?: number;
  conflict?: boolean;
  notFound?: boolean;
  forbidden?: boolean;
  unsupported?: boolean;
  tooLarge?: boolean;
  /** The URL on another origin the server pointed to. */
  otherOrigin?: string;
};

/** Every failure of a CalDAV exchange, with what the routes map to an HTTP answer. */
export class CaldavError extends Error {
  readonly status?: number;
  readonly conflict: boolean;
  readonly notFound: boolean;
  readonly forbidden: boolean;
  readonly unsupported: boolean;
  readonly tooLarge: boolean;
  readonly otherOrigin?: string;
  constructor(message: string, flags: CaldavErrorFlags = {}, options?: ErrorOptions) {
    super(message, options);
    this.name = 'CaldavError';
    this.status = flags.status;
    this.conflict = flags.conflict ?? false;
    this.notFound = flags.notFound ?? false;
    this.forbidden = flags.forbidden ?? false;
    this.unsupported = flags.unsupported ?? false;
    this.tooLarge = flags.tooLarge ?? false;
    this.otherOrigin = flags.otherOrigin;
  }
}

const statusOf = (err: unknown): number | undefined => (err instanceof CaldavError ? err.status : undefined);
const flagOf = (err: unknown, flag: 'tooLarge' | 'otherOrigin'): boolean =>
  err instanceof CaldavError && Boolean(err[flag]);

/** Thrown by a transport that stopped reading an answer at `limit` bytes; the client reports it as too large. */
export class ResponseTooLargeError extends Error {
  readonly limit: number;
  constructor(limit: number) {
    super(`Response exceeds ${limit} bytes`);
    this.name = 'ResponseTooLargeError';
    this.limit = limit;
  }
}

const MAX_REDIRECTS = 5;
const WELL_KNOWN_PATHS = [
  '/.well-known/caldav',
  '/dav/',
  '/caldav/',
  '/remote.php/dav/',
  '/dav.php/',
  '/cal.php/',
  '/SOGo/dav/',
  '/webdav/caldav/',
];
const REQUEST_TIMEOUT_MS = 30000;

// Every body is read through readBody against one of these caps. Discovery answers are small. An
// etag listing runs to a few hundred bytes per event, so a calendar of 100,000 events fits in the
// listing cap. Event data is fetched in batches that are split when they exceed theirs, so the
// event cap is in practice the size of one event, attachments included.
export const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
export const MAX_LISTING_BYTES = 50 * 1024 * 1024;
export const MAX_EVENT_DATA_BYTES = 25 * 1024 * 1024;
export const MULTIGET_BATCH = 100;

export type SrvRecord = { name: string; port: number };

/**
 * What the client needs from the outside world. `fetch` is the pinned-IP safe fetch (it resolves
 * the host once, refuses private addresses unless allowed, and with `plaintextPrivateOnly` refuses
 * plaintext http to a public address); `validateHost` is the admin host policy.
 */
export type CaldavTransport = {
  fetch(
    url: string,
    init: RequestInit,
    policy: { allowPrivate: boolean; plaintextPrivateOnly: boolean; maxBytes?: number },
  ): Promise<Response>;
  /** An error message when the host may not be contacted, else null. */
  validateHost(hostname: string, opts: { allowPrivate: boolean }): Promise<string | null>;
  resolveSrv?(name: string): Promise<SrvRecord[]>;
  resolveTxt?(name: string): Promise<string[][]>;
};

/** The credentials for one CalDAV server: its password goes to that server's origin only. */
export type CaldavCredentials = {
  username: string;
  password: string;
  allowPrivate: boolean;
  origins: string[];
};

const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

export function bindCredentials(
  serverUrl: string,
  {
    username,
    password,
    allowPrivate = false,
  }: { username: string; password: string; allowPrivate?: boolean },
): CaldavCredentials {
  const origin = originOf(serverUrl);
  if (!origin || origin === 'null') throw new CaldavError('Invalid server URL');
  return { username, password, allowPrivate, origins: [origin] };
}

function otherOriginError(url: string, creds: CaldavCredentials): CaldavError {
  return new CaldavError(
    `The CalDAV server points to ${url}, which is not on ${creds.origins[0] || "the account's server"}. ` +
      'Plimail only sends the password to the server it was given; if that address is right, enter it as the server URL.',
    { otherOrigin: url },
  );
}

function tooLargeError(url: string, limit: number): CaldavError {
  return new CaldavError(`The CalDAV server sent more than ${Math.round(limit / 1048576)} MB for ${url}`, {
    tooLarge: true,
  });
}

function discard(res: Response): Promise<void> {
  return res.body?.cancel().catch(() => {}) ?? Promise.resolve();
}

// The body as text, refused past `limit` bytes as they arrive rather than once they are all held.
async function readBody(res: Response, url: string, limit = MAX_RESPONSE_BYTES): Promise<string> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    await discard(res);
    throw tooLargeError(url, limit);
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        throw tooLargeError(url, limit);
      }
      chunks.push(value);
    }
  } catch (err) {
    if (flagOf(err, 'tooLarge')) throw err;
    if (err instanceof Error && err.name === 'TimeoutError') {
      throw new CaldavError('CalDAV server did not respond (timed out)', {}, { cause: err });
    }
    throw new CaldavError(
      `Could not read the CalDAV server's answer: ${(err as Error).message}`,
      {},
      { cause: err },
    );
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/**
 * Pure. The Authorization header answering an RFC 7616 Digest challenge, or null for a challenge
 * that is not Digest or uses an algorithm unknown here.
 */
export function digestHeader(
  challenge: string,
  {
    username,
    password,
    method,
    url,
    cnonce = randomBytes(8).toString('hex'),
  }: { username: string; password: string; method: string; url: string; cnonce?: string },
): string | null {
  const at = challenge.search(/digest\s/i);
  if (at < 0) return null;
  const params: Record<string, string> = {};
  for (const m of challenge.slice(at + 7).matchAll(/([a-zA-Z-]+)=(?:"([^"]*)"|([^\s,]+))/g)) {
    const key = (m[1] ?? '').toLowerCase();
    if (!(key in params)) params[key] = m[2] ?? m[3] ?? '';
  }
  const algorithm = (params.algorithm || 'MD5').toUpperCase();
  const hashName = ({ MD5: 'md5', 'SHA-256': 'sha256' } as Record<string, string>)[algorithm];
  if (!hashName || !params.nonce) return null;
  const hash = (str: string) => createHash(hashName).update(str).digest('hex');
  const parsed = new URL(url);
  const uri = parsed.pathname + parsed.search;
  const ha1 = hash(`${username}:${params.realm ?? ''}:${password}`);
  const ha2 = hash(`${method}:${uri}`);
  const qop = (params.qop || '')
    .split(',')
    .map((q) => q.trim())
    .includes('auth')
    ? 'auth'
    : null;
  const nc = '00000001';
  const response = qop
    ? hash(`${ha1}:${params.nonce}:${nc}:${cnonce}:${qop}:${ha2}`)
    : hash(`${ha1}:${params.nonce}:${ha2}`);
  const quote = (str: string) => String(str).replace(/["\\]/g, '\\$&');
  return [
    `Digest username="${quote(username)}"`,
    `realm="${quote(params.realm ?? '')}"`,
    `nonce="${quote(params.nonce)}"`,
    `uri="${quote(uri)}"`,
    `algorithm=${algorithm}`,
    `response="${response}"`,
    ...(params.opaque != null ? [`opaque="${quote(params.opaque)}"`] : []),
    ...(qop ? [`qop=${qop}`, `nc=${nc}`, `cnonce="${cnonce}"`] : []),
  ].join(', ');
}

const authFailed = () =>
  new CaldavError('Authentication failed, check the username and app password', { status: 401 });
const BASIC_RE = /(^|[\s,])basic(\s|,|$)/i;

/** Pure. The href of a property in the first response of a multistatus, made absolute. */
export function parseHref(xmlText: string, key: string, baseUrl: string): string | null {
  const response = multistatusResponses(xmlText)[0];
  if (!response) return null;
  const val = propsOf(response)[key];
  const href = toArray(isNode(val) ? (val.href ?? val) : val)[0];
  const text = textOf(href).trim();
  return text ? absolute(text, baseUrl) : null;
}

/** Pure. The mailto addresses of a calendar-user-address-set, lowercased, in the server's order. */
export function parseAddresses(xmlText: string): string[] {
  const response = multistatusResponses(xmlText)[0];
  if (!response) return [];
  const set = propsOf(response)['calendar-user-address-set'];
  const out: string[] = [];
  for (const href of toArray(isNode(set) ? (set.href ?? set) : set)) {
    const m = /^mailto:(.+)$/i.exec(textOf(href).trim());
    let email: string | null = null;
    try {
      email = m?.[1] ? decodeURIComponent(m[1]).trim().toLowerCase() : null;
    } catch {
      email = null;
    }
    if (email && !out.includes(email)) out.push(email);
  }
  return out;
}

export type RemoteCalendar = {
  url: string;
  name: string;
  color: string | null;
  ctag: string | null;
  readOnly: boolean;
};

// Writable unless the server lists privileges and write is not among them. No list says nothing.
function readOnlyFrom(privilegeSet: unknown): boolean {
  if (!isNode(privilegeSet)) return false;
  const privileges = toArray(privilegeSet.privilege);
  if (!privileges.length) return false;
  return !privileges.some((p) => isNode(p) && ('write' in p || 'write-content' in p || 'all' in p));
}

function colorFrom(raw: unknown): string | null {
  const m = /^#?([0-9a-fA-F]{6})/.exec(textOf(raw).trim());
  return m?.[1] ? `#${m[1].toLowerCase()}` : null;
}

function lastSegment(url: string): string {
  const seg = url.replace(/\/$/, '').split('/').pop() ?? '';
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

/** Pure. Calendars able to hold events, out of a Depth 1 PROPFIND of the calendar home. */
export function parseCalendars(xmlText: string, baseUrl: string): RemoteCalendar[] {
  const calendars: RemoteCalendar[] = [];
  for (const response of multistatusResponses(xmlText)) {
    const props = propsOf(response);
    if (!isNode(props.resourcetype) || !('calendar' in props.resourcetype)) continue;
    const compSet = props['supported-calendar-component-set'];
    const comps = toArray(isNode(compSet) ? compSet.comp : undefined).map((c) =>
      isNode(c) ? c['@_name'] : undefined,
    );
    if (comps.length && !comps.includes('VEVENT')) continue;
    const href = textOf(response.href).trim();
    if (!href) continue;
    const url = absolute(href, baseUrl);
    calendars.push({
      url,
      name: textOf(props.displayname).trim() || lastSegment(url) || 'Calendar',
      color: colorFrom(props['calendar-color']),
      ctag: textOf(props.getctag).trim() || null,
      readOnly: readOnlyFrom(props['current-user-privilege-set']),
    });
  }
  return calendars;
}

/** Servers spell one href several ways (%40 or @, %7B or {), so hrefs compare through this. */
export function hrefKey(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname
      .split('/')
      .map((seg) => {
        try {
          return decodeURIComponent(seg);
        } catch {
          return seg;
        }
      })
      .join('/')}`;
  } catch {
    return url;
  }
}

export type RemoteResource = {
  /** The href as the server wrote it, which goes back in a multiget. */
  rawHref: string;
  url: string;
  etag: string | null;
  ical: string | null;
  /** Set instead of `ical` for one event that could not be fetched (too large). */
  error?: string;
};

/**
 * Pure. A listing or multiget. A 507 anywhere means the server cut the answer short, which must not
 * read as "the other events are gone".
 */
export function parseResources(xmlText: string, calendarUrl: string): RemoteResource[] {
  const responses = multistatusResponses(xmlText);
  if (responses.some((r) => /\b507\b/.test(textOf(r.status)))) {
    throw new CaldavError('CalDAV server returned a truncated response');
  }
  const self = absolute(calendarUrl, calendarUrl).replace(/\/$/, '');
  const out: RemoteResource[] = [];
  for (const response of responses) {
    const rawHref = textOf(response.href).trim();
    if (!rawHref) continue;
    const url = absolute(rawHref, calendarUrl);
    if (url.replace(/\/$/, '') === self) continue;
    const props = propsOf(response);
    if (isNode(props.resourcetype) && 'collection' in props.resourcetype) continue;
    const contentType = textOf(props.getcontenttype);
    if (contentType && !/calendar/i.test(contentType)) continue;
    const data = decodeCharRefs(textOf(props['calendar-data'])).trim();
    out.push({ rawHref, url, etag: textOf(props.getetag).trim() || null, ical: data || null });
  }
  return out;
}

/** Never an empty list: no calendar at all is an error, not an account whose calendars were deleted. */
export function requireCalendars(
  { calendars, elsewhere }: { calendars: RemoteCalendar[]; elsewhere: RemoteCalendar[] },
  creds: CaldavCredentials,
  hint?: Error | null,
): RemoteCalendar[] {
  if (calendars.length) return calendars;
  const other = elsewhere[0];
  if (other) throw otherOriginError(other.url, creds);
  if (hint) throw hint;
  throw new CaldavError('No calendars found for this account');
}

const QUERY_UNSUPPORTED = new Set([400, 403, 405, 415, 422, 501]);
const MOVE_UNSUPPORTED = new Set([403, 405, 501, 502]);

type RequestOptions = {
  depth?: number;
  body?: string;
  headers?: Record<string, string>;
  contentType?: string;
  /** Cap on the answer, enforced while it is read off the socket. Defaults to MAX_RESPONSE_BYTES. */
  maxBytes?: number;
};

const HOME_PROPFIND = `<?xml version="1.0" encoding="utf-8"?>
<propfind xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/" xmlns:A="http://apple.com/ns/ical/"><prop>
  <resourcetype/><displayname/><current-user-privilege-set/><CS:getctag/><A:calendar-color/><C:supported-calendar-component-set/>
</prop></propfind>`;

// A write that replaces or removes an event names the version it was made from, so a change made
// elsewhere in the meantime is a conflict rather than overwritten. Without one there is no safe write.
function requireVersion(etag: string | null | undefined): asserts etag is string {
  if (!etag)
    throw new CaldavError('The version of this event on the server is not known, so it was not changed');
}

export type SchedulingInfo = { serverSchedules: boolean; addresses: string[] };
export type CalendarListing = { home: string; calendars: RemoteCalendar[]; elsewhere: RemoteCalendar[] };

export class CaldavClient {
  readonly #transport: CaldavTransport;
  // The auth scheme each origin last asked for. An origin known to want Digest is first asked
  // without credentials, so its challenge comes back and the password never goes out as Basic.
  readonly #schemes = new Map<string, 'basic' | 'digest'>();
  // The URL an answer came from, after redirects.
  readonly #landed = new WeakMap<Response, string>();

  constructor(transport: CaldavTransport) {
    this.#transport = transport;
  }

  forgetAuthSchemes(): void {
    this.#schemes.clear();
  }

  #rememberScheme(origin: string, scheme: 'basic' | 'digest'): void {
    if (this.#schemes.size >= 1000) this.#schemes.clear();
    this.#schemes.set(origin, scheme);
  }

  // Redirects are followed here rather than by fetch, which would change the verb, and only within
  // the origins the credentials are bound to. No credentials go out until the origin has answered
  // with a challenge: Digest when it offers it, Basic otherwise. An origin that took Basic gets it up
  // front from then on, which saves the round trip; one that asked for Digest is asked again each
  // time, as each answer needs a fresh nonce.
  async #request(
    method: string,
    url: string,
    creds: CaldavCredentials,
    opts: RequestOptions = {},
    hops = 0,
  ): Promise<Response> {
    // Before anything else, redirect hops included (they re-enter here): no write verb leaves while off.
    assertCaldavMethodAllowed(method);
    const { depth, body, headers = {}, contentType = 'application/xml; charset=utf-8' } = opts;
    const { username, password, allowPrivate } = creds;
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      throw new CaldavError('Invalid server URL');
    }
    if (!creds.origins.includes(target.origin)) throw otherOriginError(url, creds);
    const hostErr = await this.#transport.validateHost(target.hostname, { allowPrivate });
    if (hostErr) throw new CaldavError(hostErr);
    const basic = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
    const all: Record<string, string> = { ...headers };
    if (body) all['Content-Type'] = contentType;
    if (depth != null) all.Depth = String(depth);
    if (this.#schemes.get(target.origin) === 'basic') all.Authorization = basic;
    const send = async () => {
      try {
        return await this.#transport.fetch(
          url,
          { method, headers: all, body, redirect: 'manual', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
          { allowPrivate, plaintextPrivateOnly: true, maxBytes: opts.maxBytes ?? MAX_RESPONSE_BYTES },
        );
      } catch (err) {
        if (err instanceof ResponseTooLargeError) throw tooLargeError(url, err.limit);
        if (err instanceof Error && err.name === 'TimeoutError') {
          throw new CaldavError('CalDAV server did not respond (timed out)', {}, { cause: err });
        }
        // fetch reports a refused connection as "fetch failed", with the safe fetch's reason as the cause.
        const reason = (err as { cause?: { message?: string }; message?: string }) ?? {};
        throw new CaldavError(
          `Could not reach the CalDAV server: ${reason.cause?.message || reason.message}`,
          {},
          { cause: err },
        );
      }
    };
    let res = await send();
    if (res.status === 401) {
      const challenge = res.headers.get('www-authenticate') || '';
      await discard(res);
      const digest = digestHeader(challenge, { username, password, method, url });
      const sentBasic = all.Authorization === basic;
      if (digest) {
        all.Authorization = digest;
        this.#rememberScheme(target.origin, 'digest');
      } else if (!sentBasic && (!challenge || BASIC_RE.test(challenge))) {
        all.Authorization = basic;
      } else {
        if (!sentBasic && challenge) {
          throw new CaldavError('The CalDAV server asks for a sign-in method Plimail does not support', {
            status: 401,
          });
        }
        throw authFailed();
      }
      res = await send();
      if (res.status !== 401 && all.Authorization === basic) this.#rememberScheme(target.origin, 'basic');
    }
    if (res.status === 401) {
      await discard(res);
      throw authFailed();
    }
    const location = res.headers.get('location');
    if ([301, 302, 303, 307, 308].includes(res.status) && location) {
      await discard(res);
      if (hops >= MAX_REDIRECTS) throw new CaldavError('The CalDAV server redirected too many times');
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        throw new CaldavError('The CalDAV server redirected to an invalid address');
      }
      if (!creds.origins.includes(next.origin)) throw otherOriginError(next.href, creds);
      return this.#request(method, next.href, creds, opts, hops + 1);
    }
    this.#landed.set(res, url);
    return res;
  }

  // Relative hrefs in an answer are relative to where it came from, not to where the request began.
  #urlOf(res: Response, fallback: string): string {
    return this.#landed.get(res) ?? fallback;
  }

  // The body of a successful answer, and the URL it came from.
  async #dav(
    method: string,
    url: string,
    creds: CaldavCredentials,
    opts: RequestOptions = {},
    limit = MAX_RESPONSE_BYTES,
  ): Promise<{ text: string; url: string }> {
    const res = await this.#request(method, url, creds, { ...opts, maxBytes: limit });
    if (!res.ok) {
      await discard(res);
      throw new CaldavError(`CalDAV request failed (${res.status} ${res.statusText})`, {
        status: res.status,
      });
    }
    const at = this.#urlOf(res, url);
    return { text: await readBody(res, at, limit), url: at };
  }

  async #propfindHref(
    url: string,
    prop: string,
    key: string,
    creds: CaldavCredentials,
  ): Promise<string | null> {
    const body = `<?xml version="1.0" encoding="utf-8"?>
<propfind xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><prop>${prop}</prop></propfind>`;
    const answer = await this.#dav('PROPFIND', url, creds, { depth: 0, body });
    return parseHref(answer.text, key, answer.url);
  }

  /**
   * RFC 6638. Whether the server delivers invitations itself (calendar-auto-schedule), and the
   * addresses an organizer may use there. Anything that fails reads as "the server does not",
   * except a refused password.
   */
  async schedulingInfo(calendarUrl: string, creds: CaldavCredentials): Promise<SchedulingInfo> {
    let serverSchedules = false;
    try {
      const res = await this.#request('OPTIONS', calendarUrl, creds);
      await discard(res);
      serverSchedules =
        res.ok && /(^|[\s,])calendar-auto-schedule([\s,]|$)/i.test(res.headers.get('dav') || '');
    } catch (err) {
      if (statusOf(err) === 401) throw err;
    }
    let addresses: string[] = [];
    try {
      const principal = await this.#propfindHref(
        calendarUrl,
        '<current-user-principal/>',
        'current-user-principal',
        creds,
      );
      if (principal) {
        const body = `<?xml version="1.0" encoding="utf-8"?>
<propfind xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><prop><C:calendar-user-address-set/></prop></propfind>`;
        addresses = parseAddresses((await this.#dav('PROPFIND', principal, creds, { depth: 0, body })).text);
      }
    } catch (err) {
      if (statusOf(err) === 401) throw err;
    }
    return { serverSchedules: serverSchedules && addresses.length > 0, addresses };
  }

  // RFC 6764: a domain can name its CalDAV host and path in DNS.
  async #srvCandidate(hostname: string): Promise<string | null> {
    const { resolveSrv, resolveTxt } = this.#transport;
    if (!resolveSrv) return null;
    try {
      const [srv] = await resolveSrv(`_caldavs._tcp.${hostname}`);
      if (!srv?.name) return null;
      const txt = resolveTxt ? await resolveTxt(`_caldavs._tcp.${hostname}`).catch(() => []) : [];
      const path =
        txt
          .flat()
          .find((t) => t.startsWith('path='))
          ?.slice(5) || '/';
      return `https://${srv.name}:${srv.port}${path}`;
    } catch {
      return null;
    }
  }

  // The URL the user gave, then the standard and the common locations on that server. A server
  // that answers but names no principal may still hold the calendars at the URL itself. A candidate
  // on another origin, from SRV or a redirect, is not tried with the password but kept as the hint
  // to give when nothing on this origin answers.
  async #resolvePrincipal(
    serverUrl: string,
    creds: CaldavCredentials,
  ): Promise<{ principal: string; hint: CaldavError | null }> {
    const { origin, hostname } = new URL(serverUrl);
    const candidates = [serverUrl, ...WELL_KNOWN_PATHS.map((path) => `${origin}${path}`)];
    const srv = await this.#srvCandidate(hostname);
    if (srv) candidates.splice(1, 0, srv);
    let answered = false;
    let lastErr: unknown = null;
    let hint: CaldavError | null = null;
    for (const base of candidates) {
      try {
        const principal = await this.#propfindHref(
          base,
          '<current-user-principal/>',
          'current-user-principal',
          creds,
        );
        if (principal) return { principal, hint };
        if (base === serverUrl) answered = true;
      } catch (err) {
        if (statusOf(err) === 401 || flagOf(err, 'tooLarge')) throw err;
        if (flagOf(err, 'otherOrigin')) hint ||= err as CaldavError;
        else lastErr = err;
      }
    }
    if (answered || (!lastErr && !hint)) return { principal: serverUrl, hint };
    throw hint || lastErr;
  }

  async #calendarHome(principal: string, creds: CaldavCredentials): Promise<string> {
    try {
      return (
        (await this.#propfindHref(principal, '<C:calendar-home-set/>', 'calendar-home-set', creds)) ||
        principal
      );
    } catch (err) {
      if (statusOf(err) === 401 || flagOf(err, 'otherOrigin') || flagOf(err, 'tooLarge')) throw err;
      return principal;
    }
  }

  /** Where an account's calendars are listed, found from its server URL. Several requests; worth keeping. */
  async discoverHome(
    serverUrl: string,
    creds: CaldavCredentials,
  ): Promise<{ home: string; hint: Error | null }> {
    const { principal, hint } = await this.#resolvePrincipal(serverUrl, creds);
    return { home: await this.#calendarHome(principal, creds), hint };
  }

  /**
   * The calendars a home lists, with their ctags, in one request. One the home lists on another
   * origin cannot be read with these credentials, so it comes back apart, under `elsewhere`. `home`
   * is where the listing came from, redirects followed.
   */
  async listCalendars(home: string, creds: CaldavCredentials): Promise<CalendarListing> {
    const answer = await this.#dav('PROPFIND', home, creds, { depth: 1, body: HOME_PROPFIND });
    const all = parseCalendars(answer.text, answer.url);
    const calendars = all.filter((c) => creds.origins.includes(originOf(c.url) ?? ''));
    return { home: answer.url, calendars, elsewhere: all.filter((c) => !calendars.includes(c)) };
  }

  /**
   * Whether a calendar's own URL answers that it is gone (404 or 410). Any other answer proves
   * nothing, so the caller keeps the calendar; an error is thrown.
   */
  async calendarGone(url: string, creds: CaldavCredentials): Promise<boolean> {
    try {
      await this.#dav('PROPFIND', url, creds, {
        depth: 0,
        body: '<?xml version="1.0" encoding="utf-8"?><propfind xmlns="DAV:"><prop><resourcetype/></prop></propfind>',
      });
      return false;
    } catch (err) {
      const status = statusOf(err);
      if (status === 404 || status === 410) return true;
      throw err;
    }
  }

  async discoverCalendars({
    serverUrl,
    username,
    password,
    allowPrivate = false,
  }: {
    serverUrl: string;
    username: string;
    password: string;
    allowPrivate?: boolean;
  }): Promise<RemoteCalendar[]> {
    const creds = bindCredentials(serverUrl, { username, password, allowPrivate });
    const { home, hint } = await this.discoverHome(serverUrl, creds);
    return requireCalendars(await this.listCalendars(home, creds), creds, hint);
  }

  /**
   * The first of these hosts that serves CalDAV with these credentials. Each try binds them to that
   * host's origin, so a mail password reaches only the hosts given, never one a redirect, an href or
   * an SRV record names. When none serves CalDAV, the host one of them pointed to is the useful answer.
   */
  async findCalDavServer(
    hosts: string[],
    {
      username,
      password,
      allowPrivate = false,
    }: { username: string; password: string; allowPrivate?: boolean },
  ): Promise<{ serverUrl: string; calendars: RemoteCalendar[] }> {
    const errors: unknown[] = [];
    for (const host of [...new Set(hosts.filter(Boolean))]) {
      const serverUrl = `https://${host}/`;
      try {
        const calendars = await this.discoverCalendars({ serverUrl, username, password, allowPrivate });
        return { serverUrl, calendars };
      } catch (err) {
        errors.push(err);
      }
    }
    throw (
      errors.find((e) => flagOf(e, 'otherOrigin')) ||
      errors.at(-1) ||
      new CaldavError('No CalDAV server found')
    );
  }

  /** Hrefs and etags of every event in a calendar. Complete or throwing, never partial. */
  async listEvents(calendarUrl: string, creds: CaldavCredentials): Promise<RemoteResource[]> {
    const body = `<?xml version="1.0" encoding="utf-8"?>
<C:calendar-query xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><prop><getetag/></prop>
<C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT"/></C:comp-filter></C:filter></C:calendar-query>`;
    try {
      const answer = await this.#dav('REPORT', calendarUrl, creds, { depth: 1, body }, MAX_LISTING_BYTES);
      return parseResources(answer.text, answer.url);
    } catch (err) {
      if (!QUERY_UNSUPPORTED.has(statusOf(err) ?? 0)) throw err;
    }
    const listing = await this.#dav(
      'PROPFIND',
      calendarUrl,
      creds,
      {
        depth: 1,
        body: `<?xml version="1.0" encoding="utf-8"?>
<propfind xmlns="DAV:"><prop><getetag/><getcontenttype/><resourcetype/></prop></propfind>`,
      },
      MAX_LISTING_BYTES,
    );
    return parseResources(listing.text, listing.url);
  }

  // A batch over the cap is asked for again in halves. A single event over it comes back with an
  // error instead of its data, so that one event is reported and the others still sync. The href
  // as the server wrote it goes in the request, and the URL it resolved to fetches the event alone.
  async #multiget(
    calendarUrl: string,
    batch: { rawHref: string; url: string }[],
    creds: CaldavCredentials,
  ): Promise<RemoteResource[]> {
    const hrefs = batch.map((e) => `<href>${escapeXml(e.rawHref)}</href>`).join('');
    const body = `<?xml version="1.0" encoding="utf-8"?>
<C:calendar-multiget xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><prop><getetag/><C:calendar-data/></prop>${hrefs}</C:calendar-multiget>`;
    try {
      const answer = await this.#dav('REPORT', calendarUrl, creds, { depth: 1, body }, MAX_EVENT_DATA_BYTES);
      return parseResources(answer.text, answer.url);
    } catch (err) {
      if (flagOf(err, 'tooLarge')) {
        const only = batch[0];
        if (batch.length === 1 && only) {
          return [
            {
              rawHref: only.rawHref,
              url: only.url,
              etag: null,
              ical: null,
              error: `The event at ${only.url} is larger than ${MAX_EVENT_DATA_BYTES / 1048576} MB`,
            },
          ];
        }
        const half = Math.ceil(batch.length / 2);
        return [
          ...(await this.#multiget(calendarUrl, batch.slice(0, half), creds)),
          ...(await this.#multiget(calendarUrl, batch.slice(half), creds)),
        ];
      }
      if (!QUERY_UNSUPPORTED.has(statusOf(err) ?? 0)) throw err;
    }
    const events: RemoteResource[] = [];
    for (const { rawHref, url } of batch) {
      try {
        const one = await this.getEvent(url, creds);
        if (one) events.push({ rawHref, url, ...one });
      } catch (err) {
        if (!flagOf(err, 'tooLarge')) throw err;
        events.push({ rawHref, url, etag: null, ical: null, error: (err as Error).message });
      }
    }
    return events;
  }

  /** The data of these events, by multiget in batches. A bare href is read against the calendar's URL. */
  async fetchEvents(
    calendarUrl: string,
    entries: (string | { rawHref: string; url: string })[],
    creds: CaldavCredentials,
  ): Promise<RemoteResource[]> {
    const all = entries.map((e) =>
      typeof e === 'string' ? { rawHref: e, url: absolute(e, calendarUrl) } : e,
    );
    const events: RemoteResource[] = [];
    for (let i = 0; i < all.length; i += MULTIGET_BATCH) {
      events.push(...(await this.#multiget(calendarUrl, all.slice(i, i + MULTIGET_BATCH), creds)));
    }
    return events;
  }

  /** One event, or null when the server says it is gone. */
  async getEvent(
    url: string,
    creds: CaldavCredentials,
  ): Promise<{ etag: string | null; ical: string } | null> {
    const res = await this.#request('GET', url, creds, { maxBytes: MAX_EVENT_DATA_BYTES });
    if (res.status === 404 || res.status === 410) {
      await discard(res);
      return null;
    }
    if (!res.ok) {
      await discard(res);
      throw new CaldavError(`CalDAV request failed (${res.status} ${res.statusText})`, {
        status: res.status,
      });
    }
    return { etag: res.headers.get('etag'), ical: await readBody(res, url, MAX_EVENT_DATA_BYTES) };
  }

  /**
   * Creates (`create`, If-None-Match: *) or replaces (If-Match: etag) an event. 412 is a conflict:
   * the event is not the version this edit was made from. The etag returned is the one the server
   * gave for what was sent, if it stored it unchanged, else null. `scheduleReply: false` asks a
   * scheduling server not to mail an answer itself, as Plimail mails it (RFC 6638 8.1).
   */
  async putEvent(
    url: string,
    ical: string,
    creds: CaldavCredentials,
    {
      etag,
      create = false,
      scheduleReply = true,
    }: { etag?: string | null; create?: boolean; scheduleReply?: boolean } = {},
  ): Promise<{ url: string; etag: string | null }> {
    let headers: Record<string, string>;
    if (create) headers = { 'If-None-Match': '*' };
    else {
      requireVersion(etag);
      headers = { 'If-Match': etag };
    }
    if (!scheduleReply) headers['Schedule-Reply'] = 'F';
    const res = await this.#request('PUT', url, creds, {
      body: ical,
      headers,
      contentType: 'text/calendar; charset=utf-8',
    });
    await discard(res);
    if (res.status === 412)
      throw new CaldavError('Event changed on the server', { status: 412, conflict: true });
    if (!res.ok) {
      throw new CaldavError(`The CalDAV server refused the event (${res.status} ${res.statusText})`, {
        status: res.status,
        forbidden: res.status === 403,
      });
    }
    const at = this.#urlOf(res, url);
    const location = res.headers.get('location');
    const sentEtag = res.headers.get('etag');
    if (!location) return { url: at, etag: sentEtag };
    let stored: URL;
    try {
      stored = new URL(location, at);
    } catch {
      return { url: at, etag: sentEtag };
    }
    // Saved, but where these credentials cannot follow: the next sync brings the event in.
    if (!creds.origins.includes(stored.origin)) throw otherOriginError(stored.href, creds);
    return { url: stored.href, etag: stored.href === at ? sentEtag : null };
  }

  /**
   * RFC 4918 MOVE to another calendar on the same server, so the event is never in both or neither.
   * Overwrite: F, so nothing at the destination is replaced. `unsupported` marks a server that will
   * not move between these calendars, which leaves the event where it was.
   */
  async moveEvent(
    url: string,
    destination: string,
    creds: CaldavCredentials,
    { etag }: { etag?: string | null } = {},
  ): Promise<{ url: string }> {
    requireVersion(etag);
    let dest: URL;
    try {
      dest = new URL(destination);
    } catch {
      throw new CaldavError('Invalid destination');
    }
    if (!creds.origins.includes(dest.origin)) throw otherOriginError(dest.href, creds);
    const res = await this.#request('MOVE', url, creds, {
      headers: { Destination: dest.href, Overwrite: 'F', 'If-Match': etag },
    });
    await discard(res);
    if (res.status === 412)
      throw new CaldavError('Event changed on the server', { status: 412, conflict: true });
    if (res.status === 404 || res.status === 410) {
      throw new CaldavError('Event not found on the server', { status: res.status, notFound: true });
    }
    if (MOVE_UNSUPPORTED.has(res.status)) {
      throw new CaldavError(`The CalDAV server did not move the event (${res.status} ${res.statusText})`, {
        status: res.status,
        unsupported: true,
      });
    }
    if (!res.ok) {
      throw new CaldavError(`The CalDAV server refused the move (${res.status} ${res.statusText})`, {
        status: res.status,
      });
    }
    return { url: dest.href };
  }

  /**
   * Creates an event calendar at `url` (RFC 4791 5.3.1 MKCALENDAR) with its display name and, when given,
   * its color (Apple's `calendar-color`, which most servers keep). 201 is the only success.
   */
  async makeCalendar(
    url: string,
    creds: CaldavCredentials,
    { name, color }: { name: string; color?: string | null },
  ): Promise<void> {
    const colorProp = color ? `<A:calendar-color>${escapeXml(color)}</A:calendar-color>` : '';
    const body = `<?xml version="1.0" encoding="utf-8"?>
<C:mkcalendar xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:A="http://apple.com/ns/ical/"><D:set><D:prop>
  <D:displayname>${escapeXml(name)}</D:displayname>${colorProp}
  <C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set>
</D:prop></D:set></C:mkcalendar>`;
    const res = await this.#request('MKCALENDAR', url, creds, { body });
    await discard(res);
    if (res.status === 201) return;
    throw new CaldavError(
      `The CalDAV server refused to create the calendar (${res.status} ${res.statusText})`,
      {
        status: res.status,
        forbidden: res.status === 403,
      },
    );
  }

  /**
   * Deletes a whole calendar collection with its events. No version check: servers give collections no
   * stable etag. Already gone (404/410) counts as deleted.
   */
  async deleteCalendar(url: string, creds: CaldavCredentials): Promise<void> {
    const res = await this.#request('DELETE', url, creds, { body: '' });
    await discard(res);
    if (res.ok || res.status === 404 || res.status === 410) return;
    throw new CaldavError(
      `The CalDAV server refused to delete the calendar (${res.status} ${res.statusText})`,
      {
        status: res.status,
        forbidden: res.status === 403,
      },
    );
  }

  /** Deletes an event at the version it was read at. Already gone (404/410) counts as deleted. */
  async deleteEvent(
    url: string,
    creds: CaldavCredentials,
    { etag }: { etag?: string | null } = {},
  ): Promise<void> {
    requireVersion(etag);
    // The empty body sends Content-Length: 0, which MDaemon answers 411 without.
    const res = await this.#request('DELETE', url, creds, { body: '', headers: { 'If-Match': etag } });
    await discard(res);
    if (res.status === 412)
      throw new CaldavError('Event changed on the server', { status: 412, conflict: true });
    if (res.status === 404 || res.status === 410) return;
    if (!res.ok) {
      throw new CaldavError(`The CalDAV server refused the deletion (${res.status} ${res.statusText})`, {
        status: res.status,
        forbidden: res.status === 403,
      });
    }
  }
}
