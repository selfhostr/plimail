import { describe, expect, it } from 'vitest';
import { uploadSlots } from './fileTransfer.ts';

const GB = 1024 ** 3;
const FILE = 25 * 1024 * 1024;

/** How many files of 25 MB start at once, `each` by every one of `people`, on a machine of that memory. */
async function started(memory: number, people: number, each: number): Promise<number[]> {
  const slots = uploadSlots(memory);
  const got = Array.from({ length: people }, () => 0);
  for (let p = 0; p < people; p++) {
    for (let i = 0; i < each; i++) {
      void slots.acquire(`u${p}`, { weight: FILE }).then((release) => {
        if (release) got[p] = (got[p] ?? 0) + 1;
      });
    }
  }
  await new Promise((r) => setImmediate(r));
  return got;
}

describe('the memory for uploads follows the machine', () => {
  it.each([
    // One person has their five files; the 128 MiB hold no more large ones, whatever the number of people.
    ['1 GB', GB, [5, 0, 0]],
    // The same floor on a smaller one.
    ['512 MB', GB / 2, [5, 0, 0]],
    // An eighth of 2 GB: 256 MiB.
    ['2 GB', 2 * GB, [5, 5, 0]],
    // Half a gigabyte: a third of it each.
    ['8 GB', 8 * GB, [6, 6, 6]],
    ['64 GB', 64 * GB, [6, 6, 6]],
  ])('%s', async (_name, memory, expected) => {
    expect(await started(memory, 3, 7)).toEqual(expected);
  });

  it('a small file still passes on 1 GB beside five large ones, and one of 100 MB alone', async () => {
    const slots = uploadSlots(GB);
    for (let i = 0; i < 5; i++) await slots.acquire('a', { weight: FILE });
    expect(await slots.acquire('b', { weight: 1024 * 1024 })).toBeTypeOf('function');
    expect(await uploadSlots(GB).acquire('a', { weight: 100 * 1024 * 1024 })).toBeTypeOf('function');
  });
});
