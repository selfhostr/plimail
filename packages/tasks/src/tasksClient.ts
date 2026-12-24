// CalDAV task lists (VTODO): finds the calendars that accept tasks, syncs them incrementally, and
// writes and deletes tasks under an etag precondition.
//
// Discovery, single reads, writes and deletes go through @plimail/calendar's CaldavClient, so they
// share its transport (pinned-IP fetch, host policy), its origin-bound credentials and the
// CALDAV_READ_ONLY switch. The reports it has no public method for (the component-aware listing of
// the home, sync-collection, the etag listing and multiget with 404s kept) are sent here, through the
// same transport and under the same rules: credentials go to their own origin only, a redirect or
// href elsewhere fails with an error naming it, nothing is sent before a challenge.
//
// Sync prefers sync-collection (RFC 6578), which names only what changed since a token. A server
// that does not support it, or forgot the token, is read through its ctag and a complete etag
// listing. Whatever the path, a task is reported removed only when the server said so: a 404 in a
// sync report or multiget, or a complete listing without it. A truncated answer is an error.

import { randomUUID } from 'node:crypto';
import {
  assertCaldavMethodAllowed,
  CaldavClient,
  type CaldavCredentials,
  CaldavError,
  type CaldavTransport,
  digestHeader,
  eventLoopYielder,
  hrefKey,
  MAX_EVENT_DATA_BYTES,
  MAX_LISTING_BYTES,
  MAX_RESPONSE_BYTES,
  MULTIGET_BATCH,
  ResponseTooLargeError,
} from '@plimail/calendar';
import { TaskConflictError } from './errors.ts';
import { completeTask } from './recurrence.ts';
import { parseTask, serializeTask, type Task, type TaskInput } from './vtodo.ts';
import {
  escapeXml,
  type FetchedObject,
  type ObjectRef,
  parseListing,
  parseListState,
  parseMultiget,
  parseSyncCollection,
  parseTaskLists,
  propPatchFailures,
  type TaskList,
} from './xml.ts';

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 5;
// A server that keeps answering "truncated" with a new token is not making progress past this.
const MAX_SYNC_PAGES = 1000;
// Statuses meaning "this server does not do that report" (or, with a token, "not with that token").
const REPORT_UNSUPPORTED = new Set([400, 403, 405, 409, 415, 422, 501]);

const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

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
    if (err instanceof CaldavError) throw err;
    throw new CaldavError(
      `Could not read the CalDAV server's answer: ${(err as Error).message}`,
      {},
      { cause: err },
    );
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

const statusOf = (err: unknown): number | undefined => (err instanceof CaldavError ? err.status : undefined);

type RequestOptions = { depth?: number; body: string; maxBytes?: number };

const PROPFIND = (props: string): string =>
  `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/" xmlns:a="http://apple.com/ns/ical/"><d:prop>${props}</d:prop></d:propfind>`;

const LISTS_PROPFIND = PROPFIND(
  '<d:resourcetype/><d:displayname/><a:calendar-color/><cs:getctag/><d:sync-token/><d:supported-report-set/><d:current-user-privilege-set/><c:supported-calendar-component-set/>',
);

export type TaskListing = { home: string; lists: TaskList[]; elsewhere: TaskList[] };

/** A new task list: its display name and, optionally, an Apple `calendar-color` (`#RRGGBB`). */
export type NewTaskList = { name: string; color?: string | null };

// RFC 4791 5.3.1 (MKCALENDAR) and RFC 5689 (extended MKCOL), both asking for VTODO only.
const newListProps = (list: NewTaskList): string =>
  `<d:displayname>${escapeXml(list.name)}</d:displayname>` +
  '<c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>' +
  (list.color ? `<a:calendar-color>${escapeXml(list.color)}</a:calendar-color>` : '');
const NS = 'xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/"';
const MKCALENDAR_BODY = (list: NewTaskList): string =>
  `<?xml version="1.0" encoding="utf-8"?>\n<c:mkcalendar ${NS}><d:set><d:prop>${newListProps(list)}</d:prop></d:set></c:mkcalendar>`;
