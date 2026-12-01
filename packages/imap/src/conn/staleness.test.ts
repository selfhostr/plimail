import type { ImapFlow } from 'imapflow';
import { describe, expect, it } from 'vitest';
import { type InboxReader, probeInboxStaleness, SYNC_HUNG_MS, stalenessAction } from './staleness.ts';

function fakeClient(opts: { search: number[]; fetched?: number[]; hang?: boolean }) {
  const calls: string[] = [];
  const client = {
    async getMailboxLock(p: string) {
      calls.push(`lock ${p}`);
      return { release: () => calls.push('release') };
    },
    async search(q: { uid: string }) {
      calls.push(`search ${q.uid}`);
      if (opts.hang) await new Promise(() => {});
      return opts.search;
    },
    async *fetch(range: string) {
      calls.push(`fetch ${range}`);
      for (const uid of opts.fetched ?? range.split(',').map(Number)) yield { uid };
    },
  };
  return { client: client as unknown as ImapFlow, calls };
}

const reader = (max: number, cached: number[]): InboxReader => ({
  maxUid: async () => max,
  cachedUids: async (_a, uids) => new Set(uids.filter((u) => cached.includes(u))),
});
const probe = (r: InboxReader, c: ImapFlow, timeoutMs?: number) =>
  probeInboxStaleness({ reader: r, withClient: (_a, fn) => fn(c), ...(timeoutMs ? { timeoutMs } : {}) }, 'a');

describe('probeInboxStaleness', () => {
  it('skips an account with nothing cached', async () => {
    const { client, calls } = fakeClient({ search: [] });
    expect(await probe(reader(0, []), client)).toEqual({ skipped: true });
    expect(calls).toEqual([]);
  });

  it('counts messages on the server with no cached row', async () => {
    const { client } = fakeClient({ search: [10, 11, 12] });
    // 10 is the cached max: `11:*` also answers the last message even when it is older.
    expect(await probe(reader(10, [10, 11]), client)).toEqual({
      skipped: false,
      maxUid: 10,
      checked: 2,
      missed: 1,
    });
  });

  it('is healthy when the only hit is the cached last message', async () => {
    const { client } = fakeClient({ search: [10] });
    expect(await probe(reader(10, [10]), client)).toMatchObject({ checked: 0, missed: 0 });
  });

  it('ignores phantom search hits that fetch nothing', async () => {
    const { client } = fakeClient({ search: [11, 12], fetched: [] });
    expect(await probe(reader(10, []), client)).toMatchObject({ checked: 0, missed: 0 });
  });

  it('keeps only the last 200 candidates', async () => {
    const all = Array.from({ length: 250 }, (_, i) => 11 + i);
    const { client, calls } = fakeClient({ search: all });
    const out = await probe(reader(10, []), client);
    expect(out).toMatchObject({ checked: 200, missed: 200 });
    expect(calls.find((c) => c.startsWith('fetch'))?.startsWith('fetch 61,')).toBe(true);
  });

  it('releases the lock and gives up when the server hangs', async () => {
    const { client } = fakeClient({ search: [11], hang: true });
    await expect(probe(reader(10, []), client, 20)).rejects.toThrow('timed out');
  });
});

describe('stalenessAction', () => {
  it('does nothing without a miss or when the connection changed', () => {
    expect(stalenessAction({ missed: 0, sameConnection: true, syncRunningMs: null })).toEqual({ act: false });
    expect(stalenessAction({ missed: 2, sameConnection: false, syncRunningMs: null })).toEqual({
      act: false,
    });
  });
  it('recycles at once when idle', () => {
    expect(stalenessAction({ missed: 1, sameConnection: true, syncRunningMs: null })).toEqual({
      act: true,
      tickAfterMs: 0,
    });
  });
  it('leaves a healthy sync alone and replaces a hung one after a short wait', () => {
    expect(stalenessAction({ missed: 1, sameConnection: true, syncRunningMs: SYNC_HUNG_MS - 1 })).toEqual({
      act: false,
    });
    expect(stalenessAction({ missed: 1, sameConnection: true, syncRunningMs: SYNC_HUNG_MS })).toEqual({
      act: true,
      tickAfterMs: 3000,
    });
  });
});
