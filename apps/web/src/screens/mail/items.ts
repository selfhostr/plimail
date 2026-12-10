// The flat list the virtualized message list draws: day headings, rows, and the messages of open threads.
import { type Row, rowCount, rowUnread, type ThreadMsg } from './cache.ts';
import { groupLabel } from './format.ts';

/** A message the cursor can land on: a list row or a message of an open thread. */
export type Entry = {
  id: string;
  accountId: string;
  folder: string;
  isRead: boolean;
  isStarred: boolean;
  /** The ids of the user's labels on the message; absent when the server has no labels. */
  labels?: readonly string[] | undefined;
};

export type ThreadState =
  | { status: 'pending' }
  | { status: 'error' }
  | { status: 'success'; messages: ThreadMsg[] };

export type Item =
  | { kind: 'day'; key: string; label: string }
  | {
      kind: 'row';
      key: string;
      row: Row;
      entry: Entry;
      unread: boolean;
      count: number;
      threadId: string | null;
    }
  | { kind: 'child'; key: string; msg: ThreadMsg; entry: Entry; parentId: string }
  | { kind: 'threadStatus'; key: string; status: 'pending' | 'error'; threadId: string };

function threadIdOf(row: Row): string | null {
  return 'thread_id' in row && typeof row.thread_id === 'string' ? row.thread_id : null;
}

/**
 * Rows in server order, a heading each time the day group changes, and under an open thread its other
 * messages, newest first. Outside the unified view a thread only shows the row's account (threads span
 * accounts, the list of one account does not). Rows repeated across pages are dropped.
 */
export function buildItems(
  rows: Row[],
  opts: { now: Date; expanded: ReadonlySet<string>; threads: Map<string, ThreadState>; unified: boolean },
): Item[] {
  const items: Item[] = [];
  const seen = new Set<string>();
  let group: string | null = null;
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    const label = groupLabel(row.date, opts.now);
    if (label !== group) {
      group = label;
      items.push({ kind: 'day', key: `day:${row.id}`, label });
    }
    const count = rowCount(row);
    const threadId = count > 1 ? threadIdOf(row) : null;
    items.push({
      kind: 'row',
      key: row.id,
      row,
      entry: entryOf(row),
      unread: rowUnread(row),
      count,
      threadId,
    });
    if (!threadId || !opts.expanded.has(threadId)) continue;
    const state = opts.threads.get(threadId) ?? { status: 'pending' };
    if (state.status !== 'success') {
      items.push({ kind: 'threadStatus', key: `thread:${row.id}`, status: state.status, threadId });
      continue;
    }
    const children = state.messages
      .filter((m) => m.id !== row.id && (opts.unified || m.account_id === row.account_id))
      .reverse();
    for (const msg of children) {
      items.push({ kind: 'child', key: `${row.id}:${msg.id}`, msg, entry: entryOf(msg), parentId: row.id });
    }
  }
  return items;
}

function entryOf(m: Row | ThreadMsg): Entry {
  return {
    id: m.id,
    accountId: m.account_id,
    folder: m.folder,
    isRead: m.is_read,
    isStarred: m.is_starred,
    labels: m.labels,
  };
}

/** The messages in list order, for j and k. */
export function entries(items: Item[]): Entry[] {
  const out: Entry[] = [];
  for (const it of items) if (it.kind === 'row' || it.kind === 'child') out.push(it.entry);
  return out;
}
