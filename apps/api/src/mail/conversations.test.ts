// `conversations=true` lists (specs/api/mail-read.md#maillistmessages, "Conversation lists"): whole conversations as
// consecutive rows, the user's own sent replies as context, never split across pages.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { CONVERSATION_MEMBER_CAP, type ListOptions, listMessages } from './lists.ts';

const USER = '00000000-0000-4000-8000-000000000011';
const A1 = '00000000-0000-4000-8000-0000000000b1';
const A2 = '00000000-0000-4000-8000-0000000000b2';

let t: TestDb;
let n = 0;

async function mail(m: {
  thread: string;
  folder?: string;
  acc?: string;
  min: number;
  read?: boolean;
  draft?: boolean;
  mid?: string;
}) {
  n++;
  await t.pool.query(
    `INSERT INTO messages (account_id, uid, folder, message_id, subject, from_name, from_email, date, snippet,
       is_read, is_starred, is_deleted, flags, thread_id)
     VALUES ($1,$2,$3,$4,$5,'Sender','s@example.org', now() - ($6 || ' minutes')::interval, 'x',
       $7, false, false, $8::jsonb, $9)`,
    [
      m.acc ?? A1,
      n,
      m.folder ?? 'INBOX',
      m.mid ?? `<c${n}@x>`,
      `Subject ${m.thread}`,
      String(m.min),
      m.read ?? true,
      m.draft ? '["\\\\Draft"]' : '[]',
      m.thread,
    ],
  );
  return n;
}

beforeAll(async () => {
  t = await createTestDb();
  const q = (text: string, v: unknown[] = []) => t.pool.query(text, v);
  await q(`INSERT INTO users (id, username) VALUES ($1, 'conv')`, [USER]);
  await q(
    `INSERT INTO email_accounts (id, user_id, name, email_address, sort_order) VALUES ($1,$3,'One','one@x.org',1), ($2,$3,'Two','two@x.org',2)`,
    [A1, A2, USER],
  );
  for (const acc of [A1, A2]) {
    for (const [path, su] of [
      ['INBOX', null],
      ['Sent', '\\Sent'],
      ['Drafts', '\\Drafts'],
      ['Archive', '\\Archive'],
    ]) {
      await q(
        `INSERT INTO folders (account_id, path, name, delimiter, special_use, total_count, unread_count) VALUES ($1,$2,$2,'/',$3, 7, 3)`,
        [acc, path, su],
      );
    }
  }
  // T1: four INBOX mails (the second oldest unread), a sent reply newer than all of them, a draft, an archived one.
  for (const min of [400, 300, 200, 100]) await mail({ thread: 'T1', min, read: min !== 300 });
  await mail({ thread: 'T1', folder: 'Sent', min: 10 });
  await mail({ thread: 'T1', folder: 'Drafts', draft: true, min: 5 });
  await mail({ thread: 'T1', folder: 'Archive', min: 500 });
  // T2: one mail alone.
  await mail({ thread: 'T2', min: 250 });
  // T3: one INBOX mail and a sent reply.
  await mail({ thread: 'T3', min: 350 });
  await mail({ thread: 'T3', folder: 'Sent', min: 340 });
  // T4: sent mail only: not in the INBOX list.
  await mail({ thread: 'T4', folder: 'Sent', min: 1 });
  // T5: a conversation of the Archive only.
  await mail({ thread: 'T5', folder: 'Archive', min: 600 });
  await mail({ thread: 'T5', folder: 'Archive', min: 610 });
  // T6: long, past the cap.
  for (let i = 0; i < CONVERSATION_MEMBER_CAP + 5; i++) await mail({ thread: 'T6', min: 700 + i });
  // T7: held in both accounts.
  await mail({ thread: 'T7', min: 800 });
  await mail({ thread: 'T7', acc: A2, min: 790 });
  await mail({ thread: 'T7', acc: A2, folder: 'Sent', min: 780 });
}, 120_000);

afterAll(() => t?.close());

const base: ListOptions = {
  userId: USER,
  folder: 'INBOX',
  limit: 50,
  offset: 0,
  unreadOnly: false,
  threaded: true,
  conversations: true,
  sort: 'date',
  dir: 'desc',
  starredFirst: false,
};

type Mail = {
  id: string;
  date: Date | string;
  is_read: boolean;
  conversation: { thread_id: string; role: string; count: number; more: boolean; subject: string | null };
};
const list = async (o: Partial<ListOptions> = {}) => {
  const r = await listMessages(t.db, { ...base, ...o });
  return { ...r, messages: r.messages as unknown as Mail[], groups: 'groups' in r ? r.groups : -1 };
};
const of = (messages: Mail[], thread: string) => messages.filter((m) => m.conversation.thread_id === thread);

