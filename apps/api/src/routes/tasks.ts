// /api/tasks: CalDAV task lists (V1.1, specs/api/tasks.md) on the user's CalDAV accounts. Lists and tasks are
// read live from the server; writes go back under an etag precondition. Ids are opaque: the CalDAV account
// and the address on its server. Every id is resolved through an account of the session's user, and the
// address must be a task list the account's discovery lists, or a task directly in one (INV-24). Contracts:
// packages/contract/src/api/tasks.ts.
import {
  bindCredentials,
  CALDAV_READ_ONLY_TEXT,
  type CaldavCredentials,
  CaldavError,
} from '@plimail/calendar';
import { tasksRoutes } from '@plimail/contract';
import { decrypt } from '@plimail/core';
import {
  anchorKind,
  RecurrenceRuleError,
  type RemoteTask,
  rruleProblem,
  type Task,
  TaskConflictError,
  TaskFormatError,
  type TaskInput,
  type TaskList,
} from '@plimail/tasks';
import { remoteDavClients } from '../addressBooks/clients.ts';
import { davRoute } from '../addressBooks/davSlots.ts';
import { listAccounts, loadAccount } from '../calendar/store.ts';
import type { AppDeps } from '../env.ts';
import type { Api, RouteModule } from '../route.ts';
import { byId, type Ctx, calendarWritesOff, UUID_RE } from './helpers.ts';

const R = byId(tasksRoutes);

const notFound = (c: Ctx) => c.json({ error: 'Not found' }, 404);

/** Reads (lists, tasks) a user may ask of the CalDAV servers per minute. */
const READS_PER_MINUTE = 60;
/** How long the task lists an account's discovery found are trusted to resolve ids. */
const LISTS_TTL_MS = 5 * 60_000;

/** `<account uuid>.<base64url of the address>`. */
export const encodeRef = (accountId: string, url: string): string =>
  `${accountId}.${Buffer.from(url, 'utf8').toString('base64url')}`;

