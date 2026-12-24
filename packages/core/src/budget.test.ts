import { describe, expect, it } from 'vitest';
import {
  BudgetExceededError,
  FairSlots,
  MAIL_SERVER_MEMORY,
  mailServerMemory,
  memoryShare,
  SharedBudget,
  SlotTimeoutError,
  usableMemory,
} from './budget.ts';

const MB = 1024 * 1024;

describe('SharedBudget', () => {
  it('refuses past the share of one owner and leaves the others theirs', () => {
    const budget = new SharedBudget({ what: 'mail', perOwner: 100 * MB, total: 250 * MB });
    const a = budget.lease('a');
    const again = budget.lease('a');
    a.add(60 * MB);
    expect(() => again.add(50 * MB)).toThrow(BudgetExceededError);
    again.add(40 * MB);
    budget.lease('b').add(100 * MB);
    expect(() => budget.lease('c').add(60 * MB)).toThrow(/the server holds/);
    a.release();
    a.release();
    expect(budget.heldBy('a')).toBe(40 * MB);
    budget.lease('c').add(60 * MB);
    expect(budget.heldBy()).toBe(200 * MB);
  });

  it('a released lease takes nothing more', () => {
    const budget = new SharedBudget({ what: 'mail', perOwner: 10, total: 10 });
    const l = budget.lease('a');
    l.release();
    expect(() => l.add(1)).toThrow(BudgetExceededError);
    expect(budget.heldBy()).toBe(0);
  });
});

describe('the memory of mail servers, from what the process may use', () => {
  const GB = 1024 * MB;
  const share = (constrained: number | undefined, machine: number) =>
    memoryShare(MAIL_SERVER_MEMORY, usableMemory(constrained, machine).bytes);

  it('takes a quarter of a container of 1 GB, a third of it for a user', () => {
    expect(usableMemory(GB, 16 * GB)).toEqual({ bytes: GB, from: 'container' });
    expect(share(GB, 16 * GB)).toEqual({ total: 256 * MB, perOwner: Math.floor((256 * MB) / 3) });
  });

  it('stops at 768 MB, with 8 GB in the container or the machine', () => {
    expect(share(8 * GB, 64 * GB)).toEqual({ total: 768 * MB, perOwner: 256 * MB });
    expect(share(0, 8 * GB)).toEqual({ total: 768 * MB, perOwner: 256 * MB });
  });

  it('reads the machine when there is no limit, however Node says it', () => {
    for (const none of [0, undefined, 2 ** 63, 2 ** 64, Number.POSITIVE_INFINITY])
      expect(usableMemory(none, 2 * GB)).toEqual({ bytes: 2 * GB, from: 'machine' });
    expect(share(undefined, 2 * GB).total).toBe(512 * MB);
  });

  it('keeps 128 MB, and 64 MB for a user, on the smallest machines', () => {
    expect(share(256 * MB, 4 * GB)).toEqual({ total: 128 * MB, perOwner: 64 * MB });
  });

  it('the budget of the process is made from it', () => {
    expect(mailServerMemory.total).toBe(memoryShare(MAIL_SERVER_MEMORY).total);
  });

  it('one mail of 150 MB passes alone where a user has less, not a second one beside it', () => {
    const budget = new SharedBudget({
      what: 'mail',
      total: 128 * MB,
      perOwner: 64 * MB,
      alone: 160 * MB,
      small: 64 * 1024,
    });
    // a hundred quiet connections, a few bytes each
    for (let i = 0; i < 100; i++) budget.lease(`u${i}`).add(1_000);
    const mail = budget.lease('a');
    for (let i = 0; i < 150; i++) mail.add(MB);
    const second = budget.lease('b');
    second.add(60 * 1024);
    expect(() => second.add(MB)).toThrow(BudgetExceededError);
    expect(() => mail.add(20 * MB)).toThrow(BudgetExceededError);
    mail.release();
    second.add(MB);
  });
});

describe('FairSlots', () => {
  it('one owner with a long line does not keep the next place from another', async () => {
    const slots = new FairSlots({ total: 3, perOwner: 2 });
    const order: string[] = [];
    const releases: Array<() => void> = [];
    const ask = (owner: string) =>
      void slots.acquire(owner).then((release) => {
        order.push(owner);
        releases.push(release);
      });
    for (let i = 0; i < 20; i++) ask('greedy');
    await Promise.resolve();
    expect(slots.inUse('greedy')).toBe(2);
    ask('b');
    ask('c');
    await new Promise((r) => setImmediate(r));
    expect(order).toEqual(['greedy', 'greedy', 'b']);
    releases.shift()?.();
    await new Promise((r) => setImmediate(r));
    expect(order.at(-1)).toBe('c');
    while (releases.length > 0) {
      releases.shift()?.();
      await new Promise((r) => setImmediate(r));
    }
    expect(order.filter((o) => o === 'greedy')).toHaveLength(20);
    expect(slots.inUse()).toBe(0);
  });

  it('gives up after the time to wait, and the place goes to the next', async () => {
    const slots = new FairSlots({ total: 1, perOwner: 1 });
    const release = await slots.acquire('a');
    await expect(slots.acquire('b', 5)).rejects.toThrow(SlotTimeoutError);
    expect(slots.waiting('b')).toBe(0);
    release();
    release();
    await expect(slots.run('b', async () => 'ok')).resolves.toBe('ok');
    expect(slots.inUse()).toBe(0);
  });
});
