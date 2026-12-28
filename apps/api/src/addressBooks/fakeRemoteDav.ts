// In-memory doubles of the CardDAV and task clients for the route tests: servers keyed by URL, etags that
// move on every write, the preconditions the real clients enforce, and a record of every call (with the
// credentials it carried) so a test can assert that nothing reached the server.

import { type CaldavCredentials, CaldavError } from '@plimail/calendar';
import {
  CarddavConflictError,
  type CarddavCredentials,
  CarddavError,
  hrefKey,
  type SyncResult,
  type SyncState,
} from '@plimail/carddav';
import {
  completeTask,
  parseTask,
  type RemoteTask,
  serializeTask,
  type Task,
  TaskConflictError,
  type TaskSyncResult,
} from '@plimail/tasks';
import type { CarddavApi, RemoteDavClients, TasksApi } from './clients.ts';

export type Call = { method: string; url: string; username: string };

export function fakeRemoteDav(origin = 'https://dav.example.org') {
  const calls: Call[] = [];
  let version = 0;
  const etag = () => `"v${++version}"`;
  const books = new Map<
    string,
    {
      name: string;
      readOnly: boolean;
      description?: string | null;
      cards: Map<string, { etag: string; vcard: string }>;
    }
  >();
  const lists = new Map<
    string,
    {
      name: string;
      color?: string | null;
      readOnly?: boolean;
      components?: string[];
      tasks: Map<string, { etag: string; ical: string }>;
    }
  >();
  const home = `${origin}/dav/ann/`;
  const state = {
    failWith: null as string | null,
    /** Thrown as a plain Error (not a client error): an unexpected failure. */
    failRaw: null as string | null,
    /** The next card is stored, then the answer is lost. */
    losePut: false,
    /** Stores a new card under another name than the one asked (a server that names its files itself). */
    renameCards: false,
    /** Book URLs whose sync fails. */
    failBooks: new Set<string>(),
    /** Runs once a sync has read the server, before it returns: what a route does meanwhile. */
    duringSync: null as (() => Promise<void>) | null,
  };

  const record = (method: string, url: string, creds: { username: string }) => {
    calls.push({ method, url, username: creds.username });
    if (state.failRaw) throw new Error(state.failRaw);
    if (state.failWith) throw new CarddavError(state.failWith);
  };
  const bookOf = (url: string) => [...books.entries()].find(([u]) => url.startsWith(u));

  const carddav: CarddavApi = {
    async discover(serverUrl, creds) {
      record('DISCOVER', serverUrl, creds);
      return { principal: home, home };
    },
    async listAddressBooks(h, creds) {
      record('PROPFIND', h, creds);
      return {
        books: [...books.entries()].map(([url, b]) => ({
          url,
          name: b.name,
          description: b.description ?? null,
          ctag: null,
          syncToken: null,
          supportsSync: false,
          readOnly: b.readOnly,
        })),
        elsewhere: [],
      };
    },
    async syncAddressBook(url, previous, creds): Promise<SyncResult> {
      record('SYNC', url, creds);
      const book = books.get(url);
      if (!book) throw new CarddavError('gone', { status: 404, notFound: true });
      if (state.failBooks.has(url)) throw new CarddavError(`The book at ${url} failed`);
      const before = previous?.cards ?? {};
      const changed = [...book.cards.entries()]
        .filter(([u, c]) => before[u] !== c.etag)
        .map(([u, c]) => ({ url: u, etag: c.etag, vcard: c.vcard }));
      const removed = Object.keys(before).filter((u) => !book.cards.has(u));
      const next: SyncState = {
        syncToken: null,
        ctag: null,
        cards: Object.fromEntries([...book.cards.entries()].map(([u, c]) => [u, c.etag])),
      };
      const hook = state.duringSync;
      state.duringSync = null;
      if (hook) await hook();
      return { changed, removed, state: next, method: 'etag' };
    },
    async createCard(bookUrl, vcard, creds: CarddavCredentials, opts = {}) {
      record('PUT', bookUrl, creds);
      const book = books.get(bookUrl);
      if (!book) throw new CarddavError('gone', { status: 404, notFound: true });
      const url = `${bookUrl}${opts.uid ?? `card${version}`}.vcf`;
      if (book.cards.has(url)) throw new CarddavConflictError(url, null);
      const e = etag();
      const stored = state.renameCards ? `${bookUrl}renamed-${version}.vcf` : url;
      book.cards.set(stored, { etag: e, vcard });
      if (state.losePut) {
        state.losePut = false;
        throw new CarddavError('CardDAV server did not respond (timed out)');
      }
      return { url: stored, etag: e };
    },
    async getCreated(bookUrl, uid, creds) {
      record('GET', bookUrl, creds);
      const url = `${bookUrl}${uid}.vcf`;
      const card = books.get(bookUrl)?.cards.get(url);
      return card ? { url, ...card } : null;
    },
    async updateCard(url, vcard, expected, creds) {
      record('PUT', url, creds);
      const card = bookOf(url)?.[1].cards.get(url);
      if (!card) throw new CarddavError('gone', { status: 404, notFound: true });
      if (card.etag !== expected) throw new CarddavConflictError(url, expected);
      card.etag = etag();
      card.vcard = vcard;
      return { url, etag: card.etag };
    },
    async deleteCard(url, expected, creds) {
      record('DELETE', url, creds);
      const book = bookOf(url)?.[1];
      const card = book?.cards.get(url);
      if (!card) throw new CarddavError('gone', { status: 404, notFound: true });
      if (card.etag !== expected) throw new CarddavConflictError(url, expected);
      book?.cards.delete(url);
    },
  };

  const remote = (url: string, t: { etag: string; ical: string }): RemoteTask => ({
    url,
    etag: t.etag,
    ical: t.ical,
    task: parseTask(t.ical) as Task,
  });
  const taskAt = (url: string) => [...lists.values()].find((l) => l.tasks.has(url))?.tasks;
  const tcall = (method: string, url: string, creds: CaldavCredentials) => {
    calls.push({ method, url, username: creds.username });
    if (state.failRaw) throw new Error(state.failRaw);
    if (state.failWith) throw new CaldavError(state.failWith);
  };

  const tasks: TasksApi = {
    async discoverTaskLists(serverUrl, creds) {
      tcall('DISCOVER', serverUrl, creds);
      return {
        home,
        lists: [...lists.entries()].map(([url, l]) => ({
          url,
          name: l.name,
          color: l.color ?? null,
          ctag: null,
          syncToken: null,
          supportsSync: false,
          readOnly: l.readOnly ?? false,
          components: l.components ?? ['VTODO'],
        })),
        elsewhere: [],
      };
    },
    async createTaskList(serverUrl, list, creds) {
      tcall('DISCOVER', serverUrl, creds);
      const url = `${home}${encodeURIComponent(list.name.toLowerCase())}-${++version}/`;
      tcall('MKCALENDAR', url, creds);
      lists.set(url, { name: list.name, color: list.color ?? null, tasks: new Map() });
      return {
        url,
        name: list.name,
        color: list.color ?? null,
        ctag: null,
        syncToken: null,
        supportsSync: false,
        readOnly: false,
        components: ['VTODO'],
      };
    },
    async updateTaskList(url, change, creds) {
      tcall('PROPPATCH', url, creds);
      const list = lists.get(url);
      if (!list) throw new CaldavError('gone', { status: 404, notFound: true });
      list.name = change.name;
      if (change.color !== undefined) list.color = change.color;
    },
    async deleteTaskList(url, creds) {
      tcall('DELETE', url, creds);
      lists.delete(url);
    },
    async syncTaskList(url, _previous, creds): Promise<TaskSyncResult> {
      tcall('SYNC', url, creds);
      const list = lists.get(url);
      if (!list) throw new CaldavError('gone', { status: 404, notFound: true });
      return {
        changed: [...list.tasks.entries()].map(([u, t]) => remote(u, t)),
        removed: [],
        noLongerTasks: [],
        invalid: [],
        state: { syncToken: null, ctag: null, objects: {} },
        method: 'etag',
      };
    },
    async getTask(url, creds) {
      tcall('GET', url, creds);
      const t = taskAt(url)?.get(url);
      return t ? remote(url, t) : null;
    },
    async createTask(listUrl, task, creds) {
      tcall('PUT', listUrl, creds);
      const list = lists.get(listUrl);
      if (!list) throw new CaldavError('gone', { status: 404, notFound: true });
      const uid = task.uid || `task${version}`;
      const url = `${listUrl}${uid}.ics`;
      const t = { etag: etag(), ical: serializeTask({ ...task, uid }) };
      list.tasks.set(url, t);
      return remote(url, t);
    },
    async updateTask(current, task, creds) {
      tcall('PUT', current.url, creds);
      const t = taskAt(current.url)?.get(current.url);
      if (!t || t.etag !== current.etag) throw new TaskConflictError(current.url, current.etag);
      t.etag = etag();
      t.ical = serializeTask(task, current.ical);
      return remote(current.url, t);
    },
    async completeTask(current, creds) {
      tcall('PUT', current.url, creds);
      const t = taskAt(current.url)?.get(current.url);
      if (!t || t.etag !== current.etag) throw new TaskConflictError(current.url, current.etag);
      const done = completeTask(current.ical);
      t.etag = etag();
      t.ical = done.ical;
      return { ...remote(current.url, t), advanced: done.advanced };
    },
    async deleteTask(url, expected, creds) {
      tcall('DELETE', url, creds);
      const m = taskAt(url);
      const t = m?.get(url);
      if (t && t.etag !== expected) throw new TaskConflictError(url, expected);
      m?.delete(url);
    },
  };

  const clients: RemoteDavClients = { carddav, tasks };
  return {
    clients,
    calls,
    state,
    origin,
    home,
    books,
    lists,
    addBook(name: string, readOnly = false) {
      const url = `${home}${encodeURIComponent(name.toLowerCase())}/`;
      books.set(url, { name, readOnly, cards: new Map() });
      return url;
    },
    addCard(bookUrl: string, name: string, vcard: string) {
      const url = `${bookUrl}${name}.vcf`;
      books.get(bookUrl)?.cards.set(url, { etag: etag(), vcard });
      return url;
    },
    addList(name: string, opts: { readOnly?: boolean; components?: string[] } = {}) {
      const url = `${home}${encodeURIComponent(name.toLowerCase())}/`;
      lists.set(url, { name, ...opts, tasks: new Map() });
      return url;
    },
    addTask(listUrl: string, ical: string) {
      const uid = (parseTask(ical) as Task).uid;
      const url = `${listUrl}${uid}.ics`;
      lists.get(listUrl)?.tasks.set(url, { etag: etag(), ical });
      return url;
    },
    hrefKey,
  };
}

export type FakeRemoteDav = ReturnType<typeof fakeRemoteDav>;
