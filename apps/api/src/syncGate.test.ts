import { describe, expect, it } from 'vitest';
import { SyncGate } from './syncGate.ts';

describe('SyncGate', () => {
  it('merges calls made while a run is under way, then holds the cooldown after it', async () => {
    let t = 1_000;
    const gate = new SyncGate(60_000, () => t);
    let runs = 0;
    let release: () => void = () => {};
    const run = () => {
      runs++;
      return new Promise<void>((r) => {
        release = r;
      });
    };

    expect(gate.request('a', run)).toBe('started');
    expect(gate.request('a', run)).toBe('merged');
    expect(gate.request('a', run)).toBe('merged');
    expect(gate.request('b', async () => {})).toBe('started'); // another account is its own key
    expect(runs).toBe(1);

    release();
    await gate.idle();
    t += 59_000;
    expect(gate.request('a', run)).toBe('cooling');
    expect(runs).toBe(1);

    t += 1_001;
    expect(gate.request('a', run)).toBe('started');
    expect(runs).toBe(2);
    release();
    await gate.idle();
  });

  it('counts the cooldown from the end of a slow run, and survives a failing one', async () => {
    let t = 0;
    const gate = new SyncGate(10_000, () => t);
    const errors: unknown[] = [];
    gate.request(
      'a',
      async () => {
        t += 50_000; // the run lasts longer than the cooldown
        throw new Error('boom');
      },
      (e) => errors.push(e),
    );
    await gate.idle();
    expect(errors).toHaveLength(1);
    expect(gate.request('a', async () => {})).toBe('cooling');
    t += 10_000;
    expect(gate.request('a', async () => {})).toBe('started');
  });
});
