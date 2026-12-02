import { describe, expect, it } from 'vitest';
import { WALK_FIRST_TURN_BATCHES, walkNewestFirst } from './walk.ts';

/** Folders of `batches` header batches each, synced as folderSync does: stopped at a batch boundary. */
function folders(batches: Record<string, number>) {
  const left = { ...batches };
  const order: string[] = [];
  const sync = async (folder: string, signal: AbortSignal, onBatch: () => void) => {
    for (;;) {
      if ((left[folder] ?? 0) === 0) return { complete: true };
      if (signal.aborted) return { complete: false };
      left[folder] = (left[folder] ?? 0) - 1;
      order.push(folder);
      onBatch();
    }
  };
  return { sync, order, left };
}

describe('walkNewestFirst', () => {
  it("gives every folder its newest batch before any folder's second, then the rest in turns", async () => {
    const f = folders({ Archive: 5, Sent: 1, Work: 3 });
    await walkNewestFirst(['Archive', 'Sent', 'Work'], {
      sync: f.sync,
      batchesPerTurn: 2,
      active: () => true,
      onError: () => {},
    });
    expect(WALK_FIRST_TURN_BATCHES).toBe(1);
    expect(f.order).toEqual([
      'Archive',
      'Sent',
      'Work',
      'Archive',
      'Archive',
      'Work',
      'Work',
      'Archive',
      'Archive',
    ]);
    expect(f.left).toEqual({ Archive: 0, Sent: 0, Work: 0 });
  });

  it('drops a folder that failed or ended short on its own, and stops with the account', async () => {
    const errors: string[] = [];
    const seen: string[] = [];
    let active = true;
    await walkNewestFirst(['Bad', 'Held', 'Big', 'Late'], {
      sync: async (folder, _signal, onBatch) => {
        seen.push(folder);
        if (folder === 'Bad') throw new Error('gone');
        if (folder === 'Held') return { complete: false };
        onBatch();
        // the account stops while Big has more to fetch
        active = false;
        return { complete: false };
      },
      batchesPerTurn: 15,
      active: () => active,
      onError: (folder) => errors.push(folder),
    });
    expect(errors).toEqual(['Bad']);
    expect(seen).toEqual(['Bad', 'Held', 'Big']);
  });
});
