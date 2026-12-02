// CalDAV task lists (V1.1, new: the old backend had no tasks). The routes wire @plimail/tasks on the
// user's CalDAV accounts (the calendar routes' accounts): lists and tasks are read live from the server,
// writes go back under an etag precondition. Nothing is cached locally.
import { z } from 'zod';
import { CaldavReadOnlyBody, ErrorBody, lineText, multilineText, OkBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/tasks.md';
const anchor = (id: string) => `${SPEC}#${id.toLowerCase().replace(/\./g, '')}`;

const IdParams = z.object({ id: z.string() });

/**
 * An error the front tells apart by `code`: `conflict`, `caldav_read_only`, `read_only_list` (the server
 * does not let this account change the list), `calendar_list` (the list also holds events: deleting it
 * would delete a calendar).
 */
export const TaskError = ErrorBody.extend({ code: z.string().optional() });

export const TaskStatus = z.enum(['NEEDS-ACTION', 'IN-PROCESS', 'COMPLETED', 'CANCELLED']);

/** `value` is `YYYY-MM-DD` when `dateOnly`, else `YYYY-MM-DDTHH:MM:SS` (trailing `Z` for UTC). */
export const TaskDate = z.object({
  value: z.string(),
  dateOnly: z.boolean(),
  tzid: z.string().nullable(),
});

export const TaskListInfo = z.object({
  /** Opaque: the CalDAV account and the list's address on its server. */
  id: z.string(),
  accountId: z.string(),
  accountName: z.string(),
  name: z.string(),
  color: z.string().nullable(),
  readOnly: z.boolean(),
});

export const TaskItem = z.object({
  /** Opaque: the CalDAV account and the task's address on its server. */
  id: z.string(),
  listId: z.string(),
  etag: z.string().nullable(),
  uid: z.string(),
  summary: z.string(),
  description: z.string().nullable(),
  start: TaskDate.nullable(),
  due: TaskDate.nullable(),
  status: TaskStatus,
  completed: z.string().nullable(),
  priority: z.number().int().nullable(),
  categories: z.array(z.string()),
  parentUid: z.string().nullable(),
  /** The RRULE value without its name, e.g. `FREQ=WEEKLY;INTERVAL=2;BYDAY=TH`. */
  rrule: z.string().nullable(),
  messageId: z.string().nullable(),
  /** A reminder this many minutes before `due` (a VALARM with TRIGGER;RELATED=END). */
  reminderMinutes: z.number().int().nonnegative().nullable(),
  /** The manual order among the tasks of a list (X-APPLE-SORT-ORDER), smaller first. */
  sortOrder: z.number().int().nullable(),
});

const DateInput = z.object({
  value: z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}Z?)?$/),
  dateOnly: z.boolean(),
  tzid: lineText(100).nullable().optional(),
});

/** The fields a write sets. On an update a field left out keeps the task's value. */
export const TaskInputBody = z.object({
  summary: lineText(1000).pipe(z.string().min(1)).optional(),
  description: multilineText(20_000).nullable().optional(),
  start: DateInput.nullable().optional(),
  due: DateInput.nullable().optional(),
  status: TaskStatus.optional(),
  priority: z.number().int().min(1).max(9).nullable().optional(),
  categories: z
    .array(lineText(100).pipe(z.string().min(1)))
    .max(50)
    .optional(),
  parentUid: lineText(500).nullable().optional(),
  messageId: lineText(998).nullable().optional(),
  /** An RRULE value (`FREQ=DAILY|WEEKLY|MONTHLY|YEARLY;...`); null stops the repeat. Needs a start or due date. */
  rrule: lineText(500).nullable().optional(),
  /** Minutes before `due`, 0 to 525600 (a year); null removes the reminder. Needs a due date. */
  reminderMinutes: z.number().int().min(0).max(525_600).nullable().optional(),
  /** Any safe integer; null removes the manual order. */
  sortOrder: z.number().int().nullable().optional(),
});

/** `POST /api/tasks/lists`. `accountId` may be left out when the user has exactly one CalDAV account. */
export const TaskListCreateBody = z.object({
  accountId: z.uuid().optional(),
  name: lineText(100).pipe(z.string().min(1)),
  /** `#RRGGBB`, sent as the Apple `calendar-color`. */
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullable()
    .optional(),
});

