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
    const waiting = slots.acquire('a', gone.signal);
    const next = slots.acquire('b');
    gone.abort();
    expect(await waiting).toBeNull();
    held?.();
    expect(await next).toBeTypeOf('function');
    expect(await slots.acquire('a', gone.signal)).toBeNull();
  });
});
