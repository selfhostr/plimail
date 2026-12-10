// Optimistic change of the `labels` of a message on every cached copy of it: lists, threads, the message and
// search results. Returns the undo, which restores each touched row's previous list.
import type { QueryClient } from '@tanstack/react-query';
import { type Detail, keys, type ListPage, type ThreadResult } from '../cache.ts';

type Lists = { pages: ListPage[]; pageParams: unknown[] };
type Found = { messages: Array<{ id: string; labels?: string[] }> };

const SEARCH = ['search.messages'] as const;

export function withLabels(
  current: readonly string[] | undefined,
  change: { add?: string[]; remove?: string[] },
) {
  const next = (current ?? []).filter((id) => !change.remove?.includes(id));
  for (const id of change.add ?? []) if (!next.includes(id)) next.push(id);
  return next;
}

export function patchLabels(
  qc: QueryClient,
  ids: string[],
  change: { add?: string[]; remove?: string[] },
): () => void {
  const wanted = new Set(ids);
  const before = new Map<string, string[] | undefined>();
  const apply = <T extends { id: string; labels?: string[] | undefined }>(r: T): T => {
    if (!wanted.has(r.id)) return r;
    if (!before.has(r.id)) before.set(r.id, r.labels);
    return { ...r, labels: withLabels(r.labels, change) };
  };
  const touches = (rows: ReadonlyArray<{ id: string }>) => rows.some((r) => wanted.has(r.id));

  for (const [key, data] of qc.getQueriesData<Lists>({ queryKey: keys.lists })) {
    if (!data?.pages.some((p) => touches(p.messages))) continue;
    qc.setQueryData<Lists>(key, {
      ...data,
      pages: data.pages.map((p) => ({ ...p, messages: p.messages.map((r) => apply(r)) })) as ListPage[],
    });
  }
  for (const [key, data] of qc.getQueriesData<ThreadResult>({ queryKey: keys.threads })) {
    if (!data || !touches(data.messages)) continue;
    qc.setQueryData<ThreadResult>(key, { ...data, messages: data.messages.map((m) => apply(m)) });
  }
  for (const [key, data] of qc.getQueriesData<Found>({ queryKey: SEARCH })) {
    if (!data || !touches(data.messages)) continue;
    qc.setQueryData<Found>(key, { ...data, messages: data.messages.map((m) => apply(m)) });
  }
  for (const id of ids) qc.setQueryData<Detail>(keys.message(id), (d) => (d ? apply(d) : d));

  return () => {
    const restore = <T extends { id: string; labels?: string[] | undefined }>(r: T): T =>
      before.has(r.id) ? { ...r, labels: before.get(r.id) } : r;
    for (const [key, data] of qc.getQueriesData<Lists>({ queryKey: keys.lists })) {
      if (!data) continue;
      qc.setQueryData<Lists>(key, {
        ...data,
        pages: data.pages.map((p) => ({ ...p, messages: p.messages.map((r) => restore(r)) })) as ListPage[],
      });
    }
    for (const [key, data] of qc.getQueriesData<ThreadResult>({ queryKey: keys.threads })) {
      if (data)
        qc.setQueryData<ThreadResult>(key, { ...data, messages: data.messages.map((m) => restore(m)) });
    }
    for (const [key, data] of qc.getQueriesData<Found>({ queryKey: SEARCH })) {
      if (data) qc.setQueryData<Found>(key, { ...data, messages: data.messages.map((m) => restore(m)) });
    }
    for (const id of ids) qc.setQueryData<Detail>(keys.message(id), (d) => (d ? restore(d) : d));
  };
}