/** `PUT /api/tasks/lists/:id`: the new display name and, optionally, the color (null removes it). */
export const TaskListRenameBody = z.object({
  name: lineText(100).pipe(z.string().min(1)),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullable()
    .optional(),
});

/** `POST /api/tasks/lists`. `accountId` may be left out when the user has exactly one CalDAV account. */
export const TaskListCreateBody = z.object({
  accountId: z.uuid().optional(),
  name: lineText(100).pipe(z.string().min(1)),
  /** `#RRGGBB`, sent as the Apple `calendar-color`. */
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullable()
    .optional(),
});

const NotFound = ErrorBody;
const writeErrors = {
  400: TaskError,
  401: ErrorBody,
  404: NotFound,
  409: TaskError,
  502: ErrorBody,
  503: CaldavReadOnlyBody,
} as const;

export const tasksRoutes = defineRoutes([
  {
    id: 'tasks.listLists',
    method: 'GET',
    path: '/api/tasks/lists',
    auth: 'session',
    responses: {
      200: z.object({
        lists: z.array(TaskListInfo),
        errors: z.array(z.object({ accountId: z.string(), accountName: z.string(), error: z.string() })),
      }),
      401: ErrorBody,
      429: ErrorBody,
    },
    spec: anchor('tasks.listLists'),
  },
  {
    id: 'tasks.createList',
    method: 'POST',
    path: '/api/tasks/lists',
    auth: 'session',
    body: TaskListCreateBody,
    responses: {
      201: TaskListInfo,
      400: ErrorBody,
      401: ErrorBody,
      404: NotFound,
      502: ErrorBody,
      503: CaldavReadOnlyBody,
    },
    spec: anchor('tasks.createList'),
  },
  {
    id: 'tasks.renameList',
    method: 'PUT',
    path: '/api/tasks/lists/:id',
    auth: 'session',
    params: IdParams,
    body: TaskListRenameBody,
    responses: {
      200: TaskListInfo,
      400: ErrorBody,
      401: ErrorBody,
      404: NotFound,
      409: TaskError,
      502: ErrorBody,
      503: CaldavReadOnlyBody,
    },
    spec: anchor('tasks.renameList'),
  },
  {
    id: 'tasks.deleteList',
    method: 'DELETE',
    path: '/api/tasks/lists/:id',
    auth: 'session',
    params: IdParams,
    responses: {
      200: OkBody,
      401: ErrorBody,
      404: NotFound,
      409: TaskError,
      502: ErrorBody,
      503: CaldavReadOnlyBody,
    },
    spec: anchor('tasks.deleteList'),
  },
  {
    id: 'tasks.listTasks',
    method: 'GET',
    path: '/api/tasks/lists/:id/tasks',
    auth: 'session',
    params: IdParams,
    responses: {
      200: z.object({ tasks: z.array(TaskItem), invalid: z.number().int() }),
      401: ErrorBody,
      404: NotFound,
      429: ErrorBody,
      502: ErrorBody,
    },
    spec: anchor('tasks.listTasks'),
  },
  {
    id: 'tasks.createTask',
    method: 'POST',
    path: '/api/tasks/lists/:id/tasks',
    auth: 'session',
    params: IdParams,
    body: TaskInputBody,
    responses: { 201: TaskItem, ...writeErrors },
    spec: anchor('tasks.createTask'),
  },
  {
    id: 'tasks.updateTask',
    method: 'PUT',
    path: '/api/tasks/items/:id',
    auth: 'session',
    params: IdParams,
    body: TaskInputBody.extend({ etag: lineText(1000) }),
    responses: { 200: TaskItem, ...writeErrors },
    spec: anchor('tasks.updateTask'),
  },
  {
    id: 'tasks.completeTask',
    method: 'POST',
    path: '/api/tasks/items/:id/complete',
    auth: 'session',
    params: IdParams,
    body: z.object({ etag: z.string() }),
    responses: { 200: TaskItem.extend({ advanced: z.boolean() }), ...writeErrors },
    spec: anchor('tasks.completeTask'),
  },
  {
    id: 'tasks.deleteTask',
    method: 'DELETE',
    path: '/api/tasks/items/:id',
    auth: 'session',
    params: IdParams,
    query: z.object({ etag: z.string() }),
    responses: { 200: OkBody, ...writeErrors },
    spec: anchor('tasks.deleteTask'),
  },
]);
