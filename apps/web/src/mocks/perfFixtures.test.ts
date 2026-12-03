import { route } from '@plimail/client';
import type { RouteContract } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { accounts } from './fixtures.ts';
import * as perf from './perfFixtures.ts';

const now = new Date(2026, 10, 30, 12, 0);

function parse(id: Parameters<typeof route>[0], body: unknown) {
  const r: RouteContract = route(id);
  const schema = r.responses[200];
  if (!schema) throw new Error(`${id} documents no 200`);
  return schema.safeParse(body).error?.issues ?? [];
}

describe('the large mailbox', () => {
  it('holds 100 000 messages in 5 accounts', () => {
    expect(perf.MESSAGES).toBe(100_000);
    const unified = perf.threadedList(now, { offset: 0, limit: 1 });
    expect(unified.total).toBe(50_000);
    let messages = 0;
    for (let offset = 0; offset < unified.total; offset += 500) {
      for (const row of perf.threadedList(now, { offset, limit: 500 }).messages)
        messages += row.message_count;
    }
    expect(messages).toBe(100_000);
  });

  it('answers as the contract says, rows newest first and unique', () => {
    const page = perf.threadedList(now, { offset: 9_950, limit: 500 });
    expect(parse('mail.listMessages', page)).toEqual([]);
    expect(page.messages).toHaveLength(500);
    const dates = page.messages.map((m) => m.date ?? '');
    expect([...dates].sort().reverse()).toEqual(dates);
    expect(new Set(page.messages.map((m) => m.id)).size).toBe(500);
    const long = page.messages.find((m) => m.message_count > 1);
    if (!long?.thread_id) throw new Error('no long thread in the page');
    const thread = perf.thread(now, long.thread_id);
    expect(parse('mail.getThread', thread)).toEqual([]);
    expect(thread.messages).toHaveLength(perf.LONG_SIZE);
    expect(thread.messages.at(-1)?.id).toBe(long.id);
    for (const m of [thread.messages[0], thread.messages.at(-1)]) {
      if (!m) throw new Error('empty thread');
      expect(parse('mail.getMessage', perf.detail(now, m.id))).toEqual([]);
      expect(parse('mail.getBody', perf.body(m.id))).toEqual([]);
    }
  });

  it("lists one account's INBOX as its share of the unified one", () => {
    const account = accounts[2]?.id ?? '';
    const own = perf.threadedList(now, { accountId: account, folder: 'INBOX', offset: 100, limit: 3 });
    expect(own.total).toBe(perf.ROWS_PER_ACCOUNT);
    expect(own.messages.every((m) => m.account_id === account)).toBe(true);
    const unified = perf
      .threadedList(now, { offset: 500, limit: 15 })
      .messages.filter((m) => m.account_id === account);
    expect(own.messages.map((m) => m.id)).toEqual(unified.map((m) => m.id));
    expect(perf.threadedList(now, { accountId: account, folder: 'Sent' }).total).toBe(0);
  });

  it('remembers flag changes and knows only its own ids', () => {
    const [first] = perf.threadedList(now, { offset: 3, limit: 1 }).messages;
    if (!first) throw new Error('no row');
    perf.setStarred(first.id, true);
    expect(perf.detail(now, first.id)?.is_starred).toBe(true);
    perf.resetPerfMock();
    expect(perf.detail(now, first.id)?.is_starred).toBe(false);
    expect(perf.has('00000000-0000-4000-8000-000000007001')).toBe(false);
    expect(perf.has('not an id')).toBe(false);
  });
});
