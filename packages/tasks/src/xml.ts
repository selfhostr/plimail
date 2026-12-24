// Pure readers of the WebDAV multistatus answers a CalDAV server sends about task lists. Namespace
// prefixes are stripped, so `d:response` and `D:response` read the same.

import { CaldavError, hrefKey } from '@plimail/calendar';
import { XMLParser } from 'fast-xml-parser';

const parser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  // Keeps the line structure of the iCalendar text inside calendar-data.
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

// SabreDAV writes each CR of the iCalendar text as &#13;, and the parser leaves numeric references alone.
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
    throw new CaldavError('The CalDAV server sent malformed XML', {}, { cause: err });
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

export type TaskList = {
  url: string;
  name: string;
  color: string | null;
  ctag: string | null;
  syncToken: string | null;
  /** The server announces the sync-collection report (RFC 6578). */
  supportsSync: boolean;
  readOnly: boolean;
  /** The components the collection accepts; empty when the server does not say, which means all. */
  components: string[];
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

function colorFrom(raw: unknown): string | null {
  const m = /^#?([0-9a-fA-F]{6})/.exec(textOf(raw).trim());
  return m?.[1] ? `#${m[1].toLowerCase()}` : null;
}

/**
 * The calendars of a Depth 1 PROPFIND of the calendar home that accept VTODO. A calendar without
 * supported-calendar-component-set accepts every component (RFC 4791 5.2.3), so it is kept.
 */
export function parseTaskLists(xmlText: string, baseUrl: string): TaskList[] {
  const lists: TaskList[] = [];
  for (const response of responsesOf(parse(xmlText))) {
    const props = propsOf(response);
    if (!isNode(props.resourcetype) || !('calendar' in props.resourcetype)) continue;
    const compSet = props['supported-calendar-component-set'];
    const components = toArray(isNode(compSet) ? compSet.comp : undefined)
      .map((c) => (isNode(c) ? String(c['@_name'] ?? '').toUpperCase() : ''))
      .filter(Boolean);
    if (components.length && !components.includes('VTODO')) continue;
    const href = textOf(response.href).trim();
    if (!href) continue;
    const url = absolute(href, baseUrl);
    const syncToken = textOf(props['sync-token']).trim() || null;
    lists.push({
      url,
      name: textOf(props.displayname).trim() || lastSegment(url) || 'Tasks',
      color: colorFrom(props['calendar-color']),
      ctag: textOf(props.getctag).trim() || null,
      syncToken,
      supportsSync:
        syncToken !== null || reportsOf(props['supported-report-set']).includes('sync-collection'),
      readOnly: readOnlyFrom(props['current-user-privilege-set']),
      components,
    });
  }
  return lists;
}

/**
 * The properties a PROPPATCH multistatus (RFC 4918 9.2.1) reports as not set, with their status, e.g.
 * `displayname (403 Forbidden)`. Empty when every one was set (or the server answered without a body).
 */
export function propPatchFailures(xmlText: string): string[] {
  if (!xmlText.trim()) return [];
  const failed: string[] = [];
  for (const response of responsesOf(parse(xmlText))) {
    for (const ps of toArray<unknown>(response.propstat)) {
      if (!isNode(ps)) continue;
      const status = textOf(ps.status).trim();
      if (!status || /\b2\d\d\b/.test(status)) continue;
      const names = isNode(ps.prop)
        ? Object.keys(ps.prop).filter((k) => !k.startsWith('@_') && k !== '#text')
        : [];
      const code = /\b\d{3}\b.*$/.exec(status.slice(0, 200))?.[0] ?? status.slice(0, 200);
      for (const name of names.length ? names : ['property']) failed.push(`${name} (${code})`);
    }
  }
  return failed;
}

/** The ctag and sync-token of one collection, from a Depth 0 PROPFIND. */
export function parseListState(xmlText: string): { ctag: string | null; syncToken: string | null } {
  const response = responsesOf(parse(xmlText))[0];
  const props = response ? propsOf(response) : {};
  return {
    ctag: textOf(props.getctag).trim() || null,
    syncToken: textOf(props['sync-token']).trim() || null,
  };
}

export type ObjectRef = {
  /** The href as the server wrote it, which goes back in a multiget. */
  rawHref: string;
  url: string;
  etag: string | null;
};

/**
 * The objects of a calendar-query or Depth 1 PROPFIND listing. A 507 means the server cut the
 * answer short, which must not read as "the other objects are gone".
 */
export function parseListing(xmlText: string, listUrl: string): ObjectRef[] {
  const responses = responsesOf(parse(xmlText));
  if (responses.some((r) => statusIs(r, 507))) {
    throw new CaldavError('The CalDAV server returned a truncated listing');
  }
  const out: ObjectRef[] = [];
  for (const response of responses) {
    const rawHref = textOf(response.href).trim();
    if (!rawHref) continue;
    const url = absolute(rawHref, listUrl);
    if (sameUrl(url, listUrl)) continue;
    const props = propsOf(response);
    if (isCollection(props)) continue;
    const contentType = textOf(props.getcontenttype);
    if (contentType && !/calendar/i.test(contentType)) continue;
    out.push({ rawHref, url, etag: textOf(props.getetag).trim() || null });
  }
  return out;
}

export type SyncPage = {
  changed: ObjectRef[];
  /** URLs of the objects the server reports removed since the token (404). */
  removed: string[];
  token: string | null;
  /** The server sent part of the changes (507 on the collection): ask again with the new token. */
  truncated: boolean;
};

/** One answer to a sync-collection REPORT (RFC 6578). */
export function parseSyncCollection(xmlText: string, listUrl: string): SyncPage {
  const ms = parse(xmlText);
  if (!ms) throw new CaldavError('The CalDAV server sent no multistatus to a sync-collection report');
  const page: SyncPage = {
    changed: [],
    removed: [],
    token: textOf(ms['sync-token']).trim() || null,
    truncated: false,
  };
  for (const response of responsesOf(ms)) {
    const rawHref = textOf(response.href).trim();
    if (!rawHref) continue;
    const url = absolute(rawHref, listUrl);
    if (sameUrl(url, listUrl)) {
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

export type FetchedObject = { url: string; etag: string | null; ical: string };

/** A calendar-multiget answer: the objects, and the URLs the server answered 404 for. */
export function parseMultiget(
  xmlText: string,
  listUrl: string,
): { objects: FetchedObject[]; gone: string[] } {
  const responses = responsesOf(parse(xmlText));
  if (responses.some((r) => statusIs(r, 507))) {
    throw new CaldavError('The CalDAV server returned a truncated multiget');
  }
  const objects: FetchedObject[] = [];
  const gone: string[] = [];
  for (const response of responses) {
    const rawHref = textOf(response.href).trim();
    if (!rawHref) continue;
    const url = absolute(rawHref, listUrl);
    if (statusIs(response, 404)) {
      gone.push(url);
      continue;
    }
    const props = propsOf(response);
    const ical = decodeCharRefs(textOf(props['calendar-data'])).trim();
    if (!ical) continue;
    objects.push({ url, etag: textOf(props.getetag).trim() || null, ical });
  }
  return { objects, gone };
}
