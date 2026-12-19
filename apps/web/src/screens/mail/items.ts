// The flat list the virtualized message list draws: day headings and rows. A conversation is one row, or, when the
// server listed whole conversations (`conversation` on each row), a framed group: a header and one row per mail.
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

/** Where an item sits in its group's frame: the header, a row, or the last item (a row, or « Voir les N autres »). */
export type Frame = 'head' | 'mid' | 'foot';

/** The mails of the list a conversation holds and that group gestures act on. */
export type GroupInfo = {
  threadId: string;
  subject: string;
  /** The conversation's mails in every folder. */
  count: number;
  unread: number;
  /** The listed folder's mails, exact ids: what selecting or dragging the group takes, never the sent replies. */
  entries: Entry[];
  /** One of its mails is in a muted thread: the header's menu offers to unmute it. */
  muted: boolean;
  /** The conversation has more mails of the folder than the list carries: a group gesture would miss some. */
  partial: boolean;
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
      /** In a framed group: its thread, whether the mail is the user's own sent reply, and its place in the frame. */
      group?: { threadId: string; sent: boolean; frame: Frame };
    }
  | { kind: 'group'; key: string; group: GroupInfo }
  | { kind: 'more'; key: string; threadId: string; hidden: number; firstHidden: string };

/** Rows of a long conversation shown before « Voir les N autres »; unread and open mails show as well. */
export const GROUP_SHOWN = 5;

function threadIdOf(row: Row): string | null {
  return 'thread_id' in row && typeof row.thread_id === 'string' ? row.thread_id : null;
}

function conversationOf(row: Row) {
  return 'conversation' in row ? row.conversation : undefined;
}

export type BuildOptions = {
  now: Date;
  /** Conversations whose long list is opened (« Voir les N autres » was pressed), by thread. */
  expanded?: ReadonlySet<string>;
  /** The mail open in the pane: it always shows, even in a long conversation. */
  openId?: string | undefined;
  /**
   * Mails already on screen: a row that was drawn stays, though it is read since or newer mail came. A row that folded
   * away under the cursor or the selection would leave the next key to act on another mail.
   */
  drawn?: ReadonlySet<string>;
};

/**
 * Rows in server order, a heading each time the day group changes. Rows repeated across pages are dropped. The
 * rows of one conversation (`conversation` on each) become one group, where the first of them is, under the day of
 * their newest mail of the folder. They are gathered by thread and not by neighbourhood: a page fetched after new mail
 * came, or an undo, can leave them apart; a conversation whose only mail left in the folder is a sent reply, or that is gone, shows nothing, and
 * one with a single mail is a plain row.
 */
export function buildItems(rows: Row[], opts: BuildOptions): Item[] {
  const items: Item[] = [];
  const seen = new Set<string>();
  const unique = rows.filter((row) => !seen.has(row.id) && seen.add(row.id));
  const runs = new Map<string, Row[]>();
  for (const row of unique) {
    const thread = conversationOf(row)?.thread_id;
    if (thread === undefined) continue;
    const run = runs.get(thread);
    if (run) run.push(row);
    else runs.set(thread, [row]);
  }
  let day: string | null = null;
  const heading = (row: Row) => {
    const label = groupLabel(row.date, opts.now);
    if (label === day) return;
    day = label;
    items.push({ kind: 'day', key: `day:${row.id}`, label });
  };
  for (const row of unique) {
    const conv = conversationOf(row);
    if (conv) {
      const run = runs.get(conv.thread_id);
      if (run?.[0] === row) pushGroup(items, run.toSorted(newestFirst), heading, opts);
      continue;
    }
    heading(row);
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

/** As the server orders a conversation: newest first, a mail without a date last. */
function newestFirst(a: Row, b: Row): number {
  const at = (r: Row) => (r.date ? Date.parse(r.date) : Number.NEGATIVE_INFINITY);
  const [x, y] = [at(a), at(b)];
  return x === y ? 0 : y > x ? 1 : -1;
}

function pushGroup(items: Item[], run: Row[], heading: (row: Row) => void, opts: BuildOptions) {
  const own = (r: Row) => conversationOf(r)?.role === 'sent';
  const listed = run.filter((r) => !own(r));
  const first = listed[0];
  if (!first) return;
  heading(first);
  if (run.length === 1) {
    items.push({
      kind: 'row',
      key: first.id,
      row: first,
      entry: entryOf(first),
      unread: rowUnread(first),
      count: 1,
      threadId: null,
    });
    return;
  }
  const conv = conversationOf(first);
  const threadId = conv?.thread_id ?? '';
  const unread = listed.filter(rowUnread).length;
  // Long conversations show their newest rows, the unread ones and the open one; the rest sits behind one row.
  const keep = (r: Row, at: number) =>
    at < GROUP_SHOWN || rowUnread(r) || r.id === opts.openId || (opts.drawn?.has(r.id) ?? false);
  const open = opts.expanded?.has(threadId) ?? false;
  const shown = open ? run : run.filter(keep);
  // One hidden row would cost as much room as the row that hides it.
  const all = run.length - shown.length <= 1 ? run : shown;
  const hidden = run.length - all.length;
  items.push({
    kind: 'group',
    key: `group:${threadId}`,
    group: {
      threadId,
      subject: conv?.subject?.trim() || first.subject?.trim() || '',
      // The rows of the frame; a conversation cut at the server's cap says its whole size.
      count: listed.some((r) => conversationOf(r)?.more === true)
        ? Math.max(conv?.count ?? 0, run.length)
        : run.length,
      unread,
      entries: listed.map(entryOf),
      muted: run.some((r) => 'is_muted' in r && r.is_muted === true),
      partial: listed.some((r) => conversationOf(r)?.more === true),
    },
  });
  all.forEach((r, n) => {
    items.push({
      kind: 'row',
      key: r.id,
      row: r,
      entry: entryOf(r),
      unread: rowUnread(r),
      count: 1,
      threadId: null,
      group: { threadId, sent: own(r), frame: n === all.length - 1 && hidden === 0 ? 'foot' : 'mid' },
    });
  });
  const firstHidden = run.find((r) => !all.includes(r));
  if (firstHidden)
    items.push({ kind: 'more', key: `more:${threadId}`, threadId, hidden, firstHidden: firstHidden.id });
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
