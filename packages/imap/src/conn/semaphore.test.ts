import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyedSemaphore } from './semaphore.ts';

describe('KeyedSemaphore', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('admits up to max per key, then FIFO', async () => {
    const s = new KeyedSemaphore(2);
    const r1 = await s.acquire('h');
    await s.acquire('h');
    await s.acquire('other');
    const order: number[] = [];
    const p3 = s.acquire('h').then((r) => {
      order.push(3);
      return r;
    });
    const p4 = s.acquire('h').then((r) => {
      order.push(4);
      return r;
    });
    expect(s.inUse('h')).toBe(2);
    expect(s.waiting('h')).toBe(2);
    r1();
    r1(); // a second call is a no-op
    await p3;
    expect(order).toEqual([3]);
    expect(s.inUse('h')).toBe(2);
    (await p3)();
    await p4;
    expect(order).toEqual([3, 4]);
  });

  it('times out a waiter and forgets it', async () => {
    const s = new KeyedSemaphore(1);
    const r = await s.acquire('h');
    const p = s.acquire('h', 1000, 'Background connection admission timed out');
    const check = expect(p).rejects.toThrow('Background connection admission timed out');
    await vi.advanceTimersByTimeAsync(1000);
    await check;
    expect(s.waiting('h')).toBe(0);
    r();
    expect(s.inUse('h')).toBe(0);
  });

  it('run releases on throw', async () => {
    const s = new KeyedSemaphore(1);
    await expect(s.run('h', () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(s.inUse('h')).toBe(0);
  });
});
