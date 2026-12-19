// Optimistic changes of fields the flag helpers of `cache.ts` do not know (category, pinned, muted), on every
// cached copy of a message. Each returns its undo, which puts back only the fields it changed.
import type { QueryClient } from '@tanstack/react-query';
import { type Detail, keys, type ListPage, type ThreadResult } from '../cache.ts';

export type Extra = { category?: string | null; is_pinned?: boolean; is_muted?: boolean };

type Lists = { pages: ListPage[]; pageParams: unknown[] };

function pick<K extends keyof Extra>(row: object, fields: K[]): Pick<Extra, K> {
  const out: Record<string, unknown> = {};
  for (const f of fields) out[f] = (row as Record<string, unknown>)[f];
  return out as Pick<Extra, K>;
}

/**
 * Sets `patch` on the message `id`, or on every message whose `thread_id` is `threadId` (mute). Returns the
 * undo, which restores each touched row's previous value of the same fields.
 */
export function patchExtra(
  qc: QueryClient,
  match: { id: string } | { threadId: string },
  patch: Extra,
): () => void {
  const fields = Object.keys(patch) as (keyof Extra)[];
  // A row of a conversation list names its thread in `conversation`.
  const hit = (r: { id: string; thread_id?: unknown; conversation?: { thread_id: string } | undefined }) =>
    'id' in match
      ? r.id === match.id
      : r.thread_id === match.threadId || r.conversation?.thread_id === match.threadId;
  const before = new Map<string, Extra>();
  const apply = <T extends { id: string }>(r: T): T => {
    if (!before.has(r.id)) before.set(r.id, pick(r, fields));
    return { ...r, ...patch };
  };

  for (const [key, data] of qc.getQueriesData<Lists>({ queryKey: keys.lists })) {
    if (!data?.pages.some((p) => p.messages.some((r) => hit(r)))) continue;
    qc.setQueryData<Lists>(key, {
      ...data,
      pages: data.pages.map((p) => ({
        ...p,
        messages: p.messages.map((r) => (hit(r) ? apply(r) : r)),
      })) as ListPage[],
    });
  }
  for (const [key, data] of qc.getQueriesData<ThreadResult>({ queryKey: keys.threads })) {
    if (!data?.messages.some((m) => hit(m))) continue;
    qc.setQueryData<ThreadResult>(key, {
      ...data,
      messages: data.messages.map((m) => (hit(m) ? apply(m) : m)),
    });
  }
  if ('id' in match) {
    qc.setQueryData<Detail>(keys.message(match.id), (d) => (d ? apply(d) : d));
  }

  return () => {
    const restore = <T extends { id: string }>(r: T): T => {
      const was = before.get(r.id);
      return was ? { ...r, ...was } : r;
    };
    for (const [key, data] of qc.getQueriesData<Lists>({ queryKey: keys.lists })) {
      if (!data) continue;
      qc.setQueryData<Lists>(key, {
        ...data,
        pages: data.pages.map((p) => ({ ...p, messages: p.messages.map(restore) })) as ListPage[],
      });
    }
    for (const [key, data] of qc.getQueriesData<ThreadResult>({ queryKey: keys.threads })) {
      if (!data) continue;
      qc.setQueryData<ThreadResult>(key, { ...data, messages: data.messages.map(restore) });
    }
    for (const id of before.keys()) qc.setQueryData<Detail>(keys.message(id), (d) => (d ? restore(d) : d));
  };
}

/** Whether a list row or message carries the extra flag the server will send (absent until it does). */
export function flag(row: object, name: 'is_pinned' | 'is_muted'): boolean {
  return (row as Record<string, unknown>)[name] === true;
}
