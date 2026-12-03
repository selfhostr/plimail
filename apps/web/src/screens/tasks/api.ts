// Queries and mutations of the Tasks screen. Tasks are read live from CalDAV (nothing is cached by the API),
// so the query cache is the only copy the screen has: completing a task updates it first and puts it back if
// the server refuses.
import { ApiError } from '@plimail/client';
import { type QueryClient, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, useSyncExternalStore } from 'react';
import { api } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { messageByMessageId, type Task, type TaskList, taskRoutes } from './contract.ts';
import { pushToast } from './toasts.ts';

export type TasksData = { tasks: Task[]; invalid: number };

export const listsKey = ['tasks.listLists'] as const;
export const tasksKey = (listId: string) => ['tasks.listTasks', { id: listId }] as const;

export function useTaskLists() {
  return useQuery({
    queryKey: listsKey,
    queryFn: ({ signal }) => api.call(taskRoutes.listLists, {}, { signal }),
  });
}

/** Every task of every list. A list that fails to load is reported, not hidden. */
export function useAllTasks() {
  const lists = useTaskLists();
  const hidden = useHiddenTasks();
  const results = useQueries({
    queries: (lists.data?.lists ?? []).map((list) => ({
      queryKey: tasksKey(list.id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.call(taskRoutes.listTasks, { params: { id: list.id } }, { signal }),
    })),
  });
  return {
    lists,
    tasks: results.flatMap((r) => r.data?.tasks ?? []).filter((x) => !hidden.has(x.id)),
    isPending: lists.isPending || results.some((r) => r.isPending),
    failedLists: results.flatMap((r, i) => {
      const list = lists.data?.lists[i];
      return r.isError && list ? [list] : [];
    }),
    refetch: () => {
      void lists.refetch();
      for (const r of results) void r.refetch();
    },
  };
}

/** The subject of the mail a task points at. `null` while unknown: the chip then says "Mail d'origine". */
export function useOriginMail(messageId: string | null) {
  return useQuery({
    queryKey: ['mail.messageByMessageId', { messageId }],
    enabled: messageId !== null,
    retry: false,
    staleTime: 5 * 60_000,
    queryFn: ({ signal }) =>
      api.call(messageByMessageId, { query: { messageId: messageId ?? '' } }, { signal }),
  });
}

// Tasks that were deleted and can still be taken back: hidden from every list until the delete is sent.
let hiddenIds: ReadonlySet<string> = new Set();
const hiddenListeners = new Set<() => void>();
function setHidden(next: Set<string>) {
  hiddenIds = next;
  for (const l of hiddenListeners) l();
}
/** Tests: forget the deleted tasks that were waiting for their notice to go. */
export function clearPendingDeletes() {
  setHidden(new Set());
}

function useHiddenTasks(): ReadonlySet<string> {
  return useSyncExternalStore(
    (cb) => {
      hiddenListeners.add(cb);
      return () => hiddenListeners.delete(cb);
    },
    () => hiddenIds,
  );
}

type DueInput = { value: string; dateOnly: boolean; tzid?: string | null };

/** The fields of a task the screen can change; a field left out keeps its value. */
export type TaskPatch = {
  summary?: string;
  description?: string | null;
  due?: DueInput | null;
  status?: Task['status'];
  priority?: number | null;
  rrule?: string | null;
  reminderMinutes?: number | null;
  sortOrder?: number | null;
  parentUid?: string | null;
};

const asCached = (patch: TaskPatch): Partial<Task> => {
  const { due, ...rest } = patch;
  return due === undefined ? rest : { ...rest, due: due && { ...due, tzid: due.tzid ?? null } };
};

function patchTask(qc: QueryClient, task: Task, patch: Partial<Task>) {
  qc.setQueryData<TasksData>(tasksKey(task.listId), (data) =>
    data ? { ...data, tasks: data.tasks.map((x) => (x.id === task.id ? { ...x, ...patch } : x)) } : data,
  );
}

function findTask(qc: QueryClient, id: string): Task | undefined {
  for (const [, data] of qc.getQueriesData<TasksData>({ queryKey: ['tasks.listTasks'] })) {
    const found = data?.tasks.find((x) => x.id === id);
    if (found) return found;
  }
  return undefined;
}

/** What the screen says when a write is refused, from the server's reason. */
function writeError(err: unknown, fallback: string): string {
  if (!(err instanceof ApiError)) return fallback;
  if (err.code === 'conflict') return t.tasksScreen.conflictError;
  const known = t.tasksScreen.ruleErrors.find(([pattern]) => err.message.startsWith(pattern));
  return known ? known[1] : fallback;
}

/** The delay before a deleted task is really deleted, which is how long « Annuler » works. */
export type NewTask = {
  listId: string;
  summary: string;
  due: Task['due'];
  rrule?: string | null;
  parentUid?: string | null;
};

export function useTaskWrites() {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  // The second tap on a check during the call must not send a second request.
  const inFlight = useRef(new Set<string>());
  // Edits of one task go one after the other, each with the etag the one before left.
  const queues = useRef(new Map<string, Promise<unknown>>());

  const settle = (listId: string) => qc.invalidateQueries({ queryKey: tasksKey(listId) });

  /** Changes fields of a task: at once on screen, then on the server; put back if the server refuses. */
  function update(task: Task, patch: TaskPatch): Promise<Task | null> {
    setError(null);
    const cached = findTask(qc, task.id) ?? task;
    const before: Record<string, unknown> = {};
    for (const key of Object.keys(patch)) before[key] = cached[key as keyof Task];
    patchTask(qc, task, asCached(patch));
    const run = async (): Promise<Task | null> => {
      const latest = findTask(qc, task.id) ?? task;
      try {
        const saved = await api.call(taskRoutes.updateTask, {
          params: { id: task.id },
          body: { etag: latest.etag ?? '', ...patch },
        });
        // Only the etag: a later edit may already be on screen, and the reload that follows has the rest.
        patchTask(qc, task, { etag: saved.etag });
        return saved;
      } catch (err) {
        patchTask(qc, task, before as Partial<Task>);
        setError(writeError(err, t.tasksScreen.updateError));
        return null;
      }
    };
    const tail = (queues.current.get(task.id) ?? Promise.resolve()).then(run);
    const mine = tail.catch(() => null);
    queues.current.set(task.id, mine);
    void mine.then(() => {
      if (queues.current.get(task.id) !== mine) return;
      queues.current.delete(task.id);
      void settle(task.listId);
    });
    return tail;
  }

  /** Puts a task back as it was before it was completed or reopened. */
  function restore(before: Task, advanced: boolean) {
    const fresh = findTask(qc, before.id) ?? before;
    void update(fresh, {
      status: before.status,
      ...(advanced && before.due ? { due: before.due } : {}),
    });
  }

  async function complete(task: Task, announce = true) {
    if (inFlight.current.has(task.id)) return;
    inFlight.current.add(task.id);
    setError(null);
    await qc.cancelQueries({ queryKey: tasksKey(task.listId) });
    const previous = qc.getQueryData<TasksData>(tasksKey(task.listId));
    patchTask(qc, task, { status: 'COMPLETED', completed: new Date().toISOString() });
    try {
      const { advanced, ...saved } = await api.call(taskRoutes.completeTask, {
        params: { id: task.id },
        body: { etag: (findTask(qc, task.id) ?? task).etag ?? '' },
      });
      patchTask(qc, task, saved);
      if (announce) {
        pushToast({
          message: advanced ? t.tasksScreen.repeated(task.summary) : t.tasksScreen.completed(task.summary),
          undoLabel: t.tasksScreen.undo,
          undo: () => restore(task, advanced),
        });
      }
    } catch (err) {
      if (previous) qc.setQueryData(tasksKey(task.listId), previous);
      setError(writeError(err, t.tasksScreen.completeError));
    } finally {
      inFlight.current.delete(task.id);
      void settle(task.listId);
    }
  }

  async function reopen(task: Task, announce = true) {
    const saved = await update(task, { status: 'NEEDS-ACTION' });
    patchTask(qc, task, { completed: null });
    if (saved && announce) {
      pushToast({
        message: t.tasksScreen.reopened(task.summary),
        undoLabel: t.tasksScreen.undo,
        undo: () => void complete(findTask(qc, task.id) ?? saved, false),
      });
    }
  }

  async function create(input: NewTask): Promise<Task> {
    setError(null);
    try {
      return await api.call(taskRoutes.createTask, {
        params: { id: input.listId },
        body: {
          summary: input.summary,
          ...(input.due ? { due: input.due } : {}),
          ...(input.rrule ? { rrule: input.rrule } : {}),
          ...(input.parentUid ? { parentUid: input.parentUid } : {}),
        },
      });
    } catch (err) {
      setError(writeError(err, t.tasksScreen.addError));
      throw err;
    } finally {
      void settle(input.listId);
    }
  }

  /**
   * Deletes a task (and its subtasks). They disappear at once and are really deleted when the notice goes
   * away; « Annuler » before that brings them back untouched.
   */
  function remove(task: Task, subtasks: readonly Task[] = []) {
    const all = [task, ...subtasks];
    setHidden(new Set([...hiddenIds, ...all.map((x) => x.id)]));
    const show = () => setHidden(new Set([...hiddenIds].filter((id) => !all.some((x) => x.id === id))));
    pushToast({
      message: t.tasksScreen.deleted(task.summary),
      undoLabel: t.tasksScreen.undo,
      undo: show,
      commit: () => {
        void (async () => {
          for (const x of all) {
            try {
              await api.call(taskRoutes.deleteTask, { params: { id: x.id }, query: { etag: x.etag ?? '' } });
            } catch (err) {
              setError(writeError(err, t.tasksScreen.deleteError));
            }
          }
          await settle(task.listId);
          show();
        })();
      },
    });
  }

  return {
    error,
    clearError: () => setError(null),
    complete: (task: Task) => void complete(task),
    reopen: (task: Task) => void reopen(task),
    follow: (task: Task) => void update(task, { priority: task.priority === 1 ? null : 1 }),
    update,
    create,
    remove,
  };
}

/** Why a list write failed, in words: a server without the route says so. */
function listError(err: unknown, fallback: string): string {
  if (err instanceof ApiError && (err.status === 404 || err.status === 405))
    return t.tasksScreen.listUnavailable;
  if (err instanceof ApiError && err.status === 503) return t.tasksScreen.listReadOnly;
  return fallback;
}

export function useListWrites() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: listsKey });

  const create = useMutation({
    mutationFn: (input: { name: string; accountId?: string }) =>
      api.call(taskRoutes.createList, { body: input }),
    onSuccess: refresh,
  });
  const rename = useMutation({
    mutationFn: (input: { list: TaskList; name: string }) =>
      api.call(taskRoutes.renameList, { params: { id: input.list.id }, body: { name: input.name } }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (list: TaskList) => api.call(taskRoutes.deleteList, { params: { id: list.id } }),
    onSuccess: (_data, list) => {
      qc.removeQueries({ queryKey: tasksKey(list.id) });
      return refresh();
    },
  });
  return { create, rename, remove, errorOf: listError };
}