const MKCOL_BODY = (list: NewTaskList): string =>
  `<?xml version="1.0" encoding="utf-8"?>\n<d:mkcol ${NS}><d:set><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype>${newListProps(list)}</d:prop></d:set></d:mkcol>`;
/** What a rename sets: the display name and, when given, the Apple `calendar-color` (null removes it). */
export type TaskListChange = { name: string; color?: string | null };
const PROPPATCH_BODY = (change: TaskListChange): string => {
  const set = `<d:displayname>${escapeXml(change.name)}</d:displayname>${
    change.color ? `<a:calendar-color>${escapeXml(change.color)}</a:calendar-color>` : ''
  }`;
  const remove = change.color === null ? '<d:remove><d:prop><a:calendar-color/></d:prop></d:remove>' : '';
  return `<?xml version="1.0" encoding="utf-8"?>\n<d:propertyupdate ${NS}><d:set><d:prop>${set}</d:prop></d:set>${remove}</d:propertyupdate>`;
};
/** Statuses meaning "no MKCALENDAR here": the extended MKCOL is tried instead. */
const MKCALENDAR_UNSUPPORTED = new Set([405, 501]);

/** A task as stored on the server: where, at which version, its iCalendar text and what it says. */
export type RemoteTask = { url: string; etag: string | null; ical: string; task: Task };

/** What a sync remembers between runs. Plain JSON, to store as is. */
export type TaskSyncState = {
  syncToken: string | null;
  ctag: string | null;
  /**
   * Every object known in the collection, tasks or not (a calendar may hold events too): the etag
   * it was last fetched at, and whether it held a task.
   */
  objects: Record<string, { etag: string | null; task: boolean }>;
};

export type TaskSyncResult = {
  /** Tasks new or changed since the previous state. */
  changed: RemoteTask[];
  /** URLs of tasks the server reports deleted since the previous state. */
  removed: string[];
  /** URLs of tasks whose object is still there but no longer holds a VTODO. */
  noLongerTasks: string[];
  /** Objects that could not be read (malformed, too large); retried when their etag changes. */
  invalid: { url: string; error: string }[];
  state: TaskSyncState;
  method: 'sync-collection' | 'etag' | 'unchanged';
};

export type TaskSyncOptions = {
  /** `etag` skips sync-collection, for a server known to answer it wrongly. */
  method?: 'auto' | 'etag';
};

type Known = Map<string, { url: string; etag: string | null; task: boolean }>;
const knownFrom = (objects: TaskSyncState['objects'] | undefined): Known =>
  new Map(Object.entries(objects ?? {}).map(([url, o]) => [hrefKey(url), { url, ...o }]));
const objectsOf = (known: Known): TaskSyncState['objects'] =>
  Object.fromEntries([...known.values()].map(({ url, etag, task }) => [url, { etag, task }]));

type Changes = Omit<TaskSyncResult, 'state' | 'method'>;

/** Origins whose sign-in scheme is remembered at most. */
export const SCHEMES_MAX = 1000;

export class TasksClient {
  readonly #transport: CaldavTransport;
  readonly #caldav: CaldavClient;
  readonly #schemes = new Map<string, 'basic' | 'digest'>();
  readonly #landed = new WeakMap<Response, string>();

  constructor(transport: CaldavTransport) {
    this.#transport = transport;
    this.#caldav = new CaldavClient(transport);
  }

  /** Remembers how an origin signs in; at most SCHEMES_MAX origins, the oldest first out. */
  #remember(origin: string, scheme: 'basic' | 'digest'): void {
    this.#schemes.delete(origin);
    this.#schemes.set(origin, scheme);
    if (this.#schemes.size > SCHEMES_MAX) this.#schemes.delete(this.#schemes.keys().next().value as string);
  }

  /** Origins whose sign-in scheme is known (tests). */
  get schemesHeld(): number {
    return this.#schemes.size;
  }

