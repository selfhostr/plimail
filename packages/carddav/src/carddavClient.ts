// CardDAV client (RFC 6352): discovers address books, syncs their cards incrementally, writes and
// deletes cards under an etag precondition.
//
// Every request goes through the injected transport (pinned-IP safe fetch and host policy), as
// server-provided hrefs are attacker-influenced. Credentials are bound to the origin of the server
// URL: a redirect or href to any other origin is not followed but fails with an error naming it.
//
// Sync prefers sync-collection (RFC 6578), which names only what changed since a token. A server
// that does not support it, or forgot the token, is read through its ctag and the etag listing.
// Whatever the path, a card is reported removed only when the server said so (404 in a sync
// report or multiget) or a complete listing no longer has it. A truncated listing is an error.

import { randomUUID } from 'node:crypto';
import { CarddavConflictError, CarddavError, ResponseTooLargeError } from './errors.ts';
import {
  type AddressBook,
  type CardRef,
  escapeXml,
  type FetchedCard,
  hrefKey,
  parseAddressBooks,
  parseBookState,
  parseHref,
  parseListing,
  parseMultiget,
  parseSyncCollection,
} from './xml.ts';

export type SrvRecord = { name: string; port: number };

/**
 * What the client needs from the outside world: the pinned-IP safe fetch (with
 * `plaintextPrivateOnly` it refuses plaintext http to a public address) and the admin host policy.
 */
export type CarddavTransport = {
  fetch(
    url: string,
    init: RequestInit,
    policy: { allowPrivate: boolean; plaintextPrivateOnly: boolean; maxBytes?: number },
  ): Promise<Response>;
  /** An error message when the host may not be contacted, else null. */
  validateHost(hostname: string, opts: { allowPrivate: boolean }): Promise<string | null>;
};

/** The credentials for one CardDAV server: its password goes to that server's origin only. */
export type CarddavCredentials = {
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
): CarddavCredentials {
  const origin = originOf(serverUrl);
  if (!origin || origin === 'null') throw new CarddavError('Invalid server URL');
  return { username, password, allowPrivate, origins: [origin] };
}

function otherOriginError(url: string, creds: CarddavCredentials): CarddavError {
  return new CarddavError(
    `The CardDAV server points to ${url}, which is not on ${creds.origins[0] || "the account's server"}. ` +
      'Plimail only sends the password to the server it was given; if that address is right, enter it as the server URL.',
    { otherOrigin: url },
  );
}

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 5;
// Discovery answers are small. An etag listing runs to a few hundred bytes per card. A multiget
// batch carries whole cards, photos included.
export const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
export const MAX_LISTING_BYTES = 50 * 1024 * 1024;
export const MAX_MULTIGET_BYTES = 50 * 1024 * 1024;
export const MULTIGET_BATCH = 50;
// A server that keeps answering "truncated" with a new token is not making progress past this.
const MAX_SYNC_PAGES = 1000;
const WELL_KNOWN_PATHS = ['/.well-known/carddav', '/remote.php/dav/', '/dav.php/', '/dav/'];
// Statuses meaning "this server does not do that report".
const REPORT_UNSUPPORTED = new Set([400, 403, 405, 409, 415, 422, 501]);

function tooLargeError(url: string, limit: number): CarddavError {
  return new CarddavError(`The CardDAV server sent more than ${Math.round(limit / 1048576)} MB for ${url}`, {
    tooLarge: true,
  });
}

/** Where `createCard` writes the card of `uid`. */
const cardUrl = (bookUrl: string, uid: string): string =>
  new URL(
    `${encodeURIComponent(uid.replace(/[^A-Za-z0-9._-]/g, '_'))}.vcf`,
    bookUrl.endsWith('/') ? bookUrl : `${bookUrl}/`,
  ).href;

const discard = (res: Response): Promise<void> => res.body?.cancel().catch(() => {}) ?? Promise.resolve();

