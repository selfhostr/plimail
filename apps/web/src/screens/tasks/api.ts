// Queries and mutations of the Tasks screen. Tasks are read live from CalDAV (nothing is cached by the API),
// so the query cache is the only copy the screen has: completing a task updates it first and puts it back if
// the server refuses.
import { ApiError } from '@plimail/client';
import { type QueryClient, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { messageByMessageId, type Task, taskRoutes } from './contract.ts';

type TasksData = { tasks: Task[]; invalid: number };

const listsKey = ['tasks.listLists'] as const;
const tasksKey = (listId: string) => ['tasks.listTasks', { id: listId }] as const;

export function useTaskLists() {
  return useQuery({
    queryKey: listsKey,
    queryFn: ({ signal }) => api.call(taskRoutes.listLists, {}, { signal }),
  });
}

/** Every task of every list. A list that fails to load is reported, not hidden. */
export function useAllTasks() {
  const lists = useTaskLists();
  const results = useQueries({
    queries: (lists.data?.lists ?? []).map((list) => ({
      queryKey: tasksKey(list.id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.call(taskRoutes.listTasks, { params: { id: list.id } }, { signal }),
    })),
  });
  return {
    lists,
    tasks: results.flatMap((r) => r.data?.tasks ?? []),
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

function patchTask(qc: QueryClient, task: Task, patch: Partial<Task>) {
  qc.setQueryData<TasksData>(tasksKey(task.listId), (data) =>
    data ? { ...data, tasks: data.tasks.map((x) => (x.id === task.id ? { ...x, ...patch } : x)) } : data,
  );
}

/** Message shown when a write fails: the server's conflict is told apart from any other refusal. */
function writeError(err: unknown, fallback: string): string {
  return err instanceof ApiError && err.code === 'conflict' ? t.tasksScreen.conflictError : fallback;
}

export function useTaskWrites() {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  // The etag a task had when the user acted, so a second tap during the call cannot send a stale one.
  const inFlight = useRef(new Set<string>());

  const settle = (task: Task) => qc.invalidateQueries({ queryKey: tasksKey(task.listId) });

  const complete = useMutation({
    mutationFn: (task: Task) =>
      api.call(taskRoutes.completeTask, { params: { id: task.id }, body: { etag: task.etag ?? '' } }),
    onMutate: async (task) => {
      setError(null);
      await qc.cancelQueries({ queryKey: tasksKey(task.listId) });
      const previous = qc.getQueryData<TasksData>(tasksKey(task.listId));
      patchTask(qc, task, { status: 'COMPLETED', completed: new Date().toISOString() });
      return { previous };
    },
    onError: (err, task, ctx) => {
      if (ctx?.previous) qc.setQueryData(tasksKey(task.listId), ctx.previous);
      setError(writeError(err, t.tasksScreen.completeError));
    },
    onSettled: (_data, _err, task) => settle(task),
  });

  const reopen = useMutation({
    mutationFn: (task: Task) =>
      api.call(taskRoutes.updateTask, {
        params: { id: task.id },
        body: { etag: task.etag ?? '', status: 'NEEDS-ACTION' },
      }),
    onMutate: async (task) => {
      setError(null);
      await qc.cancelQueries({ queryKey: tasksKey(task.listId) });
      const previous = qc.getQueryData<TasksData>(tasksKey(task.listId));
      patchTask(qc, task, { status: 'NEEDS-ACTION', completed: null });
      return { previous };
    },
    onError: (err, task, ctx) => {
      if (ctx?.previous) qc.setQueryData(tasksKey(task.listId), ctx.previous);
      setError(writeError(err, t.tasksScreen.updateError));
    },
    onSettled: (_data, _err, task) => settle(task),
  });

  const follow = useMutation({
    mutationFn: (task: Task) =>
      api.call(taskRoutes.updateTask, {
        params: { id: task.id },
        body: { etag: task.etag ?? '', priority: task.priority === 1 ? null : 1 },
      }),
    onMutate: async (task) => {
      setError(null);
      await qc.cancelQueries({ queryKey: tasksKey(task.listId) });
      const previous = qc.getQueryData<TasksData>(tasksKey(task.listId));
      patchTask(qc, task, { priority: task.priority === 1 ? null : 1 });
      return { previous };
    },
    onError: (err, task, ctx) => {
      if (ctx?.previous) qc.setQueryData(tasksKey(task.listId), ctx.previous);
      setError(writeError(err, t.tasksScreen.updateError));
    },
    onSettled: (_data, _err, task) => settle(task),
  });

  const create = useMutation({
    mutationFn: (input: { listId: string; summary: string; due: Task['due'] }) =>
      api.call(taskRoutes.createTask, {
        params: { id: input.listId },
        body: { summary: input.summary, ...(input.due ? { due: input.due } : {}) },
      }),
    onMutate: () => setError(null),
    onError: (err) => setError(writeError(err, t.tasksScreen.addError)),
    onSettled: (_data, _err, input) => qc.invalidateQueries({ queryKey: tasksKey(input.listId) }),
  });

  return {
    error,
    clearError: () => setError(null),
    complete: (task: Task) => {
      if (inFlight.current.has(task.id)) return;
      inFlight.current.add(task.id);
      complete.mutate(task, { onSettled: () => inFlight.current.delete(task.id) });
    },
    reopen: (task: Task) => reopen.mutate(task),
    follow: (task: Task) => follow.mutate(task),
    create: (input: { listId: string; summary: string; due: Task['due'] }) => create.mutateAsync(input),
  };
}