describe('conversation lists', () => {
  it('lists each conversation as consecutive rows, newest mail first, sent replies as context', async () => {
    const r = await list({ accountId: A1 });
    const t1 = of(r.messages, 'T1');
    expect(t1.map((m) => m.conversation.role)).toEqual(['sent', 'folder', 'folder', 'folder', 'folder']);
    const dates = t1.map((m) => new Date(m.date).getTime());
    expect(dates).toEqual([...dates].sort((a, b) => b - a));
    // Consecutive: no other conversation between two mails of T1.
    const at = r.messages.map((m) => m.conversation.thread_id);
    expect(at.join('').replace(/(T\d)\1*/g, '$1')).toBe([...new Set(at)].join(''));
    // The draft and the archived mail are not shown; the count says what the conversation holds.
    expect(t1).toHaveLength(5);
    expect(new Set(t1.map((m) => m.conversation.count)).size).toBe(1);
    expect(t1[0]?.conversation.subject).toBe('Subject T1');
  });

  it('puts a conversation at its newest listed mail: a sent reply never moves it, a sent mail alone never lists it', async () => {
    const r = await list({ accountId: A1 });
    const order = [...new Set(r.messages.map((m) => m.conversation.thread_id))];
    // T1 newest INBOX mail is 100 min old, T3 350, T2 250, T6 700.., T7 800: newest first.
    expect(order).toEqual(['T1', 'T2', 'T3', 'T6', 'T7']);
    expect(order).not.toContain('T4');
    expect(of(r.messages, 'T3').map((m) => m.conversation.role)).toEqual(['sent', 'folder']);
    expect(of(r.messages, 'T2')).toHaveLength(1);
  });

  it('pages whole conversations: no conversation split, none repeated, groups sum to the total', async () => {
    const all = await list({ accountId: A1 });
    const seen: string[] = [];
    let groups = 0;
    for (let offset = 0; offset < all.total; offset += 2) {
      const p = await list({ accountId: A1, limit: 2, offset });
      groups += p.groups;
      expect(p.total).toBe(all.total);
      expect(new Set(p.messages.map((m) => m.conversation.thread_id)).size).toBe(p.groups);
      seen.push(...p.messages.map((m) => m.id));
    }
    expect(groups).toBe(all.total);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toEqual(all.messages.map((m) => m.id));
  });

  it('follows a cursor the same way', async () => {
    const first = await list({ accountId: A1, limit: 2 });
    expect(typeof first.nextCursor).toBe('string');
    const { decodeCursor } = await import('./lists.ts');
    const cursor = decodeCursor(first.nextCursor as string, base);
    expect(cursor).toBeDefined();
    const next = await list({ accountId: A1, limit: 2, cursor, offset: 0 });
    const all = await list({ accountId: A1 });
    expect([...first.messages, ...next.messages].map((m) => m.id)).toEqual(
      all.messages.slice(0, first.messages.length + next.messages.length).map((m) => m.id),
    );
  });

  it('cuts a long conversation at the cap and says so', async () => {
    const r = await list({ accountId: A1 });
    const t6 = of(r.messages, 'T6');
    expect(t6).toHaveLength(CONVERSATION_MEMBER_CAP);
    expect(t6.every((m) => m.conversation.more)).toBe(true);
    expect(of(r.messages, 'T1').some((m) => m.conversation.more)).toBe(false);
  });

  it('never lets many sent replies push the mail of the folder out of its conversation', async () => {
    const T = 'T8';
    await mail({ thread: T, folder: 'Reports', min: 900 });
    for (let i = 0; i < CONVERSATION_MEMBER_CAP + 5; i++)
      await mail({ thread: T, folder: 'Sent', min: 899 - i });
    const r = await list({ accountId: A1, folder: 'Reports' });
    const t8 = of(r.messages, T);
    expect(t8).toHaveLength(CONVERSATION_MEMBER_CAP);
    expect(t8.filter((m) => m.conversation.role === 'folder')).toHaveLength(1);
    // Still shown newest first, and nothing of the folder was cut.
    expect(t8.at(-1)?.conversation).toMatchObject({ role: 'folder', more: false });
  });

  it('lists the folder asked for, with the sent replies of its conversations', async () => {
    const r = await list({ accountId: A1, folder: 'Archive' });
    expect([...new Set(r.messages.map((m) => m.conversation.thread_id))].sort()).toEqual(['T1', 'T5']);
    expect(of(r.messages, 'T1').map((m) => m.conversation.role)).toEqual(['sent', 'folder']);
  });

  it('has no sent context in a filtered list', async () => {
    const r = await list({ accountId: A1, unreadOnly: true });
    expect(r.messages).toHaveLength(1);
    expect(r.messages[0]?.is_read).toBe(false);
    expect(r.messages[0]?.conversation.role).toBe('folder');
  });

  it('gathers a conversation across the accounts of the unified INBOX', async () => {
    const r = await list();
    expect(of(r.messages, 'T7').map((m) => m.conversation.role)).toEqual(['sent', 'folder', 'folder']);
  });

  it('an empty page past the end still has the total', async () => {
    const all = await list({ accountId: A1 });
    const past = await list({ accountId: A1, offset: 100 });
    expect(past.messages).toEqual([]);
    expect(past.total).toBe(all.total);
    expect(past.groups).toBe(0);
  });

  it('answers the flat list unchanged when not asked', async () => {
    const r = await listMessages(t.db, { ...base, threaded: false, conversations: false, accountId: A1 });
    expect('groups' in r).toBe(false);
    expect(r.messages.every((m) => !('conversation' in m))).toBe(true);
  });
});
