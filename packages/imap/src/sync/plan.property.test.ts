// Random mailbox histories synced through the planner: whatever happens on the server between
// syncs (new mail, expunges, flag changes, UIDNEXT gaps, rebuilds, restores) and whatever goes
// wrong during one (a crash between batches, an expunge between the answers and the FETCH),
// the cache must converge on the server and must never drop a message the server still holds.

import { describe, expect, it } from 'vitest';
import { MEMBERSHIP_CHECK_INTERVAL_MS } from './counts.ts';
import { EMPTY, FakeMailbox, rng, runSync } from './fakeMailbox.testkit.ts';
import type { CachedFolder, ServerCapabilities, SyncOptions } from './plan.ts';

const CAPS: ServerCapabilities[] = [
  { condstore: true, qresync: true },
  { condstore: true, qresync: false },
  { condstore: false, qresync: false },
];

function sortedFlags(f: readonly string[]): string[] {
  return [...f].sort();
}

function uidsOf(c: CachedFolder): number[] {
  return [...c.messages.keys()].sort((a, b) => a - b);
}

function expectSameFlags(cache: CachedFolder, box: FakeMailbox, label: string): void {
  for (const [uid, m] of box.messages) {
    const mine = cache.messages.get(uid);
    if (mine) expect(sortedFlags(mine.flags), `${label} uid ${uid}`).toEqual(sortedFlags(m.flags));
  }
}

function mutate(box: FakeMailbox, r: () => number): void {
  const ops = Math.floor(r() * 6);
  for (let i = 0; i < ops; i++) {
    const uids = box.allUids();
    const pick = () => uids[Math.floor(r() * uids.length)] as number;
    const x = r();
    if (x < 0.35) box.append(box.randomFlags(r));
    else if (x < 0.55 && uids.length) box.expunge(pick());
    else if (x < 0.8 && uids.length) box.setFlags(pick(), box.randomFlags(r));
    else if (x < 0.93) box.burnUid();
    else if (x < 0.965) box.rebuild();
    else {
      // Seen right away. A restore that later activity carries past our watermark is
      // invisible to any client (RFC 7162 requires a new UIDVALIDITY instead).
      box.restore(r());
      return;
    }
  }
}

function scenario(seed: number): void {
  const r = rng(seed);
  const caps = CAPS[seed % CAPS.length] as ServerCapabilities;
  const options: SyncOptions = {
    batchSize: 1 + Math.floor(r() * 7),
    flagWindow: 1 + Math.floor(r() * 5),
    fullFlagScanMax: 1000,
  };
  const label = `seed ${seed} ${JSON.stringify(caps)}`;
  const box = new FakeMailbox();
  for (let i = Math.floor(r() * 30); i > 0; i--) box.append(box.randomFlags(r));

  let cache: CachedFolder = EMPTY;
  let now = 1_800_000_000_000;
  for (let step = 0; step < 25; step++) {
    mutate(box, r);
    now += Math.floor(r() * 6 * 60_000);
    const before = new Set(box.allUids());
    const disturb = r();
    const run = runSync(cache, box, caps, now, options, {
      beforeFetch:
        disturb < 0.1
          ? () => {
              const uids = box.allUids();
              if (uids.length) box.expunge(uids[Math.floor(r() * uids.length)] as number);
            }
          : undefined,
      crashAfterBatches: disturb > 0.92 ? Math.floor(r() * 2) : undefined,
    });

    // Data safety: a row is deleted only for a message the server no longer holds.
    if (!run.plan.resetCache) {
      for (const uid of run.plan.deleteUids)
        expect(before.has(uid), `${label} step ${step} deleted ${uid}`).toBe(false);
    }
    cache = run.cache;
    if (run.crashed || disturb < 0.1) continue;

    const at = `${label} step ${step}`;
    // The count always agrees after a clean sync; that alone is not taken as proof of the set.
    expect(cache.messages.size, at).toBe(box.messages.size);
    if (run.plan.membershipVerified) expect(uidsOf(cache), at).toEqual(box.allUids());
    if (caps.condstore || run.queries.searchAll) expectSameFlags(cache, box, at);
    expect(cache.uidNext, at).toBe(box.uidNext);
  }

  // A quiet sync once the membership check is due must leave the cache equal to the server.
  const final = runSync(cache, box, caps, now + MEMBERSHIP_CHECK_INTERVAL_MS, options);
  expect(final.queries.searchAll, label).toBe(true);
  expect(final.plan.membershipVerified, label).toBe(true);
  expect(uidsOf(final.cache), label).toEqual(box.allUids());
  expectSameFlags(final.cache, box, `${label} final`);
}

describe('folder sync converges on the server', () => {
  it('over 600 random histories', () => {
    for (let seed = 1; seed <= 600; seed++) scenario(seed);
  }, 120_000);
});