export function decodeRef(id: string): { accountId: string; url: string } | null {
  const dot = id.indexOf('.');
  if (dot < 0 || id.length > 4096) return null;
  const accountId = id.slice(0, dot);
  const encoded = id.slice(dot + 1);
  if (!UUID_RE.test(accountId) || !/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  const url = Buffer.from(encoded, 'base64url').toString('utf8');
  // No query, fragment or credentials: an id names a collection or an object, nothing else.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
  if (/[?#\x00-\x1f\x7f]/.test(url)) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:'))
    return null;
  return { accountId, url: parsed.href };
}

/** The list a task sits in: its address without the last segment. */
const parentOf = (url: string): string => new URL('./', url).href;

/** A collection's address with its trailing slash, the form `parentOf` gives. */
const asCollection = (url: string): string => (url.endsWith('/') ? url : `${url}/`);

/** The task lists each account's discovery found lately, per app (one API process). */
const discovered = new WeakMap<AppDeps, Map<string, { at: number; lists: Set<string> }>>();

type AccountRow = Awaited<ReturnType<typeof listAccounts>>[number];

function publicTask(accountId: string, remote: RemoteTask | (RemoteTask & { advanced: boolean })) {
  const t = remote.task;
  return {
    id: encodeRef(accountId, remote.url),
    listId: encodeRef(accountId, parentOf(remote.url)),
    etag: remote.etag,
    uid: t.uid,
    summary: t.summary,
    description: t.description,
    start: t.start,
    due: t.due,
    status: t.status,
    completed: t.completed,
    priority: t.priority,
    categories: t.categories,
    parentUid: t.parentUid,
    rrule: t.rrule,
    messageId: t.messageId,
    reminderMinutes: t.reminderMinutes,
    sortOrder: t.sortOrder,
    ...('advanced' in remote ? { advanced: remote.advanced } : {}),
  };
}

type Fields = {
  summary?: string | undefined;
  description?: string | null | undefined;
  start?: { value: string; dateOnly: boolean; tzid?: string | null | undefined } | null | undefined;
  due?: { value: string; dateOnly: boolean; tzid?: string | null | undefined } | null | undefined;
  status?: Task['status'] | undefined;
  priority?: number | null | undefined;
  categories?: string[] | undefined;
  parentUid?: string | null | undefined;
  messageId?: string | null | undefined;
  rrule?: string | null | undefined;
  reminderMinutes?: number | null | undefined;
  sortOrder?: number | null | undefined;
};

const date = (d: Fields['start']) => (d ? { value: d.value, dateOnly: d.dateOnly, tzid: d.tzid ?? null } : d);

/**
 * `base` with the fields a write sets; a field left out keeps its value. A new repeat needs a start or due
 * date to count from, and a reminder a due date to ring before: asked without, it is an error. A due date
 * removed takes the reminder with it, and the repeat too when no start is left (a field the body sets wins).
 */
function merge(base: Task, f: Fields): { input: TaskInput } | { error: string } {
  const next: TaskInput = { ...base };
  if (f.summary !== undefined) next.summary = f.summary;
  if (f.description !== undefined) next.description = f.description || null;
  if (f.start !== undefined) next.start = date(f.start) ?? null;
  if (f.due !== undefined) next.due = date(f.due) ?? null;
  if (f.priority !== undefined) next.priority = f.priority;
  if (f.categories !== undefined) next.categories = [...new Set(f.categories)];
  if (f.parentUid !== undefined) next.parentUid = f.parentUid || null;
  if (f.messageId !== undefined) next.messageId = f.messageId?.replace(/^<|>$/g, '') || null;
  if (f.status !== undefined && f.status !== base.status) {
    next.status = f.status;
    // Completed now; any other status clears the completion time.
    next.completed = null;
  }
  // A task that had no date to count from or ring before (another client's) keeps what it had.
  const wasAnchored = Boolean(base.start || base.due);
  const anchored = Boolean(next.start || next.due);
  // A date made a date-time, a floating time given a time zone (or the reverse) under a rule with an UNTIL of
  // the other kind: RFC 5545 3.3.10.
  const baseAnchor = base.start ?? base.due;
  const nextAnchor = next.start ?? next.due;
  const anchorKindChanged = Boolean(
    baseAnchor && nextAnchor && anchorKind(baseAnchor) !== anchorKind(nextAnchor),
  );
  if (f.rrule !== undefined) {
    const rule = f.rrule || null;
    const problem =
      rule && (rule !== base.rrule || anchorKindChanged) ? rruleProblem(rule, next.start ?? next.due) : null;
    if (problem) return { error: problem };
    if (rule && !anchored && (rule !== base.rrule || wasAnchored)) {
      return { error: 'A repeating task needs a start or due date' };
    }
    next.rrule = rule;
  } else if (next.rrule && !anchored && wasAnchored) next.rrule = null;
  else if (next.rrule && anchorKindChanged) {
    const problem = rruleProblem(next.rrule, nextAnchor);
    if (problem) return { error: problem };
  }
  if (f.reminderMinutes !== undefined) {
    const minutes = f.reminderMinutes;
    if (minutes !== null && !next.due && (minutes !== base.reminderMinutes || base.due)) {
      return { error: 'A reminder needs a due date' };
    }
    next.reminderMinutes = minutes;
  } else if (next.reminderMinutes !== null && !next.due && base.due) next.reminderMinutes = null;
  if (f.sortOrder !== undefined) next.sortOrder = f.sortOrder;
  return { input: next };
}

const emptyTask = (summary: string): Task => ({
  uid: '',
  summary,
  description: null,
  start: null,
  due: null,
  status: 'NEEDS-ACTION',
  completed: null,
  priority: null,
  categories: [],
  parentUid: null,
  rrule: null,
  reminderMinutes: null,
  sortOrder: null,
  messageId: null,
  messageUrl: null,
});

/** The transport's CALDAV_READ_ONLY refusal, as thrown or wrapped (as the cause) by the task client. */
export function isCaldavReadOnly(err: unknown): boolean {
  for (let e = err, depth = 0; e && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    if ((e as { code?: unknown }).code === 'caldav_read_only') return true;
  }
  return false;
}

function failed(c: Ctx, err: unknown) {
  if (err instanceof TaskConflictError) {
    return c.json(
      { error: 'This task changed on the server: reload the list and try again', code: 'conflict' },
      409,
    );
  }
  // A repeat rule (another client's) with no next date within the bounds: nothing was written.
  if (err instanceof RecurrenceRuleError) return c.json({ error: err.message }, 400);
  if (isCaldavReadOnly(err)) {
    return c.json({ error: CALDAV_READ_ONLY_TEXT, code: 'caldav_read_only' as const }, 503);
  }
  if (err instanceof TaskFormatError) return c.json({ error: err.message }, 502);
  if (err instanceof CaldavError) return c.json({ error: err.message }, 502);
  throw err;
}

export const registerTaskRoutes: RouteModule = (api: Api) => {
  const { deps } = api;
  const { db } = deps;
  const client = () => remoteDavClients(deps).tasks;
  // Every task route asks the CalDAV server: at most DAV_PER_USER at once per user.
  const route = davRoute(api);

  async function credentials(account: AccountRow): Promise<CaldavCredentials> {
    const password = decrypt(account.password, deps.calendar.encryptionKey, deps.log);
    if (password === null) throw new CaldavError('The stored password cannot be read: enter it again');
    return bindCredentials(account.server_url, {
      username: account.username,
      password,
      allowPrivate: await deps.calendar.allowPrivateHosts(),
    });
  }

  const known = (() => {
    let m = discovered.get(deps);
    if (!m) {
      m = new Map();
      discovered.set(deps, m);
    }
    return m;
  })();

  function remember(accountId: string, urls: string[]): Set<string> {
    const lists = new Set(urls.map(asCollection));
    known.set(accountId, { at: Date.now(), lists });
    return lists;
  }

  // The task lists of an account: from its last discovery if recent, else asked again (once).
  async function listsOf(account: AccountRow, fresh: boolean): Promise<Set<string>> {
    const held = known.get(account.id);
    if (!fresh && held && Date.now() - held.at < LISTS_TTL_MS) return held.lists;
    const listing = await client().discoverTaskLists(account.server_url, await credentials(account));
    return remember(
      account.id,
      listing.lists.map((l) => l.url),
    );
  }

  /**
   * The account and address of an opaque id, if the session's user owns the account and the address is one
   * of its task lists (`list`) or an object directly in one (`task`). Anything else is not found.
   */
  async function resolve(c: Ctx, id: string, kind: 'list' | 'task') {
    const ref = decodeRef(id);
    if (!ref) return null;
    const account = await loadAccount(db, c.get('userId'), ref.accountId);
    if (!account) return null;
    let origin: string;
    try {
      origin = new URL(account.server_url).origin;
    } catch {
      return null;
    }
    if (new URL(ref.url).origin !== origin) return null;
    if (kind === 'task' && ref.url.endsWith('/')) return null;
    const list = kind === 'list' ? asCollection(ref.url) : parentOf(ref.url);
    if (kind === 'task' && list === ref.url) return null;
    for (const fresh of [false, true]) {
      try {
        if ((await listsOf(account, fresh)).has(list)) return { account, url: ref.url };
      } catch {
        return null;
      }
    }
    return null;
  }

  /** 429 past READS_PER_MINUTE reads of the user, else null. */
  function limited(c: Ctx) {
    const rate = deps.mailAccounts.rateLimiter.consume(`tasks:${c.get('userId')}`, READS_PER_MINUTE, 60_000);
    if (!rate.limited) return null;
    c.header('Retry-After', String(Math.ceil(rate.resetMs / 1000)));
    return c.json({ error: 'Too many requests, try again in a minute' }, 429);
  }

  // A task, read fresh, at the version the client says it holds.
  async function current(c: Ctx, id: string, etag: string) {
    const found = await resolve(c, id, 'task');
    if (!found) return { response: notFound(c) };
    const creds = await credentials(found.account);
    const task = await client().getTask(found.url, creds);
    if (!task) return { response: notFound(c) };
    if (task.etag !== etag) {
      return {
        response: c.json(
          { error: 'This task changed on the server: reload the list and try again', code: 'conflict' },
          409,
        ),
      };
    }
    return { account: found.account, creds, task };
  }

  const listInfo = (account: AccountRow, l: TaskList) => ({
    id: encodeRef(account.id, l.url),
    accountId: account.id,
    accountName: account.name,
    name: l.name,
    color: l.color,
    readOnly: l.readOnly,
  });

  /** The list at `url` as the account's discovery lists it now (and the lists held refreshed), or null. */
  async function freshList(account: AccountRow, url: string, creds: CaldavCredentials) {
    const listing = await client().discoverTaskLists(account.server_url, creds);
    remember(
      account.id,
      listing.lists.map((l) => l.url),
    );
    return listing.lists.find((l) => asCollection(l.url) === asCollection(url)) ?? null;
  }

  const readOnlyList = (c: Ctx) =>
    c.json(
      { error: 'The CalDAV server does not let this account change this list', code: 'read_only_list' },
      409,
    );

  route(R['tasks.listLists'], async (c) => {
    const over = limited(c);
    if (over) return over;
    const accounts = await listAccounts(db, c.get('userId'));
    const lists = [];
    const errors = [];
    for (const account of accounts) {
      try {
        const listing = await client().discoverTaskLists(account.server_url, await credentials(account));
        remember(
          account.id,
          listing.lists.map((l) => l.url),
        );
        for (const l of listing.lists) lists.push(listInfo(account, l));
      } catch (err) {
        if (!(err instanceof CaldavError))
          deps.log.warn({ err, accountId: account.id }, 'tasks: listing failed');
        const error = err instanceof CaldavError ? err.message : 'Could not read the task lists';
        errors.push({ accountId: account.id, accountName: account.name, error });
      }
    }
    return c.json({ lists, errors }, 200);
  });

  route(R['tasks.createList'], async (c, { body }) => {
    // The account: the one named, else the user's only CalDAV account (INV-24: always one of theirs).
    const userId = c.get('userId');
    let account: AccountRow | null | undefined;
    if (body.accountId) {
      account = await loadAccount(db, userId, body.accountId);
      if (!account) return notFound(c);
    } else {
      const accounts = await listAccounts(db, userId);
      if (accounts.length === 0) return c.json({ error: 'Add a CalDAV account first' }, 400);
      if (accounts.length > 1) return c.json({ error: 'Choose the account of the new list' }, 400);
      account = accounts[0];
    }
    if (!account) return notFound(c);
    const off = calendarWritesOff(c);
    if (off) return off as never;
    try {
      const made = await client().createTaskList(
        account.server_url,
        { name: body.name, color: body.color ?? null },
        await credentials(account),
      );
      // Known at once, so the new list's id resolves without another discovery (a list missing from
      // what is held still asks the discovery again, in resolve).
      const held = known.get(account.id);
      if (held) held.lists.add(asCollection(made.url));
      else known.set(account.id, { at: Date.now(), lists: new Set([asCollection(made.url)]) });
      return c.json(
        {
          id: encodeRef(account.id, made.url),
          accountId: account.id,
          accountName: account.name,
          name: made.name,
          color: made.color,
          readOnly: made.readOnly,
        },
        201,
      );
    } catch (err) {
      return failed(c, err) as never;
    }
  });

  route(R['tasks.renameList'], async (c, { params, body }) => {
    const found = await resolve(c, params.id, 'list');
    if (!found) return notFound(c);
    const off = calendarWritesOff(c);
    if (off) return off as never;
    try {
      const creds = await credentials(found.account);
      const list = await freshList(found.account, found.url, creds);
      if (!list) return notFound(c);
      if (list.readOnly) return readOnlyList(c) as never;
      await client().updateTaskList(
        list.url,
        { name: body.name, ...(body.color !== undefined ? { color: body.color } : {}) },
        creds,
      );
      const renamed = await freshList(found.account, list.url, creds);
      if (!renamed) return notFound(c);
      return c.json(listInfo(found.account, renamed), 200);
    } catch (err) {
      return failed(c, err) as never;
    }
  });

  route(R['tasks.deleteList'], async (c, { params }) => {
    const found = await resolve(c, params.id, 'list');
    if (!found) return notFound(c);
    const off = calendarWritesOff(c);
    if (off) return off as never;
    try {
      const creds = await credentials(found.account);
      const list = await freshList(found.account, found.url, creds);
      if (!list) return notFound(c);
      if (list.readOnly) return readOnlyList(c) as never;
      // A collection that takes events too is a calendar: deleting it would delete its events.
      if (list.components.length !== 1 || list.components[0] !== 'VTODO') {
        return c.json(
          {
            error: 'This list is also a calendar with events: delete it from the calendar app',
            code: 'calendar_list',
          },
          409,
        ) as never;
      }
      await client().deleteTaskList(list.url, creds);
      known.get(found.account.id)?.lists.delete(asCollection(list.url));
      return c.json({ ok: true as const }, 200);
    } catch (err) {
      return failed(c, err) as never;
    }
  });

  route(R['tasks.listTasks'], async (c, { params }) => {
    const over = limited(c);
    if (over) return over;
    const found = await resolve(c, params.id, 'list');
    if (!found) return notFound(c);
    try {
      const result = await client().syncTaskList(found.url, null, await credentials(found.account));
      const tasks = result.changed
        .map((t) => publicTask(found.account.id, t))
        .sort((a, b) => a.summary.localeCompare(b.summary) || a.id.localeCompare(b.id));
      return c.json({ tasks, invalid: result.invalid.length }, 200);
    } catch (err) {
      if (err instanceof CaldavError && err.notFound) return notFound(c);
      if (err instanceof CaldavError) return c.json({ error: err.message }, 502);
      throw err;
    }
  });

  route(R['tasks.createTask'], async (c, { params, body }) => {
    const found = await resolve(c, params.id, 'list');
    if (!found) return notFound(c);
    const off = calendarWritesOff(c);
    if (off) return off as never;
    if (!body.summary) return c.json({ error: 'A task needs a title' }, 400);
    try {
      const merged = merge(emptyTask(body.summary), body);
      if ('error' in merged) return c.json({ error: merged.error }, 400);
      const saved = await client().createTask(found.url, merged.input, await credentials(found.account));
      return c.json(publicTask(found.account.id, saved), 201);
    } catch (err) {
      return failed(c, err);
    }
  });

  route(R['tasks.updateTask'], async (c, { params, body }) => {
    const off = calendarWritesOff(c);
    if (off) {
      if (!(await resolve(c, params.id, 'task'))) return notFound(c);
      return off as never;
    }
    try {
      const got = await current(c, params.id, body.etag);
      if ('response' in got) return got.response as never;
      const merged = merge(got.task.task, body);
      if ('error' in merged) return c.json({ error: merged.error }, 400);
      const saved = await client().updateTask(got.task, merged.input, got.creds);
      return c.json(publicTask(got.account.id, saved), 200);
    } catch (err) {
      return failed(c, err);
    }
  });

  route(R['tasks.completeTask'], async (c, { params, body }) => {
    const off = calendarWritesOff(c);
    if (off) {
      if (!(await resolve(c, params.id, 'task'))) return notFound(c);
      return off as never;
    }
    try {
      const got = await current(c, params.id, body.etag);
      if ('response' in got) return got.response as never;
      const saved = await client().completeTask(got.task, got.creds);
      return c.json(publicTask(got.account.id, saved) as never, 200);
    } catch (err) {
      return failed(c, err);
    }
  });

  route(R['tasks.deleteTask'], async (c, { params, query }) => {
    const off = calendarWritesOff(c);
    if (off) {
      if (!(await resolve(c, params.id, 'task'))) return notFound(c);
      return off as never;
    }
    try {
      const got = await current(c, params.id, query.etag);
      if ('response' in got) return got.response as never;
      await client().deleteTask(got.task.url, query.etag, got.creds);
      return c.json({ ok: true as const }, 200);
    } catch (err) {
      return failed(c, err);
    }
  });
};
