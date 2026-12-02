// Pure readers of the WebDAV multistatus answers a CardDAV server sends. Namespace prefixes are
// stripped, so `d:response` and `D:response` read the same.

import { XMLParser } from 'fast-xml-parser';
import { CarddavError } from './errors.ts';

const parser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  // Keeps the line structure of the vCards inside address-data.
  trimValues: false,
  processEntities: { maxTotalExpansions: 10_000_000, maxExpansionDepth: 10 },
});

// The parsed XML is untyped by nature.
type Node = Record<string, unknown>;

const toArray = <T = unknown>(x: unknown): T[] => (Array.isArray(x) ? (x as T[]) : x == null ? [] : [x as T]);
const isNode = (x: unknown): x is Node => typeof x === 'object' && x !== null && !Array.isArray(x);

function textOf(node: unknown): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (isNode(node) && '#text' in node) return String(node['#text']);
  return '';
}

export function absolute(href: string, base: string): string {
  try {
    return new URL(href, base).href;
  } catch {
    return href;
  }
}

export const escapeXml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Servers spell one href several ways (%40 or @), so hrefs compare through this. */
export function hrefKey(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname
      .split('/')
      .map((seg) => {
        try {
          return decodeURIComponent(seg);
        } catch {
          return seg;
        }
      })
      .join('/');
    return `${u.origin}${path}`;
  } catch {
    return url;
  }
}

// SabreDAV writes each CR of a vCard as &#13;, and the parser leaves numeric references alone.
function decodeCharRefs(str: string): string {
  return str.replace(/&#([xX][0-9a-fA-F]+|\d+);/g, (match, code: string) => {
    const cp = /^[xX]/.test(code) ? Number.parseInt(code.slice(1), 16) : Number.parseInt(code, 10);
    if (!Number.isFinite(cp) || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return match;
    return String.fromCodePoint(cp);
  });
}

function parse(xmlText: string): Node | null {
  try {
    const doc = parser.parse(xmlText) as Node;
    return isNode(doc?.multistatus) ? doc.multistatus : null;
  } catch (err) {
    throw new CarddavError('The CardDAV server sent malformed XML', {}, { cause: err });
  }
}

const responsesOf = (ms: Node | null): Node[] => toArray<unknown>(ms?.response).filter(isNode);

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

const statusIs = (response: Node, code: number): boolean =>
  new RegExp(`\\b${code}\\b`).test(textOf(response.status));
const isCollection = (props: Node): boolean =>
  isNode(props.resourcetype) && 'collection' in props.resourcetype;
const sameUrl = (a: string, b: string): boolean =>
  hrefKey(a).replace(/\/$/, '') === hrefKey(b).replace(/\/$/, '');

/** The href of a property in the first response of a multistatus, made absolute. */
export function parseHref(xmlText: string, key: string, baseUrl: string): string | null {
  const response = responsesOf(parse(xmlText))[0];
  if (!response) return null;
  const val = propsOf(response)[key];
  const href = toArray(isNode(val) ? (val.href ?? val) : val)[0];
  const text = textOf(href).trim();
  return text ? absolute(text, baseUrl) : null;
}

export type AddressBook = {
  url: string;
  name: string;
  description: string | null;
  ctag: string | null;
  syncToken: string | null;
  /** The server announces the sync-collection report (RFC 6578). */
  supportsSync: boolean;
  readOnly: boolean;
};

