import { describe, expect, it } from 'vitest';
import { planThreads, type ThreadInput, type ThreadLookups } from './threading.ts';

const OWN = 'me@example.com';

/** An empty mailbox: everything the plan learns comes from the batch itself. */
function emptyStore(): ThreadLookups & { calls: number } {
  const store = {
    calls: 0,
    async byMessageIds() {
      store.calls++;
      return [];
    },
    async usedThreadIds() {
      store.calls++;
      return [];
    },
    async bySubject() {
      store.calls++;
      return [];
    },
    async ownAddresses() {
      return new Set([OWN]);
    },
  };
  return store;
}

const base = Date.now() - 86_400_000;
const msg = (i: number, o: Partial<ThreadInput>): ThreadInput => ({
  messageId: `<m${i}@x>`,
  references: null,
  inReplyTo: null,
  subject: 'Re: Status',
  fromEmail: i % 2 ? OWN : 'anna@partner.com',
  to: [{ email: i % 2 ? 'anna@partner.com' : OWN }],
  cc: [],
  isBulk: false,
  date: new Date(base + i * 1000),
  ...o,
});

/** The shapes that used to cost a pass over the batch per row. */
const shapes: Record<string, (n: number) => ThreadInput[]> = {
  // One long thread, newest first: every reply waits for a parent that comes later.
  'replies before their parents': (n) =>
    Array.from({ length: n }, (_, k) => {
      const i = n - 1 - k;
      return msg(i, i === 0 ? {} : { references: `<m0@x> <m${i - 1}@x>`, inReplyTo: `<m${i - 1}@x>` });
    }),
  // A client that drops the headers: the subject fallback over a growing exchange.
  'header-less exchange': (n) =>
    Array.from({ length: n }, (_, i) => msg(i, { subject: i ? 'Re: Status' : 'Status' })),
  // Many small threads, each root arriving after its two replies.
  'many late roots': (n) =>
    Array.from({ length: n }, (_, i) => {
      const t = Math.floor(i / 3);
      const pos = i % 3;
      if (pos === 2) return msg(i, { messageId: `<root${t}@x>`, subject: `Topic ${t}` });
      return msg(i, { subject: `Re: Topic ${t}`, references: `<root${t}@x>` });
    }),
};

describe('planThreads stays linear', () => {
  for (const [name, make] of Object.entries(shapes)) {
    it(`${name}: 50 000 messages in one batch`, { timeout: 60_000 }, async () => {
      const time = async (n: number) => {
        const rows = make(n);
        const store = emptyStore();
        const t0 = performance.now();
        const plan = await planThreads(store, rows);
        const ms = performance.now() - t0;
        expect(plan.threadIds).toHaveLength(n);
        expect(store.calls).toBeLessThanOrEqual(3 + new Set(rows.map((r) => r.subject)).size);
        return { ms, plan, rows };
      };
      await time(5_000); // warm-up
      const small = await time(5_000);
      const large = await time(50_000);
      // Ten times the rows: a linear plan takes about ten times as long, a quadratic one a hundred.
      expect(large.ms).toBeLessThan(Math.max(small.ms, 20) * 35);
      expect(large.ms).toBeLessThan(15_000);
      if (name !== 'many late roots') expect(new Set(large.plan.threadIds).size).toBe(1);
      else expect(new Set(large.plan.threadIds).size).toBe(Math.ceil(50_000 / 3));
    });
  }
});
