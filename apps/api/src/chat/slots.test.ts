import { describe, expect, it } from 'vitest';
import { Slots } from './slots.ts';

const settled = async (p: Promise<unknown>) => {
  let done = false;
  void p.then(() => {
    done = true;
  });
  await new Promise((r) => setImmediate(r));
  return done;
};

describe('Slots', () => {
  it('holds a user to their places, lets the others by, and gives a place back once', async () => {
    const slots = new Slots({ perUser: 2, total: 3, waitingPerUser: 1 });
    const [one] = [await slots.acquire('a'), await slots.acquire('a')];
    const third = slots.acquire('a');
    expect(await settled(third)).toBe(false);
    // One more waiting is too many; another user has a place at once, then nobody has.
    expect(await slots.acquire('a')).toBeNull();
    const other = await slots.acquire('b');
    const late = slots.acquire('c');
    expect(await settled(late)).toBe(false);
    one?.();
    one?.();
    expect(await third).toBeTypeOf('function');
    expect(await settled(late)).toBe(false);
    other?.();
    expect(await late).toBeTypeOf('function');
  });

  it('forgets who gave up waiting', async () => {
    const slots = new Slots({ perUser: 1, total: 1, waitingPerUser: 5 });
    const held = await slots.acquire('a');
    const gone = new AbortController();
    const waiting = slots.acquire('a', { signal: gone.signal });
    const next = slots.acquire('b');
    gone.abort();
    expect(await waiting).toBeNull();
    held?.();
    expect(await next).toBeTypeOf('function');
    expect(await slots.acquire('a', { signal: gone.signal })).toBeNull();
  });

  it('bounds the weight of a user and of all, and lets a lighter one by', async () => {
    const slots = new Slots({ perUser: 9, total: 9, waitingPerUser: 9, userWeight: 5, totalWeight: 7 });
    const first = await slots.acquire('a', { weight: 4 });
    const heavy = slots.acquire('a', { weight: 2 });
    expect(await settled(heavy)).toBe(false);
    expect(await slots.acquire('a', { weight: 1 })).toBeTypeOf('function');
    const other = slots.acquire('b', { weight: 3 });
    expect(await settled(other)).toBe(false);
    first?.();
    expect(await heavy).toBeTypeOf('function');
    expect(await other).toBeTypeOf('function');
  });

  it('gives one more place to who waited long enough, only while many are free', async () => {
    const slots = new Slots({
      perUser: 1,
      total: 4,
      waitingPerUser: 9,
      overflow: { afterMs: 50, below: 3 },
    });
    await slots.acquire('a');
    const started = Date.now();
    const more = [slots.acquire('a'), slots.acquire('a'), slots.acquire('a')];
    expect(await settled(more[0] as Promise<unknown>)).toBe(false);
    await Promise.all(more.slice(0, 2));
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
    await new Promise((r) => setTimeout(r, 100));
    // Three are taken: the last place is for the others.
    expect(await settled(more[2] as Promise<unknown>)).toBe(false);
    expect(await slots.acquire('b')).toBeTypeOf('function');
  });

  it('says no to who waited the longest wait, and gives them nothing later', async () => {
    const slots = new Slots({ perUser: 1, total: 1, waitingPerUser: 5, maxWaitMs: 50 });
    const held = await slots.acquire('a');
    expect(await slots.acquire('b')).toBeNull();
    held?.();
    expect(await slots.acquire('c')).toBeTypeOf('function');
  });
});
