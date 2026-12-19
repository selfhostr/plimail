// Conversations kept together: the rows of one conversation (`conversation` on each, consecutive) become a framed
// group, a mail on its own stays a plain row, and nothing is ever acted on by a thread.
import { describe, expect, it } from 'vitest';
import type { Row } from './cache.ts';
import { buildItems, entries, GROUP_SHOWN, type Item } from './items.ts';

const now = new Date(2026, 10, 30, 12, 0);

let n = 0;
function mail(
  thread: string,
  over: {
    role?: 'folder' | 'sent';
    read?: boolean;
    hours?: number;
    count?: number;
    more?: boolean;
    id?: string;
  } = {},
): Row {
  n++;
  const id = over.id ?? `m${n}`;
  return {
    id,
    uid: String(n),
    folder: over.role === 'sent' ? 'Sent' : 'INBOX',
    message_id: `<${id}@x>`,
    subject: `Subject ${thread}`,
    from_name: 'A',
    from_email: 'a@example.org',
    to_addresses: [],
    cc_addresses: [],
    reply_to: null,
    in_reply_to: null,
    thread_references: null,
    date: new Date(2026, 10, 30, 11 - (over.hours ?? 0), 0).toISOString(),
    snippet: `snippet ${id}`,
    is_read: over.read ?? true,
    is_starred: false,
    has_attachments: false,
    account_id: 'acc',
    account_name: 'Acc',
    account_email: 'acc@x.org',
    account_color: null,
    delivery_addresses: null,
    labels: [],
    category: null,
    list_unsubscribe: null,
    list_unsubscribe_post: null,
    is_bulk: null,
    reaction_emoji: null,
    is_pinned: false,
    is_muted: false,
    is_answered: false,
    is_forwarded: false,
    is_replied_all: false,
    has_contact_photo: false,
    conversation: {
      thread_id: thread,
      count: over.count ?? 4,
      subject: `Subject ${thread}`,
      role: over.role ?? 'folder',
      more: over.more ?? false,
    },
  } as unknown as Row;
}

const kinds = (items: Item[]) =>
  items.map((it) => (it.kind === 'row' ? `${it.group?.sent ? 'sent:' : ''}${it.entry.id}` : it.kind));