  async #request(
    method: string,
    url: string,
    creds: CaldavCredentials,
    opts: RequestOptions,
    hops = 0,
  ): Promise<Response> {
    assertCaldavMethodAllowed(method);
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      throw new CaldavError('Invalid server URL');
    }
    if (!creds.origins.includes(target.origin)) throw otherOriginError(url, creds);
    const hostErr = await this.#transport.validateHost(target.hostname, { allowPrivate: creds.allowPrivate });
    if (hostErr) throw new CaldavError(hostErr);
    const basic = `Basic ${Buffer.from(`${creds.username}:${creds.password}`).toString('base64')}`;
    const headers: Record<string, string> = { 'Content-Type': 'application/xml; charset=utf-8' };
    if (opts.depth != null) headers.Depth = String(opts.depth);
    if (this.#schemes.get(target.origin) === 'basic') headers.Authorization = basic;
    const send = async (): Promise<Response> => {
      try {
        return await this.#transport.fetch(
          url,
          {
            method,
            headers,
            body: opts.body,
            redirect: 'manual',
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          },
          {
            allowPrivate: creds.allowPrivate,
            plaintextPrivateOnly: true,
            maxBytes: opts.maxBytes ?? MAX_RESPONSE_BYTES,
          },
        );
      } catch (err) {
        if (err instanceof ResponseTooLargeError) throw tooLargeError(url, err.limit);
        if (err instanceof Error && err.name === 'TimeoutError') {
          throw new CaldavError('CalDAV server did not respond (timed out)', {}, { cause: err });
        }
        const reason = (err as { cause?: { message?: string }; message?: string }) ?? {};
        throw new CaldavError(
          `Could not reach the CalDAV server: ${reason.cause?.message || reason.message}`,
          {},
          { cause: err },
        );
      }
    };
    let res = await send();
    if (res.status === 401 && headers.Authorization !== basic) {
      const challenge = res.headers.get('www-authenticate') || '';
      await discard(res);
      const digest = digestHeader(challenge, {
        username: creds.username,
        password: creds.password,
        method,
        url,
      });
      if (digest) {
        headers.Authorization = digest;
        this.#remember(target.origin, 'digest');
      } else if (!challenge || /(^|[\s,])basic(\s|,|$)/i.test(challenge)) {
        headers.Authorization = basic;
      } else {
        throw new CaldavError('The CalDAV server asks for a sign-in method Plimail does not support', {
          status: 401,
        });
      }
      res = await send();
      if (res.status !== 401 && headers.Authorization === basic) {
        this.#remember(target.origin, 'basic');
      }
    }
    if (res.status === 401) {
      await discard(res);
      throw new CaldavError('Authentication failed, check the username and app password', { status: 401 });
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

  // The body of a successful answer, and the URL it came from after redirects.
  async #dav(
    method: string,
    url: string,
    creds: CaldavCredentials,
    opts: RequestOptions,
  ): Promise<{ text: string; url: string }> {
    const limit = opts.maxBytes ?? MAX_RESPONSE_BYTES;
    const res = await this.#request(method, url, creds, { ...opts, maxBytes: limit });
    const at = this.#landed.get(res) ?? url;
    if (!res.ok) {
      await discard(res);
      throw new CaldavError(`CalDAV request failed (${res.status} ${res.statusText})`, {
        status: res.status,
        notFound: res.status === 404 || res.status === 410,
      });
    }
    return { text: await readBody(res, at, limit), url: at };
  }

  /** Where an account's calendars are listed, found from its server URL (CaldavClient.discoverHome). */
  discoverHome(serverUrl: string, creds: CaldavCredentials): Promise<{ home: string; hint: Error | null }> {
    return this.#caldav.discoverHome(serverUrl, creds);
  }

  /**
   * The calendars of a home that accept VTODO. One on another origin cannot be read with these
   * credentials, so it comes back apart, under `elsewhere`.
   */
  async listTaskLists(home: string, creds: CaldavCredentials): Promise<TaskListing> {
    const answer = await this.#dav('PROPFIND', home, creds, { depth: 1, body: LISTS_PROPFIND });
    const all = parseTaskLists(answer.text, answer.url);
    const lists = all.filter((l) => creds.origins.includes(originOf(l.url) ?? ''));
    return { home: answer.url, lists, elsewhere: all.filter((l) => !lists.includes(l)) };
  }

  /**
   * Discovery then listing. An account whose server holds no task list at all answers with an empty
   * `lists` (some servers keep tasks apart from events, others have none); one only on another origin
   * throws the error naming it.
   */
  async discoverTaskLists(serverUrl: string, creds: CaldavCredentials): Promise<TaskListing> {
    const { home, hint } = await this.discoverHome(serverUrl, creds);
    const listing = await this.listTaskLists(home, creds);
    const other = listing.elsewhere[0];
    if (!listing.lists.length && other) throw otherOriginError(other.url, creds);
    if (!listing.lists.length && hint) throw hint;
    return listing;
  }

  /**
   * Creates a task list in the account's calendar home, under a new name (`<uuid>/`): MKCALENDAR
   * (RFC 4791), or the extended MKCOL (RFC 5689) when the server answers MKCALENDAR with 405 or 501.
   * Both ask for the VTODO component only. The list is then read back from the home's listing, so
   * what comes back is what the server keeps; a server that does not list it as accepting VTODO
   * leaves an error (the collection it made stays there).
   */
  async createTaskList(serverUrl: string, list: NewTaskList, creds: CaldavCredentials): Promise<TaskList> {
    const { home } = await this.discoverHome(serverUrl, creds);
    const url = new URL(`${randomUUID()}/`, home.endsWith('/') ? home : `${home}/`).href;
    try {
      await this.#dav('MKCALENDAR', url, creds, { body: MKCALENDAR_BODY(list) });
    } catch (err) {
      if (!MKCALENDAR_UNSUPPORTED.has(statusOf(err) ?? 0)) throw err;
      await this.#dav('MKCOL', url, creds, { body: MKCOL_BODY(list) });
    }
    const listing = await this.listTaskLists(home, creds);
    const made = listing.lists.find((l) => hrefKey(l.url) === hrefKey(url));
    if (!made) throw new CaldavError('The CalDAV server made the list but does not offer it for tasks');
    return made;
  }

  /**
   * Renames a task list (PROPPATCH of `displayname`, RFC 4918 9.2) and sets or removes its Apple
   * `calendar-color`. The server applies a PROPPATCH whole or not at all; a property it refuses is an
   * error naming it.
   */
  async updateTaskList(listUrl: string, change: TaskListChange, creds: CaldavCredentials): Promise<void> {
    const answer = await this.#dav('PROPPATCH', listUrl, creds, { body: PROPPATCH_BODY(change) });
    const failed = propPatchFailures(answer.text);
    if (failed.length) {
      throw new CaldavError(`The CalDAV server did not rename the list: ${failed.join(', ')}`, {
        status: 403,
      });
    }
  }

  /**
   * Deletes a task list: the collection and every object in it (RFC 4918 9.6.1). Already gone (404/410)
   * counts as deleted. There is no etag precondition on a collection: the caller checks what it is first.
   */
  async deleteTaskList(listUrl: string, creds: CaldavCredentials): Promise<void> {
    const url = listUrl.endsWith('/') ? listUrl : `${listUrl}/`;
    try {
      await this.#dav('DELETE', url, creds, { body: '' });
    } catch (err) {
      if (err instanceof CaldavError && err.notFound) return;
      throw err;
    }
  }

  /**
   * Brings `previous` (null on the first run) up to date with the task list at `listUrl`. Store the
   * returned state only once `changed`, `removed` and `noLongerTasks` have been applied.
   */
  async syncTaskList(
    listUrl: string,
    previous: TaskSyncState | null,
    creds: CaldavCredentials,
    opts: TaskSyncOptions = {},
  ): Promise<TaskSyncResult> {
    if (opts.method !== 'etag') {
      const viaToken = await this.#syncByToken(listUrl, previous, creds);
      if (viaToken) return viaToken;
    }
    return this.#syncByEtag(listUrl, previous, creds);
  }

  // Null when the server does not do sync-collection.
  async #syncByToken(
    listUrl: string,
    previous: TaskSyncState | null,
    creds: CaldavCredentials,
  ): Promise<TaskSyncResult | null> {
    let token = previous?.syncToken ?? '';
    let pages: { changed: ObjectRef[]; removed: string[]; token: string };
    try {
      pages = await this.#syncPages(listUrl, token, creds);
    } catch (err) {
      const status = statusOf(err);
      if (status === undefined || !REPORT_UNSUPPORTED.has(status)) throw err;
      // With a token, the refusal may be about the token (forgotten or expired, RFC 6578 3.2):
      // start over with a full sync-collection before concluding the report is unsupported.
      if (!token) return null;
      token = '';
      try {
        pages = await this.#syncPages(listUrl, token, creds);
      } catch (again) {
        const s = statusOf(again);
        if (s !== undefined && REPORT_UNSUPPORTED.has(s)) return null;
        throw again;
      }
    }
    const before = knownFrom(previous?.objects);
    const after: Known = token ? new Map(before) : new Map();
    const gone = new Set<string>();
    for (const url of pages.removed) {
      after.delete(hrefKey(url));
      gone.add(hrefKey(url));
    }
    // A full run lists every object: one held before and not listed now is gone.
    if (!token) {
      const listed = new Set(pages.changed.map((r) => hrefKey(r.url)));
      for (const key of before.keys()) if (!listed.has(key)) gone.add(key);
    }
    for (const r of pages.changed) {
      const held = before.get(hrefKey(r.url));
      after.set(hrefKey(r.url), { url: r.url, etag: held?.etag ?? null, task: held?.task ?? false });
    }
    const changes = await this.#fetchChanged(listUrl, pages.changed, before, after, gone, creds);
    return {
      ...changes,
      state: { syncToken: pages.token, ctag: null, objects: objectsOf(after) },
      method: 'sync-collection',
    };
  }

  async #syncPages(
    listUrl: string,
    startToken: string,
    creds: CaldavCredentials,
  ): Promise<{ changed: ObjectRef[]; removed: string[]; token: string }> {
    const changed = new Map<string, ObjectRef>();
    const removed = new Map<string, string>();
    let token = startToken;
    for (let page = 0; page < MAX_SYNC_PAGES; page++) {
      const body = `<?xml version="1.0" encoding="utf-8"?>
<d:sync-collection xmlns:d="DAV:"><d:sync-token>${escapeXml(token)}</d:sync-token><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>`;
      const answer = await this.#dav('REPORT', listUrl, creds, {
        depth: 0,
        body,
        maxBytes: MAX_LISTING_BYTES,
      });
      const result = parseSyncCollection(answer.text, answer.url);
      for (const r of result.changed) {
        removed.delete(hrefKey(r.url));
        changed.set(hrefKey(r.url), r);
      }
      for (const url of result.removed) {
        changed.delete(hrefKey(url));
        removed.set(hrefKey(url), url);
      }
      if (!result.token) throw new CaldavError('The CalDAV server sent no sync-token');
      const progressed = result.token !== token;
      token = result.token;
      if (!result.truncated) return { changed: [...changed.values()], removed: [...removed.values()], token };
      if (!progressed) throw new CaldavError('The CalDAV server keeps truncating the sync without progress');
    }
    throw new CaldavError('The CalDAV server sent too many sync pages');
  }

  async #syncByEtag(
    listUrl: string,
    previous: TaskSyncState | null,
    creds: CaldavCredentials,
  ): Promise<TaskSyncResult> {
    const stateAnswer = await this.#dav('PROPFIND', listUrl, creds, {
      depth: 0,
      body: PROPFIND('<cs:getctag/><d:sync-token/>'),
    });
    const { ctag, syncToken } = parseListState(stateAnswer.text);
    if (previous && ctag && previous.ctag === ctag) {
      return {
        changed: [],
        removed: [],
        noLongerTasks: [],
        invalid: [],
        state: { ...previous, syncToken },
        method: 'unchanged',
      };
    }
    // Every object, not only VTODOs: a listing filtered on VTODO would leave out a task turned into
    // something else, and leaving out must mean deleted.
    const listing = await this.#dav('PROPFIND', listUrl, creds, {
      depth: 1,
      body: PROPFIND('<d:getetag/><d:getcontenttype/><d:resourcetype/>'),
      maxBytes: MAX_LISTING_BYTES,
    });
    const refs = parseListing(listing.text, listing.url);
    const before = knownFrom(previous?.objects);
    const after: Known = new Map();
    for (const r of refs) {
      const held = before.get(hrefKey(r.url));
      after.set(hrefKey(r.url), { url: r.url, etag: held?.etag ?? null, task: held?.task ?? false });
    }
    const gone = new Set([...before.keys()].filter((key) => !after.has(key)));
    const changes = await this.#fetchChanged(listUrl, refs, before, after, gone, creds);
    return { ...changes, state: { syncToken, ctag, objects: objectsOf(after) }, method: 'etag' };
  }

  // Downloads the objects whose etag differs from the one held, and sorts the outcome: tasks
  // changed, tasks gone (only those in `gone` or answered 404), tasks turned into something else.
  async #fetchChanged(
    listUrl: string,
    refs: ObjectRef[],
    before: Known,
    after: Known,
    gone: Set<string>,
    creds: CaldavCredentials,
  ): Promise<Changes> {
    const toFetch = refs.filter((r) => !r.etag || before.get(hrefKey(r.url))?.etag !== r.etag);
    const fetched = await this.#multiget(listUrl, toFetch, creds);
    for (const url of fetched.gone) {
      after.delete(hrefKey(url));
      gone.add(hrefKey(url));
    }
    const changed: RemoteTask[] = [];
    const noLongerTasks: string[] = [];
    const invalid = fetched.invalid;
    const pause = eventLoopYielder();
    for (const obj of fetched.objects) {
      await pause();
      const key = hrefKey(obj.url);
      let task: Task | null;
      try {
        task = parseTask(obj.ical);
      } catch (err) {
        invalid.push({ url: obj.url, error: (err as Error).message });
        after.set(key, { url: obj.url, etag: obj.etag, task: before.get(key)?.task ?? false });
        continue;
      }
      after.set(key, { url: obj.url, etag: obj.etag, task: task !== null });
      if (task) changed.push({ ...obj, task });
      else if (before.get(key)?.task) noLongerTasks.push(before.get(key)?.url ?? obj.url);
    }
    const removed = [...gone].flatMap((key) => {
      const held = before.get(key);
      return held?.task ? [held.url] : [];
    });
    return { changed, removed, noLongerTasks, invalid };
  }

  // Every requested object comes back, or is answered 404. One the server leaves out is an error,
  // not a silent gap the stored state would then claim is up to date.
  async #multiget(
    listUrl: string,
    refs: ObjectRef[],
    creds: CaldavCredentials,
  ): Promise<{ objects: FetchedObject[]; gone: string[]; invalid: { url: string; error: string }[] }> {
    const out = {
      objects: [] as FetchedObject[],
      gone: [] as string[],
      invalid: [] as { url: string; error: string }[],
    };
    for (let i = 0; i < refs.length; i += MULTIGET_BATCH) {
      await this.#multigetBatch(listUrl, refs.slice(i, i + MULTIGET_BATCH), creds, out);
    }
    return out;
  }

  // A batch over the size cap is asked for again in halves; a single object over it is reported.
  async #multigetBatch(
    listUrl: string,
    batch: ObjectRef[],
    creds: CaldavCredentials,
    out: { objects: FetchedObject[]; gone: string[]; invalid: { url: string; error: string }[] },
  ): Promise<void> {
    if (!batch.length) return;
    const body = `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-multiget xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop>${batch
      .map((r) => `<d:href>${escapeXml(r.rawHref)}</d:href>`)
      .join('')}</c:calendar-multiget>`;
    let answer: { text: string; url: string };
    try {
      answer = await this.#dav('REPORT', listUrl, creds, { depth: 1, body, maxBytes: MAX_EVENT_DATA_BYTES });
    } catch (err) {
      if (!(err instanceof CaldavError && err.tooLarge)) throw err;
      const only = batch[0];
      if (batch.length === 1 && only) {
        out.invalid.push({ url: only.url, error: err.message });
        return;
      }
      const half = Math.ceil(batch.length / 2);
      await this.#multigetBatch(listUrl, batch.slice(0, half), creds, out);
      await this.#multigetBatch(listUrl, batch.slice(half), creds, out);
      return;
    }
    const result = parseMultiget(answer.text, answer.url);
    const answeredFor = new Set([...result.objects.map((o) => o.url), ...result.gone].map(hrefKey));
    const missing = batch.filter((r) => !answeredFor.has(hrefKey(r.url)));
    if (missing.length) {
      throw new CaldavError(
        `The CalDAV server did not return ${missing.length} object(s), first ${missing[0]?.url}`,
      );
    }
    const listed = new Map(batch.map((r) => [hrefKey(r.url), r.etag]));
    for (const obj of result.objects) {
      out.objects.push({ ...obj, etag: obj.etag ?? listed.get(hrefKey(obj.url)) ?? null });
    }
    out.gone.push(...result.gone);
  }

  /** One task, or null when the server says the object is gone or holds no task. */
  async getTask(url: string, creds: CaldavCredentials): Promise<RemoteTask | null> {
    const got = await this.#caldav.getEvent(url, creds);
    if (!got) return null;
    const task = parseTask(got.ical);
    return task ? { url, etag: got.etag, ical: got.ical, task } : null;
  }

  // The calendar client reports a 412 as a conflict; here it carries the task's URL and etag.
  async #put(url: string, ical: string, creds: CaldavCredentials, etag: string | null): Promise<RemoteTask> {
    try {
      const saved = await this.#caldav.putEvent(url, ical, creds, etag ? { etag } : { create: true });
      return { url: saved.url, etag: saved.etag, ical, task: parseTask(ical) as Task };
    } catch (err) {
      if (err instanceof CaldavError && err.conflict) throw new TaskConflictError(url, etag, { cause: err });
      throw err;
    }
  }

  /**
   * Creates a task in `listUrl` under a new name (`<uid>.ics`). If-None-Match: * makes the server
   * refuse rather than replace an object already there. The etag returned is null when the server
   * stored something other than what was sent: the next sync fetches it.
   */
  async createTask(listUrl: string, task: TaskInput, creds: CaldavCredentials): Promise<RemoteTask> {
    const withUid = task.uid ? task : { ...task, uid: randomUUID() };
    const name = withUid.uid.replace(/[^A-Za-z0-9._-]/g, '_');
    const url = new URL(`${encodeURIComponent(name)}.ics`, listUrl.endsWith('/') ? listUrl : `${listUrl}/`)
      .href;
    return this.#put(url, serializeTask(withUid), creds, null);
  }

  /**
   * Replaces a task, only if the server still holds the version `current` was read at; otherwise
   * TaskConflictError. The object is edited, so what Plimail does not know of it is kept.
   */
  async updateTask(current: RemoteTask, task: TaskInput, creds: CaldavCredentials): Promise<RemoteTask> {
    if (!current.etag) {
      throw new CaldavError('The version of this task on the server is not known, so it was not changed');
    }
    return this.#put(current.url, serializeTask(task, current.ical), creds, current.etag);
  }

  /**
   * Completes a task under the same precondition. A recurring one moves to its next instance
   * (`advanced`), as completeTask describes.
   */
  async completeTask(
    current: RemoteTask,
    creds: CaldavCredentials,
    now: Date = new Date(),
  ): Promise<RemoteTask & { advanced: boolean }> {
    if (!current.etag) {
      throw new CaldavError('The version of this task on the server is not known, so it was not changed');
    }
    const done = completeTask(current.ical, now);
    return { ...(await this.#put(current.url, done.ical, creds, current.etag)), advanced: done.advanced };
  }

  /**
   * Deletes a task at the version it was read at; otherwise TaskConflictError. Already gone
   * (404/410) counts as deleted.
   */
  async deleteTask(url: string, etag: string, creds: CaldavCredentials): Promise<void> {
    try {
      await this.#caldav.deleteEvent(url, creds, { etag });
    } catch (err) {
      if (err instanceof CaldavError && err.conflict) throw new TaskConflictError(url, etag, { cause: err });
      throw err;
    }
  }
}
