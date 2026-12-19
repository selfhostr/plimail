import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { id } from '../../mocks/fixtures.ts';
import * as mail from '../../mocks/mailFixtures.ts';
import {
  currentFlags,
  keys,
  type ListPage,
  patchFlags,
  type Row,
  removeMessage,
  type ThreadResult,
} from './cache.ts';

const now = new Date(2026, 10, 30, 12, 0);
const thread = id(7001);
const older = id(7003);
const bank = id(7101);
const listKey = [...keys.lists, { folder: 'INBOX', threaded: 'true' }];
const threadKey = [...keys.threads, { id: '<g3@selfhostr.test>', unified: 'true' }];

function seeded() {
  const qc = new QueryClient();
  const first = mail.threadedList(now, { limit: 3 }) as ListPage;
  const second = mail.threadedList(now, { offset: 3, limit: 50 }) as ListPage;
  qc.setQueryData(listKey, { pages: [first, second], pageParams: [0, 3] });
  qc.setQueryData(threadKey, mail.thread(now, '<g3@selfhostr.test>') as ThreadResult);
  const found = mail.findMail(bank);
  if (found) qc.setQueryData(keys.message(bank), mail.detail(now, found));
  return qc;
}

function rows(qc: QueryClient) {
  const data = qc.getQueryData<{ pages: ListPage[] }>(listKey);
  return data?.pages.flatMap((p) => p.messages as Row[]) ?? [];
}

function row(qc: QueryClient, rowId: string) {
  return rows(qc).find((r) => r.id === rowId) as (Row & { unread_count?: number }) | undefined;
}

describe('patchFlags', () => {
  it('sets the flag on the list row, the thread and the message, and counts the thread as read', () => {
    const qc = seeded();
    patchFlags(qc, thread, { is_read: true });
    expect(row(qc, thread)?.is_read).toBe(true);
    expect(row(qc, thread)?.unread_count).toBe(0);
    expect(qc.getQueryData<ThreadResult>(threadKey)?.messages.find((m) => m.id === thread)?.is_read).toBe(
      true,
    );
  });

  it('undoes only its own change', () => {
    const qc = seeded();
    const undoStar = patchFlags(qc, bank, { is_starred: true });
    patchFlags(qc, bank, { is_read: true });
    undoStar();
    expect(currentFlags(qc, bank)).toEqual({ is_read: true, is_starred: false });
    expect(row(qc, bank)?.is_read).toBe(true);
    expect(row(qc, bank)?.is_starred).toBe(false);
  });

  it('puts the unread count back on undo', () => {
    const qc = seeded();
    const undo = patchFlags(qc, thread, { is_read: true });
    undo();
    expect(row(qc, thread)?.is_read).toBe(false);
    expect(row(qc, thread)?.unread_count).toBe(1);
  });
});

describe('removeMessage', () => {
  it('takes the message out of every list and thread, and puts it back where it was', () => {
    const qc = seeded();
    const before = rows(qc).map((r) => r.id);
    const undo = removeMessage(qc, bank);
    expect(rows(qc).map((r) => r.id)).toEqual(before.filter((r) => r !== bank));
    undo();
    expect(rows(qc).map((r) => r.id)).toEqual(before);
  });

  it('removes a message of an open thread and restores it in order', () => {
    const qc = seeded();
    const undo = removeMessage(qc, older);
    expect(qc.getQueryData<ThreadResult>(threadKey)?.messages.map((m) => m.id)).not.toContain(older);
    undo();
    expect(qc.getQueryData<ThreadResult>(threadKey)?.messages[0]?.id).toBe(older);
  });

  it('does not duplicate a row that a refetch already brought back', () => {
    const qc = seeded();
    const undo = removeMessage(qc, bank);
    qc.setQueryData(listKey, { pages: [mail.threadedList(now, {}) as ListPage], pageParams: [0] });
    undo();
    expect(rows(qc).filter((r) => r.id === bank)).toHaveLength(1);
  });
});

describe('removeMessage that refiles', () => {
  it('takes the mail out of the lists but keeps it in its conversation, under its new folder, and undoes both', () => {
    const qc = seeded();
    const undo = removeMessage(qc, older, { refileTo: 'Archive' });
    const msgs = () => qc.getQueryData<ThreadResult>(threadKey)?.messages ?? [];
    expect(msgs().find((m) => m.id === older)?.folder).toBe('Archive');
    // The other mails of the conversation are untouched.
    expect(
      msgs()
        .filter((m) => m.id !== older)
        .every((m) => m.folder !== 'Archive'),
    ).toBe(true);
    expect(msgs()).toHaveLength(3);
    undo();
    expect(msgs().find((m) => m.id === older)?.folder).toBe('INBOX');
  });

  it('still takes a deleted mail out of its conversation', () => {
    const qc = seeded();
    removeMessage(qc, older);
    expect(qc.getQueryData<ThreadResult>(threadKey)?.messages.some((m) => m.id === older)).toBe(false);
  });
});