// The body as text, refused past `limit` bytes as they arrive rather than once they are all held.
async function readBody(res: Response, url: string, limit: number): Promise<string> {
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
    if (err instanceof CarddavError) throw err;
    throw new CarddavError(
      `Could not read the CardDAV server's answer: ${(err as Error).message}`,
      {},
      { cause: err },
    );
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

const statusOf = (err: unknown): number | undefined => (err instanceof CarddavError ? err.status : undefined);

/** If-Match compares strong etags in quotes; some servers hand them out bare. */
function quoteEtag(etag: string): string {
  return /^(W\/)?".*"$/.test(etag) ? etag : `"${etag}"`;
}

type RequestOptions = {
  depth?: number;
  body?: string;
  headers?: Record<string, string>;
  contentType?: string;
  maxBytes?: number;
};

const propfind = (props: string): string =>
  `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav" xmlns:cs="http://calendarserver.org/ns/"><d:prop>${props}</d:prop></d:propfind>`;

const BOOKS_PROPFIND = propfind(
  '<d:resourcetype/><d:displayname/><card:addressbook-description/><cs:getctag/><d:sync-token/><d:supported-report-set/><d:current-user-privilege-set/>',
);

export type Discovery = { principal: string | null; home: string };

/** What a sync remembers between runs. Plain JSON, to store as is. */
export type SyncState = {
  syncToken: string | null;
  ctag: string | null;
  /** Every card known in the book: its URL and the etag it was last fetched at. */
  cards: Record<string, string | null>;
};

export type SyncResult = {
  /** Cards new or changed since the previous state, with their vCard text. */
  changed: FetchedCard[];
  /** URLs of the cards removed since the previous state. */
  removed: string[];
  state: SyncState;
  method: 'sync-collection' | 'etag' | 'unchanged';
};

export type SyncOptions = {
  /** `etag` skips sync-collection, for a server known to answer it wrongly. */
  method?: 'auto' | 'etag';
};

type SyncPages = { changed: CardRef[]; removed: string[]; token: string };
// The cards held, by hrefKey.
type Known = Map<string, { url: string; etag: string | null }>;
const knownFrom = (cards: Record<string, string | null> | undefined): Known =>
  new Map(Object.entries(cards ?? {}).map(([url, etag]) => [hrefKey(url), { url, etag }]));
const cardsOf = (known: Known): Record<string, string | null> =>
  Object.fromEntries([...known.values()].map(({ url, etag }) => [url, etag]));

export type WriteResult = { url: string; etag: string | null };

/** Origins remembered as Basic at most; past it the oldest is asked for its challenge again. */
export const BASIC_ORIGINS_MAX = 1000;

export class CarddavClient {
  readonly #transport: CarddavTransport;
  // Origins that asked for Basic: they get it up front from then on. An unknown origin is first
  // asked without credentials, so nothing is sent before it has answered with a challenge.
  readonly #basicOrigins = new Set<string>();
  readonly #landed = new WeakMap<Response, string>();

  constructor(transport: CarddavTransport) {
    this.#transport = transport;
  }

  /** Origins known to take Basic up front (tests). */
  get basicOriginsHeld(): number {
    return this.#basicOrigins.size;
  }

  async #request(
    method: string,
    url: string,
    creds: CarddavCredentials,
    opts: RequestOptions = {},
    hops = 0,
  ): Promise<Response> {
    const { depth, body, headers = {}, contentType = 'application/xml; charset=utf-8' } = opts;
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      throw new CarddavError('Invalid server URL');
    }
    if (!creds.origins.includes(target.origin)) throw otherOriginError(url, creds);
    const hostErr = await this.#transport.validateHost(target.hostname, { allowPrivate: creds.allowPrivate });
    if (hostErr) throw new CarddavError(hostErr);
    const basic = `Basic ${Buffer.from(`${creds.username}:${creds.password}`).toString('base64')}`;
    const all: Record<string, string> = { ...headers };
    if (body != null) all['Content-Type'] = contentType;
    if (depth != null) all.Depth = String(depth);
    if (this.#basicOrigins.has(target.origin)) all.Authorization = basic;
    const send = async (): Promise<Response> => {
      try {
        return await this.#transport.fetch(
          url,
          { method, headers: all, body, redirect: 'manual', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
          {
            allowPrivate: creds.allowPrivate,
            plaintextPrivateOnly: true,
            maxBytes: opts.maxBytes ?? MAX_RESPONSE_BYTES,
          },
        );
      } catch (err) {
        if (err instanceof ResponseTooLargeError) throw tooLargeError(url, err.limit);
        if (err instanceof Error && err.name === 'TimeoutError') {
          throw new CarddavError('CardDAV server did not respond (timed out)', {}, { cause: err });
        }
        const reason =
          (err as { cause?: { message?: string }; message?: string; code?: unknown; status?: unknown }) ?? {};
        const code = typeof reason.code === 'string' ? reason.code : undefined;
        // A refusal of the transport itself (CARDDAV_READ_ONLY answers 503 with a code) keeps its code and
        // its own words: nothing was sent, the server was not unreachable.
        if (code && typeof reason.status === 'number') {
          throw new CarddavError(String(reason.message), { code }, { cause: err });
        }
        throw new CarddavError(
          `Could not reach the CardDAV server: ${reason.cause?.message || reason.message}`,
          { code },
          { cause: err },
        );
      }
    };
    let res = await send();
    if (res.status === 401 && all.Authorization !== basic) {
      const challenge = res.headers.get('www-authenticate') || '';
      await discard(res);
      if (challenge && !/(^|[\s,])basic(\s|,|$)/i.test(challenge)) {
        throw new CarddavError('The CardDAV server asks for a sign-in method Plimail does not support', {
          status: 401,
        });
      }
      all.Authorization = basic;
      res = await send();
      if (res.status !== 401) {
        this.#basicOrigins.add(target.origin);
        if (this.#basicOrigins.size > BASIC_ORIGINS_MAX)
          this.#basicOrigins.delete(this.#basicOrigins.values().next().value as string);
      }
    }
    if (res.status === 401) {
      await discard(res);
      throw new CarddavError('Authentication failed, check the username and app password', { status: 401 });
    }
    const location = res.headers.get('location');
    if ([301, 302, 303, 307, 308].includes(res.status) && location) {
      await discard(res);
      if (hops >= MAX_REDIRECTS) throw new CarddavError('The CardDAV server redirected too many times');
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        throw new CarddavError('The CardDAV server redirected to an invalid address');
      }
      if (!creds.origins.includes(next.origin)) throw otherOriginError(next.href, creds);
      return this.#request(method, next.href, creds, opts, hops + 1);
    }
    this.#landed.set(res, url);
    return res;
  }

  // The body of a successful answer, and the URL it came from after redirects.
  async #dav(
    method: string,
    url: string,
    creds: CarddavCredentials,
    opts: RequestOptions = {},
  ): Promise<{ text: string; url: string }> {
    const limit = opts.maxBytes ?? MAX_RESPONSE_BYTES;
    const res = await this.#request(method, url, creds, { ...opts, maxBytes: limit });
    const at = this.#landed.get(res) ?? url;
    if (!res.ok) {
      await discard(res);
      throw new CarddavError(`CardDAV request failed (${res.status} ${res.statusText})`, {
        status: res.status,
        notFound: res.status === 404 || res.status === 410,
      });
    }
    return { text: await readBody(res, at, limit), url: at };
  }

  async #propfindHref(
    url: string,
    prop: string,
    key: string,
    creds: CarddavCredentials,
  ): Promise<string | null> {
    const answer = await this.#dav('PROPFIND', url, creds, { depth: 0, body: propfind(prop) });
    return parseHref(answer.text, key, answer.url);
  }

  /**
   * RFC 6764 and RFC 6352 discovery: the principal (current-user-principal) from the URL the user
   * gave or the well-known locations, then its addressbook-home-set. A server that names no
   * principal may hold the address books at the URL itself.
   */
  async discover(serverUrl: string, creds: CarddavCredentials): Promise<Discovery> {
    const { origin } = new URL(serverUrl);
    const candidates = [serverUrl, ...WELL_KNOWN_PATHS.map((path) => `${origin}${path}`)];
    let principal: string | null = null;
    let answered = false;
    let lastErr: unknown = null;
    let hint: CarddavError | null = null;
    for (const base of candidates) {
      try {
        principal = await this.#propfindHref(
          base,
          '<d:current-user-principal/>',
          'current-user-principal',
          creds,
        );
        if (principal) break;
        if (base === serverUrl) answered = true;
      } catch (err) {
        if (statusOf(err) === 401 || (err instanceof CarddavError && err.tooLarge)) throw err;
        if (err instanceof CarddavError && err.otherOrigin) hint ||= err;
        else lastErr = err;
      }
    }
    if (!principal) {
      if (answered || (!lastErr && !hint)) return { principal: null, home: serverUrl };
      throw hint || lastErr;
    }
    let home: string | null = null;
    try {
      home = await this.#propfindHref(
        principal,
        '<card:addressbook-home-set/>',
        'addressbook-home-set',
        creds,
      );
    } catch (err) {
      if (statusOf(err) === 401 || (err instanceof CarddavError && (err.otherOrigin || err.tooLarge)))
        throw err;
    }
    return { principal, home: home || principal };
  }

  /**
   * The address books a home lists. One on another origin cannot be read with these credentials,
   * so it is left out of `books` and returned under `elsewhere`.
   */
  async listAddressBooks(
    home: string,
    creds: CarddavCredentials,
  ): Promise<{ books: AddressBook[]; elsewhere: AddressBook[] }> {
    const answer = await this.#dav('PROPFIND', home, creds, { depth: 1, body: BOOKS_PROPFIND });
    const all = parseAddressBooks(answer.text, answer.url);
    const books = all.filter((b) => creds.origins.includes(originOf(b.url) ?? ''));
    return { books, elsewhere: all.filter((b) => !books.includes(b)) };
  }

  /**
   * Brings `previous` (null on the first run) up to date with the address book at `bookUrl`.
   * Store the returned state only once `changed` and `removed` have been applied.
   */
  async syncAddressBook(
    bookUrl: string,
    previous: SyncState | null,
    creds: CarddavCredentials,
    opts: SyncOptions = {},
  ): Promise<SyncResult> {
    if (opts.method !== 'etag') {
      const viaToken = await this.#syncByToken(bookUrl, previous, creds);
      if (viaToken) return viaToken;
    }
    return this.#syncByEtag(bookUrl, previous, creds);
  }

  // Null when the server does not do sync-collection.
  async #syncByToken(
    bookUrl: string,
    previous: SyncState | null,
    creds: CarddavCredentials,
  ): Promise<SyncResult | null> {
    let token = previous?.syncToken ?? '';
    let pages: SyncPages;
    try {
      pages = await this.#syncPages(bookUrl, token, creds);
    } catch (err) {
      const status = statusOf(err);
      if (status === undefined || !REPORT_UNSUPPORTED.has(status)) throw err;
      // With a token, the refusal may be about the token (forgotten or expired, RFC 6578 3.2):
      // start over with a full sync-collection before concluding the report is unsupported.
      if (!token) return null;
      token = '';
      try {
        pages = await this.#syncPages(bookUrl, token, creds);
      } catch (again) {
        const s = statusOf(again);
        if (s !== undefined && REPORT_UNSUPPORTED.has(s)) return null;
        throw again;
      }
    }
    const before = knownFrom(previous?.cards);
    const after: Known = token ? new Map(before) : new Map();
    const removed = new Map<string, string>();
    for (const url of pages.removed) {
      const key = hrefKey(url);
      after.delete(key);
      const held = before.get(key);
      if (held) removed.set(key, held.url);
    }
    for (const c of pages.changed) after.set(hrefKey(c.url), { url: c.url, etag: c.etag });
    // A full run lists every card: one held before and not listed now is gone.
    if (!token) for (const [key, held] of before) if (!after.has(key)) removed.set(key, held.url);
    const applied = await this.#fetchChanged(bookUrl, pages.changed, before, after, removed, creds);
    return {
      ...applied,
      state: { syncToken: pages.token, ctag: null, cards: cardsOf(after) },
      method: 'sync-collection',
    };
  }

  async #syncPages(bookUrl: string, startToken: string, creds: CarddavCredentials): Promise<SyncPages> {
    const changed = new Map<string, CardRef>();
    const removed = new Map<string, string>();
    let token = startToken;
    for (let page = 0; page < MAX_SYNC_PAGES; page++) {
      const body = `<?xml version="1.0" encoding="utf-8"?>
<d:sync-collection xmlns:d="DAV:"><d:sync-token>${escapeXml(token)}</d:sync-token><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>`;
      const answer = await this.#dav('REPORT', bookUrl, creds, {
        depth: 0,
        body,
        maxBytes: MAX_LISTING_BYTES,
      });
      const result = parseSyncCollection(answer.text, answer.url);
      for (const c of result.changed) {
        removed.delete(hrefKey(c.url));
        changed.set(hrefKey(c.url), c);
      }
      for (const url of result.removed) {
        changed.delete(hrefKey(url));
        removed.set(hrefKey(url), url);
      }
      if (!result.token) throw new CarddavError('The CardDAV server sent no sync-token');
      const progressed = result.token !== token;
      token = result.token;
      if (!result.truncated) return { changed: [...changed.values()], removed: [...removed.values()], token };
      if (!progressed)
        throw new CarddavError('The CardDAV server keeps truncating the sync without progress');
    }
    throw new CarddavError('The CardDAV server sent too many sync pages');
  }

  async #syncByEtag(
    bookUrl: string,
    previous: SyncState | null,
    creds: CarddavCredentials,
  ): Promise<SyncResult> {
    const stateAnswer = await this.#dav('PROPFIND', bookUrl, creds, {
      depth: 0,
      body: propfind('<cs:getctag/><d:sync-token/>'),
    });
    const { ctag, syncToken } = parseBookState(stateAnswer.text);
    if (previous && ctag && previous.ctag === ctag) {
      return { changed: [], removed: [], state: { ...previous, syncToken }, method: 'unchanged' };
    }
    const listing = await this.#dav('PROPFIND', bookUrl, creds, {
      depth: 1,
      body: propfind('<d:getetag/><d:resourcetype/>'),
      maxBytes: MAX_LISTING_BYTES,
    });
    const refs = parseListing(listing.text, listing.url);
    const before = knownFrom(previous?.cards);
    const after: Known = new Map(refs.map((r) => [hrefKey(r.url), { url: r.url, etag: r.etag }]));
    const removed = new Map<string, string>();
    for (const [key, held] of before) if (!after.has(key)) removed.set(key, held.url);
    const applied = await this.#fetchChanged(bookUrl, refs, before, after, removed, creds);
    return {
      ...applied,
      state: { syncToken, ctag, cards: cardsOf(after) },
      method: 'etag',
    };
  }

  // Downloads the cards whose etag differs from the one held, and applies what the download finds
  // gone to `after` and `removed`.
  async #fetchChanged(
    bookUrl: string,
    refs: CardRef[],
    before: Known,
    after: Known,
    removed: Map<string, string>,
    creds: CarddavCredentials,
  ): Promise<{ changed: FetchedCard[]; removed: string[] }> {
    const toFetch = refs.filter((r) => !r.etag || before.get(hrefKey(r.url))?.etag !== r.etag);
    const fetched = await this.#multiget(bookUrl, toFetch, creds);
    for (const url of fetched.gone) {
      const key = hrefKey(url);
      after.delete(key);
      const held = before.get(key);
      if (held) removed.set(key, held.url);
    }
    for (const card of fetched.cards) after.set(hrefKey(card.url), { url: card.url, etag: card.etag });
    return { changed: fetched.cards, removed: [...removed.values()] };
  }

  // Every requested card comes back, or is answered 404. A card the server leaves out is an error,
  // not a silent gap the stored state would then claim is up to date.
  async #multiget(
    bookUrl: string,
    refs: CardRef[],
    creds: CarddavCredentials,
  ): Promise<{ cards: FetchedCard[]; gone: string[] }> {
    const cards: FetchedCard[] = [];
    const gone: string[] = [];
    for (let i = 0; i < refs.length; i += MULTIGET_BATCH) {
      const batch = refs.slice(i, i + MULTIGET_BATCH);
      // No Depth header: RFC 6352 has servers ignore it on addressbook-multiget.
      const body = `<?xml version="1.0" encoding="utf-8"?>
<card:addressbook-multiget xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav"><d:prop><d:getetag/><card:address-data/></d:prop>${batch
        .map((r) => `<d:href>${escapeXml(r.rawHref)}</d:href>`)
        .join('')}</card:addressbook-multiget>`;
      const answer = await this.#dav('REPORT', bookUrl, creds, { body, maxBytes: MAX_MULTIGET_BYTES });
      const result = parseMultiget(answer.text, answer.url);
      const answeredFor = new Set([...result.cards.map((c) => c.url), ...result.gone].map(hrefKey));
      const missing = batch.filter((r) => !answeredFor.has(hrefKey(r.url)));
      if (missing.length) {
        throw new CarddavError(
          `The CardDAV server did not return ${missing.length} card(s), first ${missing[0]?.url}`,
        );
      }
      const listed = new Map(batch.map((r) => [hrefKey(r.url), r.etag]));
      for (const card of result.cards) {
        cards.push({ ...card, etag: card.etag ?? listed.get(hrefKey(card.url)) ?? null });
      }
      gone.push(...result.gone);
    }
    return { cards, gone };
  }

  /**
   * Creates a card in `bookUrl` under a new name (`<uid>.vcf`). If-None-Match: * makes the server
   * refuse rather than replace a card already there.
   */
  async createCard(
    bookUrl: string,
    vcard: string,
    creds: CarddavCredentials,
    opts: { uid?: string } = {},
  ): Promise<WriteResult> {
    return this.#put(
      cardUrl(bookUrl, opts.uid ?? randomUUID()),
      vcard,
      { 'If-None-Match': '*' },
      null,
      creds,
    );
  }

  /** The card at the address `createCard` gives `uid`, or null. */
  async getCreated(bookUrl: string, uid: string, creds: CarddavCredentials): Promise<FetchedCard | null> {
    const url = cardUrl(bookUrl, uid);
    const res = await this.#request('GET', url, creds);
    if (res.status === 404 || res.status === 410) {
      await discard(res);
      return null;
    }
    if (!res.ok) {
      await discard(res);
      throw new CarddavError(`CardDAV request failed (${res.status} ${res.statusText})`, {
        status: res.status,
      });
    }
    const at = this.#landed.get(res) ?? url;
    return { url: at, etag: res.headers.get('etag'), vcard: await readBody(res, at, MAX_RESPONSE_BYTES) };
  }

  /** Replaces the card at `url`, only if it is still at `etag`; otherwise CarddavConflictError. */
  async updateCard(
    url: string,
    vcard: string,
    etag: string,
    creds: CarddavCredentials,
  ): Promise<WriteResult> {
    if (!etag)
      throw new CarddavError('The version of this card on the server is not known, so it was not changed');
    return this.#put(url, vcard, { 'If-Match': quoteEtag(etag) }, etag, creds);
  }

  /** Deletes the card at `url`, only if it is still at `etag`; otherwise CarddavConflictError. */
  async deleteCard(url: string, etag: string, creds: CarddavCredentials): Promise<void> {
    if (!etag)
      throw new CarddavError('The version of this card on the server is not known, so it was not deleted');
    // The empty body sends Content-Length: 0, which MDaemon answers 411 without.
    const res = await this.#request('DELETE', url, creds, {
      body: '',
      headers: { 'If-Match': quoteEtag(etag) },
    });
    await discard(res);
    if (res.status === 412) throw new CarddavConflictError(url, etag);
    if (!res.ok) {
      throw new CarddavError(`CardDAV delete failed (${res.status} ${res.statusText})`, {
        status: res.status,
        notFound: res.status === 404 || res.status === 410,
      });
    }
  }

  async #put(
    url: string,
    vcard: string,
    condition: Record<string, string>,
    expected: string | null,
    creds: CarddavCredentials,
  ): Promise<WriteResult> {
    const res = await this.#request('PUT', url, creds, {
      body: vcard,
      contentType: 'text/vcard; charset=utf-8',
      headers: condition,
    });
    await discard(res);
    if (res.status === 412) throw new CarddavConflictError(url, expected);
    if (!res.ok) {
      throw new CarddavError(`CardDAV write failed (${res.status} ${res.statusText})`, {
        status: res.status,
        notFound: res.status === 404 || res.status === 410,
      });
    }
    // A server that rewrote the card sends no ETag (RFC 6352 5.3.4): the next sync fetches it.
    return { url: this.#landed.get(res) ?? url, etag: res.headers.get('etag') };
  }
}
