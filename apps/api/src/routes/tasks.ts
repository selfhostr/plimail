// /api/tasks: CalDAV task lists (V1.1, specs/api/tasks.md) on the user's CalDAV accounts. Lists and tasks are
// read live from the server; writes go back under an etag precondition. Ids are opaque: the CalDAV account
// and the address on its server. Every id is resolved through an account of the session's user, and the
// address must be on that account's server (INV-24). Contracts: packages/contract/src/api/tasks.ts.
import { bindCredentials, type CaldavCredentials, CaldavError } from '@plimail/calendar';
import { tasksRoutes } from '@plimail/contract';
import { decrypt } from '@plimail/core';
import {
  type RemoteTask,
  type Task,
  TaskConflictError,
  TaskFormatError,
  type TaskInput,
} from '@plimail/tasks';
import { remoteDavClients } from '../addressBooks/clients.ts';
import { listAccounts, loadAccount } from '../calendar/store.ts';
import type { Api, RouteModule } from '../route.ts';
import { byId, type Ctx, calendarWritesOff, UUID_RE } from './helpers.ts';

const R = byId(tasksRoutes);

const notFound = (c: Ctx) => c.json({ error: 'Not found' }, 404);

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
  try {
    return { accountId, url: new URL(url).href };
  } catch {
    return null;
  }
}

/** The list a task sits in: its address without the last segment. */
const parentOf = (url: string): string => new URL('./', url).href;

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
};

const date = (d: Fields['start']) => (d ? { value: d.value, dateOnly: d.dateOnly, tzid: d.tzid ?? null } : d);

/** `base` with the fields a write sets; a field left out keeps its value. */
function merge(base: Task, f: Fields): TaskInput {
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
  return next;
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
  messageId: null,
  messageUrl: null,
});

function failed(c: Ctx, err: unknown) {
  if (err instanceof TaskConflictError) {
    return c.json(
      { error: 'This task changed on the server: reload the list and try again', code: 'conflict' },
      409,
    );
  }
  if ((err as { code?: unknown })?.code === 'caldav_read_only') {
    return c.json({ error: (err as Error).message, code: 'caldav_read_only' as const }, 503);
  }
  if (err instanceof TaskFormatError) return c.json({ error: err.message }, 502);
  if (err instanceof CaldavError) return c.json({ error: err.message }, 502);
  throw err;
}

export const registerTaskRoutes: RouteModule = (api: Api) => {
  const { deps } = api;
  const { db } = deps;
  const client = () => remoteDavClients(deps).tasks;

  async function credentials(account: AccountRow): Promise<CaldavCredentials> {
    const password = decrypt(account.password, deps.calendar.encryptionKey, deps.log);
    if (password === null) throw new CaldavError('The stored password cannot be read: enter it again');
    return bindCredentials(account.server_url, {
      username: account.username,
      password,
      allowPrivate: await deps.calendar.allowPrivateHosts(),
    });
  }

  /** The account of an opaque id, if the session's user owns it and the address is on its server. */
  async function resolve(c: Ctx, id: string) {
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
    return { account, url: ref.url };
  }

  // A task, read fresh, at the version the client says it holds.
  async function current(c: Ctx, id: string, etag: string) {
    const found = await resolve(c, id);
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

  api.route(R['tasks.listLists'], async (c) => {
    const accounts = await listAccounts(db, c.get('userId'));
    const lists = [];
    const errors = [];
    for (const account of accounts) {
      try {
        const listing = await client().discoverTaskLists(account.server_url, await credentials(account));
        for (const l of listing.lists) {
          lists.push({
            id: encodeRef(account.id, l.url),
            accountId: account.id,
            accountName: account.name,
            name: l.name,
            color: l.color,
            readOnly: l.readOnly,
          });
        }
      } catch (err) {
        errors.push({ accountId: account.id, accountName: account.name, error: (err as Error).message });
      }
    }
    return c.json({ lists, errors }, 200);
  });

  api.route(R['tasks.listTasks'], async (c, { params }) => {
    const found = await resolve(c, params.id);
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

  api.route(R['tasks.createTask'], async (c, { params, body }) => {
    const found = await resolve(c, params.id);
    if (!found) return notFound(c);
    const off = calendarWritesOff(c);
    if (off) return off as never;
    if (!body.summary) return c.json({ error: 'A task needs a title' }, 400);
    try {
      const input = merge(emptyTask(body.summary), body);
      const saved = await client().createTask(found.url, input, await credentials(found.account));
      return c.json(publicTask(found.account.id, saved), 201);
    } catch (err) {
      return failed(c, err);
    }
  });

  api.route(R['tasks.updateTask'], async (c, { params, body }) => {
    const off = calendarWritesOff(c);
    if (off) {
      if (!(await resolve(c, params.id))) return notFound(c);
      return off as never;
    }
    try {
      const got = await current(c, params.id, body.etag);
      if ('response' in got) return got.response as never;
      const saved = await client().updateTask(got.task, merge(got.task.task, body), got.creds);
      return c.json(publicTask(got.account.id, saved), 200);
    } catch (err) {
      return failed(c, err);
    }
  });

  api.route(R['tasks.completeTask'], async (c, { params, body }) => {
    const off = calendarWritesOff(c);
    if (off) {
      if (!(await resolve(c, params.id))) return notFound(c);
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

  api.route(R['tasks.deleteTask'], async (c, { params, query }) => {
    const off = calendarWritesOff(c);
    if (off) {
      if (!(await resolve(c, params.id))) return notFound(c);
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
