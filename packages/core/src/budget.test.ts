import { describe, expect, it } from 'vitest';
import { BudgetExceededError, FairSlots, SharedBudget, SlotTimeoutError } from './budget.ts';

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
