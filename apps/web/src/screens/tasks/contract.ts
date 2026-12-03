// The `/api/tasks` routes of PR #196 (`rox/api-carddav-tasks`, `packages/contract/src/api/tasks.ts`), copied
// here because they are not in the contract of this branch yet. The shapes are the ones of that file.
// When #196 lands, delete this file and take `TaskItem`, `TaskListInfo` and the route objects from
// `@plimail/contract` / `route()`: only the imports of `api.ts` and the mocks change.
//
// Added here until they are in the contract (requested on issue #49): `tasks.createList` (#235), `tasks.deleteTask`
// (#196), `tasks.renameList` and `tasks.deleteList`, and three fields a task needs for the detail panel:
// `rrule` (writable), `reminderMinutes` and `sortOrder`. A server that does not know them leaves them out of
// its answers (they read as `null`) and ignores them in a body.
//
// `mail.messageByMessageId` is in #232, not in this branch: it is the lookup the task's mail chip needs (a task only
// carries a Message-ID) and is requested from Theroxat on issue #49.
import { defineRoutes } from '@plimail/contract';
import { z } from 'zod';

const ErrorBody = z.object({ error: z.string() });
const TaskError = ErrorBody.extend({ code: z.string().optional() });
const IdParams = z.object({ id: z.string() });

export const TaskStatus = z.enum(['NEEDS-ACTION', 'IN-PROCESS', 'COMPLETED', 'CANCELLED']);

export const TaskDate = z.object({
  value: z.string(),
  dateOnly: z.boolean(),
  tzid: z.string().nullable(),
});

export const TaskListInfo = z.object({
  id: z.string(),
  accountId: z.string(),
  accountName: z.string(),
  name: z.string(),
  color: z.string().nullable(),
  readOnly: z.boolean(),
});

export const TaskItem = z.object({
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
  rrule: z.string().nullable(),
  messageId: z.string().nullable(),
  /** A reminder this many minutes before `due` (a VALARM). */
  reminderMinutes: z.number().int().nonnegative().nullable().default(null),
  /** Where the task sits among its neighbours (X-APPLE-SORT-ORDER). */
  sortOrder: z.number().int().nullable().default(null),
});

const DateInput = z.object({
  value: z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}Z?)?$/),
  dateOnly: z.boolean(),
  tzid: z.string().nullable().optional(),
});

export const TaskInputBody = z.object({
  summary: z.string().min(1).optional(),
  description: z.string().nullable().optional(),
  start: DateInput.nullable().optional(),
  due: DateInput.nullable().optional(),
  status: TaskStatus.optional(),
  priority: z.number().int().min(1).max(9).nullable().optional(),
  categories: z.array(z.string()).optional(),
  parentUid: z.string().nullable().optional(),
  messageId: z.string().nullable().optional(),
  rrule: z.string().nullable().optional(),
  reminderMinutes: z.number().int().nonnegative().nullable().optional(),
  sortOrder: z.number().int().nullable().optional(),
});

export const TaskListCreateBody = z.object({
  accountId: z.string().optional(),
  name: z.string().min(1).max(100),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullable()
    .optional(),
});

const writeErrors = {
  400: TaskError,
  401: ErrorBody,
  404: ErrorBody,
  409: TaskError,
  502: ErrorBody,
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
    spec: 'specs/api/tasks.md#taskslistlists',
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
      404: ErrorBody,
      429: ErrorBody,
      502: ErrorBody,
    },
    spec: 'specs/api/tasks.md#taskslisttasks',
  },
  {
    id: 'tasks.createTask',
    method: 'POST',
    path: '/api/tasks/lists/:id/tasks',
    auth: 'session',
    params: IdParams,
    body: TaskInputBody,
    responses: { 201: TaskItem, ...writeErrors },
    spec: 'specs/api/tasks.md#taskscreatetask',
  },
  {
    id: 'tasks.updateTask',
    method: 'PUT',
    path: '/api/tasks/items/:id',
    auth: 'session',
    params: IdParams,
    body: TaskInputBody.extend({ etag: z.string() }),
    responses: { 200: TaskItem, ...writeErrors },
    spec: 'specs/api/tasks.md#tasksupdatetask',
  },
  {
    id: 'tasks.completeTask',
    method: 'POST',
    path: '/api/tasks/items/:id/complete',
    auth: 'session',
    params: IdParams,
    body: z.object({ etag: z.string() }),
    responses: { 200: TaskItem.extend({ advanced: z.boolean() }), ...writeErrors },
    spec: 'specs/api/tasks.md#taskscompletetask',
  },
] as const);

const [listLists, listTasks, createTask, updateTask, completeTask] = tasksRoutes;

/** `POST /api/tasks/lists` of #235. */
const createList = {
  id: 'tasks.createList',
  method: 'POST',
  path: '/api/tasks/lists',
  auth: 'session',
  body: TaskListCreateBody,
  responses: { 201: TaskListInfo, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody, 502: ErrorBody },
  spec: 'specs/api/tasks.md#taskscreatelist',
} as const;

/** `DELETE /api/tasks/items/:id?etag=` of #196. */
const deleteTask = {
  id: 'tasks.deleteTask',
  method: 'DELETE',
  path: '/api/tasks/items/:id',
  auth: 'session',
  params: IdParams,
  query: z.object({ etag: z.string() }),
  responses: { 200: z.object({ ok: z.literal(true) }), ...writeErrors },
  spec: 'specs/api/tasks.md#tasksdeletetask',
} as const;

/** Requested on #49: `PUT /api/tasks/lists/:id { name }` renames a list (MKCALENDAR's PROPPATCH). */
const renameList = {
  id: 'tasks.renameList',
  method: 'PUT',
  path: '/api/tasks/lists/:id',
  auth: 'session',
  params: IdParams,
  body: z.object({ name: z.string().min(1).max(100) }),
  responses: { 200: TaskListInfo, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody, 502: ErrorBody },
  spec: 'specs/api/tasks.md#tasksrenamelist',
} as const;

/** Requested on #49: `DELETE /api/tasks/lists/:id` removes the list and every task in it. */
const deleteList = {
  id: 'tasks.deleteList',
  method: 'DELETE',
  path: '/api/tasks/lists/:id',
  auth: 'session',
  params: IdParams,
  responses: { 200: z.object({ ok: z.literal(true) }), 401: ErrorBody, 404: ErrorBody, 502: ErrorBody },
  spec: 'specs/api/tasks.md#tasksdeletelist',
} as const;

export const taskRoutes = {
  listLists,
  listTasks,
  createTask,
  updateTask,
  completeTask,
  createList,
  deleteTask,
  renameList,
  deleteList,
} as const;

/** Requested on #49: the mail a task points at, found by its Message-ID (404 when it is not synced). */
export const messageByMessageId = {
  id: 'mail.messageByMessageId',
  method: 'GET',
  path: '/api/mail/messages/by-message-id',
  auth: 'session',
  query: z.object({ messageId: z.string() }),
  responses: {
    200: z.object({
      id: z.string(),
      accountId: z.string(),
      folder: z.string(),
      subject: z.string().nullable(),
    }),
    401: ErrorBody,
    404: ErrorBody,
  },
  spec: 'specs/api/mail-read.md#mailmessagebymessageid',
} as const;

export type Task = z.output<typeof TaskItem>;
export type TaskList = z.output<typeof TaskListInfo>;