describe('buildItems with conversations kept together', () => {
  it('makes a group of a conversation: a header, then one row per mail in the server order, the sent reply marked', () => {
    const rows = [
      mail('T', { id: 'a', hours: 0 }),
      mail('T', { id: 's', role: 'sent', hours: 1 }),
      mail('T', { id: 'b', hours: 2 }),
      mail('T', { id: 'c', hours: 3 }),
    ];
    const items = buildItems(rows, { now });
    expect(kinds(items)).toEqual(['day', 'group', 'a', 'sent:s', 'b', 'c']);
    const group = items.find((it) => it.kind === 'group');
    expect(group?.kind === 'group' && group.group).toMatchObject({ threadId: 'T', count: 4, unread: 0 });
    // What a group gesture takes: the folder's mails by id, never the sent reply.
    expect(group?.kind === 'group' && group.group.entries.map((e) => e.id)).toEqual(['a', 'b', 'c']);
    // The frame ends on the last row.
    const frames = items.flatMap((it) => (it.kind === 'row' ? [it.group?.frame] : []));
    expect(frames).toEqual(['mid', 'mid', 'mid', 'foot']);
    // j and k walk every row, sent reply included.
    expect(entries(items).map((e) => e.id)).toEqual(['a', 's', 'b', 'c']);
  });

  it('sits a group under the day of its newest mail of the folder, not of a newer sent reply', () => {
    const rows = [
      mail('T', { id: 's', role: 'sent', hours: 0 }),
      { ...mail('T', { id: 'a' }), date: new Date(2026, 10, 25, 9, 0).toISOString() } as Row,
      { ...mail('T', { id: 'b' }), date: new Date(2026, 10, 24, 9, 0).toISOString() } as Row,
    ];
    const items = buildItems(rows, { now });
    expect(items[0]).toMatchObject({ kind: 'day', label: 'Plus anciens' });
    expect(kinds(items)).toEqual(['day', 'group', 'sent:s', 'a', 'b']);
  });

  it('keeps a mail alone in its conversation as a plain row', () => {
    const items = buildItems([mail('U', { id: 'solo', count: 1 })], { now });
    expect(kinds(items)).toEqual(['day', 'solo']);
    expect(items[1]?.kind === 'row' && items[1].group).toBeUndefined();
  });

  it('shows nothing for a conversation whose mails of the folder are gone: sent replies alone never keep it', () => {
    const rows = [mail('T', { id: 's1', role: 'sent' }), mail('T', { id: 's2', role: 'sent', hours: 1 })];
    expect(buildItems(rows, { now })).toEqual([]);
  });

  it('archive one of 4: the other 3 stay in place, in the same frame', () => {
    const four = ['a', 'b', 'c', 'd'].map((id, i) => mail('T', { id, hours: i }));
    const after = four.filter((r) => r.id !== 'b');
    expect(kinds(buildItems(four, { now }))).toEqual(['day', 'group', 'a', 'b', 'c', 'd']);
    expect(kinds(buildItems(after, { now }))).toEqual(['day', 'group', 'a', 'c', 'd']);
    // Down to one mail of the folder with no sent reply: a plain row again.
    expect(kinds(buildItems([four[0] as Row], { now }))).toEqual(['day', 'a']);
  });

  it('counts the unread mails of a group, and drops a row seen on two pages', () => {
    const a = mail('T', { id: 'a', read: false });
    const items = buildItems([a, mail('T', { id: 'b', hours: 1 }), a], { now });
    const group = items.find((it) => it.kind === 'group');
    expect(group?.kind === 'group' && group.group.unread).toBe(1);
    expect(entries(items).map((e) => e.id)).toEqual(['a', 'b']);
  });

  it('keeps two conversations apart, each under its own header', () => {
    const rows = [
      mail('T', { id: 'a' }),
      mail('T', { id: 'b', hours: 1 }),
      mail('V', { id: 'c', hours: 2 }),
      mail('V', { id: 'd', hours: 3 }),
    ];
    expect(kinds(buildItems(rows, { now }))).toEqual(['day', 'group', 'a', 'b', 'group', 'c', 'd']);
  });

  describe('a long conversation', () => {
    const long = (unreadAt: number[] = []) =>
      Array.from({ length: 12 }, (_, i) =>
        mail('L', { id: `l${i}`, hours: i, read: !unreadAt.includes(i), count: 12 }),
      );

    it(`shows the ${GROUP_SHOWN} newest rows and a « Voir les N autres » row, which opens the rest in the list`, () => {
      const items = buildItems(long(), { now });
      expect(kinds(items)).toEqual(['day', 'group', 'l0', 'l1', 'l2', 'l3', 'l4', 'more']);
      const more = items.at(-1);
      expect(more?.kind === 'more' && more.hidden).toBe(7);
      const frames = items.flatMap((it) => (it.kind === 'row' ? [it.group?.frame] : []));
      expect(frames.every((f) => f === 'mid')).toBe(true);
      const open = buildItems(long(), { now, expanded: new Set(['L']) });
      expect(kinds(open)).toEqual(['day', 'group', ...Array.from({ length: 12 }, (_, i) => `l${i}`)]);
      expect(open.at(-1)?.kind === 'row' && open.at(-1)).toMatchObject({ group: { frame: 'foot' } });
    });

    it('also shows an unread mail and the open one, wherever they sit', () => {
      const items = buildItems(long([9]), { now, openId: 'l7' });
      expect(kinds(items)).toEqual(['day', 'group', 'l0', 'l1', 'l2', 'l3', 'l4', 'l7', 'l9', 'more']);
      expect(items.at(-1)?.kind === 'more' && (items.at(-1) as { hidden: number }).hidden).toBe(5);
    });

    it('keeps a row that was drawn: read since, it does not fold away under the cursor', () => {
      const before = buildItems(long([9]), { now });
      expect(kinds(before)).toContain('l9');
      const drawn = new Set(entries(before).map((e) => e.id));
      const after = buildItems(long(), { now, drawn });
      expect(kinds(after)).toEqual(kinds(before));
    });

    it('says which mail is the first behind « Voir les N autres »', () => {
      expect(buildItems(long([5]), { now }).at(-1)).toMatchObject({ kind: 'more', firstHidden: 'l6' });
    });

    it('does not hide a single row behind a row that says « Voir 1 autre »', () => {
      const six = Array.from({ length: GROUP_SHOWN + 1 }, (_, i) => mail('L', { id: `l${i}`, hours: i }));
      expect(kinds(buildItems(six, { now })).includes('more')).toBe(false);
    });
  });

  it('mixes groups and single mails by the newest mail of the folder, each day heading once, a sent reply never leading', () => {
    const single = (id: string, hours: number) => {
      const { conversation: _c, ...plain } = mail(`S${id}`, { id, hours }) as Row & {
        conversation?: unknown;
      };
      return plain as Row;
    };
    // Server order: a conversation sits at its newest mail of the folder; its sent reply may be newer than that.
    const rows = [
      single('a', 0),
      mail('G', { id: 's1', role: 'sent', hours: 1 }),
      mail('G', { id: 'g1', hours: 2 }),
      mail('G', { id: 'g2', hours: 3 }),
      single('b', 4),
      single('c', 40),
      mail('H', { id: 'h1', hours: 41 }),
      mail('H', { id: 's2', role: 'sent', hours: 42 }),
      single('d', 60),
    ];
    const items = buildItems(rows, { now });
    expect(kinds(items)).toEqual([
      'day',
      'a',
      'group',
      'sent:s1',
      'g1',
      'g2',
      'b',
      'day',
      'c',
      'group',
      'h1',
      'sent:s2',
      'd',
    ]);
    expect(items.filter((it) => it.kind === 'day')).toHaveLength(2);
    // The header counts the rows of its frame.
    const heads = items
      .filter((it) => it.kind === 'group')
      .map((it) => (it.kind === 'group' ? it.group.count : 0));
    expect(heads).toEqual([3, 2]);
  });

  it('gathers the rows of a conversation left apart by a page or an undo: one frame, every mail in its entries', () => {
    const rows = [
      mail('T', { id: 'b', hours: 1 }),
      mail('V', { id: 'x', hours: 2 }),
      mail('T', { id: 'a', hours: 0 }),
      mail('V', { id: 'y', hours: 3 }),
    ];
    const items = buildItems(rows, { now });
    expect(kinds(items)).toEqual(['day', 'group', 'a', 'b', 'group', 'x', 'y']);
    expect(new Set(items.map((it) => it.key)).size).toBe(items.length);
  });

  it('leaves rows without a conversation exactly as today', () => {
    const { conversation: _c, ...plain } = mail('T', { id: 'p' }) as Row & { conversation?: unknown };
    const items = buildItems([plain as Row], { now });
    expect(kinds(items)).toEqual(['day', 'p']);
    expect(items[1]?.kind === 'row' && items[1].count).toBe(1);
  });
});
