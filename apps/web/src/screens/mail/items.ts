// The flat list the virtualized message list draws: day headings and rows. A conversation is one row.
import { type Row, rowCount, rowUnread, type ThreadMsg } from './cache.ts';
import { groupLabel } from './format.ts';

/** A message the cursor can land on: a row of the list. */
export type Entry = {
  id: string;
  accountId: string;
  folder: string;
  isRead: boolean;
  isStarred: boolean;
  /** The ids of the user's labels on the message; absent when the server has no labels. */
  labels?: readonly string[] | undefined;
};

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
    };

function threadIdOf(row: Row): string | null {
  return 'thread_id' in row && typeof row.thread_id === 'string' ? row.thread_id : null;
}

/** Rows in server order, a heading each time the day group changes. Rows repeated across pages are dropped. */
export function buildItems(rows: Row[], opts: { now: Date }): Item[] {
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
    items.push({
      kind: 'row',
      key: row.id,
      row,
      entry: entryOf(row),
      unread: rowUnread(row),
      count,
      threadId: count > 1 ? threadIdOf(row) : null,
    });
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

/** The messages in list order, for j and k: one per row, a conversation included. */
export function entries(items: Item[]): Entry[] {
  const out: Entry[] = [];
  for (const it of items) if (it.kind === 'row') out.push(it.entry);
  return out;
}
