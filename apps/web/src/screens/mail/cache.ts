// Optimistic changes to the cached message lists, threads and messages. Each change returns its undo, which
// puts back only what it changed (not a snapshot of the whole cache), so two actions in flight do not undo
// each other. The server's answer then replaces everything through invalidation.
import type { CallResult, RouteById } from '@plimail/client';
import type { InfiniteData, QueryClient, QueryKey } from '@tanstack/react-query';
import { bodyKey } from '../../app/bodyRequest.ts';

export type ListPage = CallResult<RouteById<'mail.listMessages'>>;
export type Row = ListPage['messages'][number];
export type ThreadResult = CallResult<RouteById<'mail.getThread'>>;
export type ThreadMsg = ThreadResult['messages'][number];
export type Detail = CallResult<RouteById<'mail.getMessage'>>;

export type Flags = { is_read?: boolean; is_starred?: boolean };

export const keys = {
  lists: ['mail.listMessages'] as const,
  threads: ['mail.getThread'] as const,
  message: (id: string) => ['mail.getMessage', { id }] as const,
  body: bodyKey,
};

type Lists = InfiniteData<ListPage, number>;

function isThreadRow(row: Row): row is Extract<Row, { message_count: number }> {
  return 'message_count' in row;
}

/** Whether a row shows as unread: any unread message for a thread, its own flag otherwise. */
export function rowUnread(row: Row): boolean {
  return isThreadRow(row) ? row.unread_count > 0 : !row.is_read;
}

export function rowCount(row: Row): number {
  return isThreadRow(row) ? row.message_count : 1;
}

function withFlags<T extends Row>(row: T, flags: Flags): T {
  const next = { ...row, ...flags };
  if (isThreadRow(row) && flags.is_read !== undefined && flags.is_read !== row.is_read) {
    const unread = row.unread_count + (flags.is_read ? -1 : 1);
    (next as typeof row).unread_count = Math.max(0, unread);
  }
  return next;
}

function listEntries(qc: QueryClient) {
  return qc.getQueriesData<Lists>({ queryKey: keys.lists });
}

/** The flags of a message as the cache knows them, from any list, thread or message entry. */
export function currentFlags(qc: QueryClient, id: string): Required<Flags> | undefined {
  const detail = qc.getQueryData<Detail>(keys.message(id));
  if (detail) return { is_read: detail.is_read, is_starred: detail.is_starred };
  for (const [, data] of listEntries(qc)) {
    for (const page of data?.pages ?? []) {
      const row = page.messages.find((r) => r.id === id);
      if (row) return { is_read: row.is_read, is_starred: row.is_starred };
    }
  }
  for (const [, data] of qc.getQueriesData<ThreadResult>({ queryKey: keys.threads })) {
    const msg = data?.messages.find((m) => m.id === id);
    if (msg) return { is_read: msg.is_read, is_starred: msg.is_starred };
  }
  return undefined;
}

/** Sets flags on every cached copy of the message. Returns the undo. */
export function patchFlags(qc: QueryClient, id: string, flags: Flags): () => void {
  const before = currentFlags(qc, id);
  for (const [key, data] of listEntries(qc)) {
    if (!data?.pages.some((p) => p.messages.some((r) => r.id === id))) continue;
    qc.setQueryData<Lists>(key, {
      ...data,
      pages: data.pages.map((p) => ({
        ...p,
        messages: p.messages.map((r) => (r.id === id ? withFlags(r, flags) : r)),
      })) as ListPage[],
    });
  }
  for (const [key, data] of qc.getQueriesData<ThreadResult>({ queryKey: keys.threads })) {
    if (!data?.messages.some((m) => m.id === id)) continue;
    qc.setQueryData<ThreadResult>(key, {
      ...data,
      messages: data.messages.map((m) => (m.id === id ? { ...m, ...flags } : m)),
    });
  }
  qc.setQueryData<Detail>(keys.message(id), (d) => (d ? { ...d, ...flags } : d));
  return () => {
    if (!before) return;
    const undo: Flags = {};
    if (flags.is_read !== undefined) undo.is_read = before.is_read;
    if (flags.is_starred !== undefined) undo.is_starred = before.is_starred;
    patchFlags(qc, id, undo);
  };
}

type Removed =
  | { kind: 'list'; key: QueryKey; page: number; index: number; row: Row }
  | { kind: 'thread'; key: QueryKey; index: number; msg: ThreadMsg }
  | { kind: 'refile'; key: QueryKey; id: string; from: string };

/**
 * Takes the message out of every cached list and thread. Returns the undo, which puts it back in place.
 * `refileTo`: the mail stays in the cached threads, now in that folder (archived or moved: a conversation open in the
 * pane still shows it, under its new folder), instead of leaving them.
 */
export function removeMessage(qc: QueryClient, id: string, opts: { refileTo?: string } = {}): () => void {
  const removed: Removed[] = [];
  for (const [key, data] of listEntries(qc)) {
    if (!data) continue;
    let changed = false;
    const pages = data.pages.map((p, page) => {
      const index = p.messages.findIndex((r) => r.id === id);
      const row = p.messages[index];
      if (!row) return p;
      changed = true;
      removed.push({ kind: 'list', key, page, index, row });
      return { ...p, messages: p.messages.filter((r) => r.id !== id) } as ListPage;
    });
    if (changed) qc.setQueryData<Lists>(key, { ...data, pages });
  }
  for (const [key, data] of qc.getQueriesData<ThreadResult>({ queryKey: keys.threads })) {
    const index = data?.messages.findIndex((m) => m.id === id) ?? -1;
    const msg = data?.messages[index];
    if (!data || !msg) continue;
    if (opts.refileTo !== undefined) {
      const to = opts.refileTo;
      removed.push({ kind: 'refile', key, id, from: msg.folder });
      qc.setQueryData<ThreadResult>(key, {
        ...data,
        messages: data.messages.map((m) => (m.id === id ? { ...m, folder: to } : m)),
      });
      continue;
    }
    removed.push({ kind: 'thread', key, index, msg });
    qc.setQueryData<ThreadResult>(key, { ...data, messages: data.messages.filter((m) => m.id !== id) });
  }
  return () => {
    for (const r of removed) {
      if (r.kind === 'list') {
        qc.setQueryData<Lists>(r.key, (data) => {
          if (!data || data.pages.some((p) => p.messages.some((m) => m.id === id))) return data;
          const pages = data.pages.map((p, i) => {
            if (i !== r.page) return p;
            const messages = [...p.messages];
            messages.splice(Math.min(r.index, messages.length), 0, r.row);
            return { ...p, messages } as ListPage;
          });
          return { ...data, pages };
        });
      } else if (r.kind === 'refile') {
        qc.setQueryData<ThreadResult>(r.key, (data) =>
          data
            ? { ...data, messages: data.messages.map((m) => (m.id === r.id ? { ...m, folder: r.from } : m)) }
            : data,
        );
      } else {
        qc.setQueryData<ThreadResult>(r.key, (data) => {
          if (!data || data.messages.some((m) => m.id === id)) return data;
          const messages = [...data.messages];
          messages.splice(Math.min(r.index, messages.length), 0, r.msg);
          return { ...data, messages };
        });
      }
    }
  };
}
