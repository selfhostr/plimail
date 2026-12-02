import { describe, expect, it } from 'vitest';
import { holdDestinations, MoveGuards } from './moveGuard.ts';

const at = (folder: string, uid: number) => ({ accountId: 'a', folder, uid });

describe('MoveGuards', () => {
  it('holds a UID while any hold names it, and lets go when the last one is released', () => {
    const guards = new MoveGuards();
    const first = guards.hold([at('INBOX', 5)]);
    const second = guards.hold([at('INBOX', 5)]);
    expect(guards.isHeld('a', 'INBOX', 5)).toBe(true);
    expect(guards.isHeld('a', 'INBOX', 6)).toBe(false);
    expect(guards.isHeld('b', 'INBOX', 5)).toBe(false);
    first.release();
    first.release();
    expect(guards.isHeld('a', 'INBOX', 5)).toBe(true);
    second.release();
    expect(guards.isHeld('a', 'INBOX', 5)).toBe(false);
  });

  it('gives the destination UID to every hold on the source, so the outer hold outlives the move', () => {
    const guards = new MoveGuards();
    const caller = guards.hold([at('INBOX', 5)]);
    const command = guards.hold([at('INBOX', 5)]);
    holdDestinations(command, [{ from: at('INBOX', 5), newUid: 40 }], 'Archive');
    holdDestinations(command, [{ from: at('INBOX', 9), newUid: 41 }], 'Archive');
    command.release();
    expect(guards.isHeld('a', 'Archive', 40)).toBe(true);
    expect(guards.isHeld('a', 'Archive', 41)).toBe(false);
    caller.release();
    expect(guards.isHeld('a', 'Archive', 40)).toBe(false);
    expect(guards.isHeld('a', 'INBOX', 5)).toBe(false);
  });

  it('expires a hold nobody released', () => {
    let now = 0;
    const expired: number[] = [];
    const guards = new MoveGuards({ ttlMs: 1000, now: () => now, onExpired: (n) => expired.push(n) });
    guards.hold([at('INBOX', 5), at('INBOX', 6)]);
    now = 999;
    expect(guards.isHeld('a', 'INBOX', 5)).toBe(true);
    now = 1000;
    expect(guards.isHeld('a', 'INBOX', 5)).toBe(false);
    expect(guards.isHeld('a', 'INBOX', 6)).toBe(false);
    expect(expired).toEqual([2]);
  });

  it('asks for a sync of a folder whose UIDs a sync spared, once the hold ends', () => {
    let now = 0;
    const resynced: string[] = [];
    const guards = new MoveGuards({
      ttlMs: 1000,
      now: () => now,
      resync: (accountId, folder) => resynced.push(`${accountId}/${folder}`),
    });
    const quiet = guards.hold([at('Work', 1)]);
    const busy = guards.hold([at('INBOX', 5)]);
    guards.spared('a', 'INBOX', [5]);
    quiet.release();
    expect(resynced).toEqual([]);
    busy.release();
    expect(resynced).toEqual(['a/INBOX']);

    guards.hold([at('INBOX', 7)]);
    guards.spared('a', 'INBOX', [7]);
    now = 5000;
    guards.hold([]);
    expect(resynced).toEqual(['a/INBOX', 'a/INBOX']);
  });
});