function lastSegment(url: string): string {
  const seg = url.replace(/\/$/, '').split('/').pop() ?? '';
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

// Writable unless the server lists privileges and none of them allows writing. No list says nothing.
function readOnlyFrom(privilegeSet: unknown): boolean {
  if (!isNode(privilegeSet)) return false;
  const privileges = toArray(privilegeSet.privilege);
  if (!privileges.length) return false;
  return !privileges.some(
    (p) => isNode(p) && ('write' in p || 'write-content' in p || 'bind' in p || 'all' in p),
  );
}

function reportsOf(set: unknown): string[] {
  if (!isNode(set)) return [];
  return toArray(set['supported-report'])
    .flatMap((r) => (isNode(r) && isNode(r.report) ? Object.keys(r.report) : []))
    .filter((k) => !k.startsWith('@_') && k !== '#text');
}

/** The address books out of a Depth 1 PROPFIND of the address book home. */
export function parseAddressBooks(xmlText: string, baseUrl: string): AddressBook[] {
  const books: AddressBook[] = [];
  for (const response of responsesOf(parse(xmlText))) {
    const props = propsOf(response);
    if (!isNode(props.resourcetype) || !('addressbook' in props.resourcetype)) continue;
    const href = textOf(response.href).trim();
    if (!href) continue;
    const url = absolute(href, baseUrl);
    const syncToken = textOf(props['sync-token']).trim() || null;
    books.push({
      url,
      name: textOf(props.displayname).trim() || lastSegment(url) || 'Contacts',
      description: textOf(props['addressbook-description']).trim() || null,
      ctag: textOf(props.getctag).trim() || null,
      syncToken,
      supportsSync:
        syncToken !== null || reportsOf(props['supported-report-set']).includes('sync-collection'),
      readOnly: readOnlyFrom(props['current-user-privilege-set']),
    });
  }
  return books;
}

/** The ctag and sync-token of one address book, from a Depth 0 PROPFIND. */
export function parseBookState(xmlText: string): { ctag: string | null; syncToken: string | null } {
  const response = responsesOf(parse(xmlText))[0];
  const props = response ? propsOf(response) : {};
  return {
    ctag: textOf(props.getctag).trim() || null,
    syncToken: textOf(props['sync-token']).trim() || null,
  };
}

export type CardRef = {
  /** The href as the server wrote it, which goes back in a multiget. */
  rawHref: string;
  url: string;
  etag: string | null;
};

/**
 * The cards of a Depth 1 PROPFIND listing. A 507 means the server cut the answer short, which must
 * not read as "the other cards are gone".
 */
export function parseListing(xmlText: string, bookUrl: string): CardRef[] {
  const responses = responsesOf(parse(xmlText));
  if (responses.some((r) => statusIs(r, 507))) {
    throw new CarddavError('The CardDAV server returned a truncated listing');
  }
  const out: CardRef[] = [];
  for (const response of responses) {
    const rawHref = textOf(response.href).trim();
    if (!rawHref) continue;
    const url = absolute(rawHref, bookUrl);
    if (sameUrl(url, bookUrl)) continue;
    const props = propsOf(response);
    if (isCollection(props)) continue;
    out.push({ rawHref, url, etag: textOf(props.getetag).trim() || null });
  }
  return out;
}

export type SyncPage = {
  changed: CardRef[];
  /** URLs of the cards removed since the token. */
  removed: string[];
  token: string | null;
  /** The server sent part of the changes (507 on the collection): ask again with the new token. */
  truncated: boolean;
};

/** One answer to a sync-collection REPORT (RFC 6578). */
export function parseSyncCollection(xmlText: string, bookUrl: string): SyncPage {
  const ms = parse(xmlText);
  if (!ms) throw new CarddavError('The CardDAV server sent no multistatus to a sync-collection report');
  const page: SyncPage = {
    changed: [],
    removed: [],
    token: textOf(ms['sync-token']).trim() || null,
    truncated: false,
  };
  for (const response of responsesOf(ms)) {
    const rawHref = textOf(response.href).trim();
    if (!rawHref) continue;
    const url = absolute(rawHref, bookUrl);
    if (sameUrl(url, bookUrl)) {
      if (statusIs(response, 507)) page.truncated = true;
      continue;
    }
    if (statusIs(response, 404)) {
      page.removed.push(url);
      continue;
    }
    const props = propsOf(response);
    if (isCollection(props)) continue;
    page.changed.push({ rawHref, url, etag: textOf(props.getetag).trim() || null });
  }
  return page;
}

export type FetchedCard = { url: string; etag: string | null; vcard: string };

/** An addressbook-multiget answer: the cards, and the URLs the server answered 404 for. */
export function parseMultiget(xmlText: string, bookUrl: string): { cards: FetchedCard[]; gone: string[] } {
  const responses = responsesOf(parse(xmlText));
  if (responses.some((r) => statusIs(r, 507))) {
    throw new CarddavError('The CardDAV server returned a truncated multiget');
  }
  const cards: FetchedCard[] = [];
  const gone: string[] = [];
  for (const response of responses) {
    const rawHref = textOf(response.href).trim();
    if (!rawHref) continue;
    const url = absolute(rawHref, bookUrl);
    if (statusIs(response, 404)) {
      gone.push(url);
      continue;
    }
    const props = propsOf(response);
    const vcard = decodeCharRefs(textOf(props['address-data'])).trim();
    if (!vcard) continue;
    cards.push({ url, etag: textOf(props.getetag).trim() || null, vcard });
  }
  return { cards, gone };
}
