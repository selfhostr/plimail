import { describe, expect, it } from 'vitest';
import { MEMBERSHIP_CHECK_INTERVAL_MS } from './counts.ts';
import { EMPTY, FakeMailbox, runSync } from './fakeMailbox.testkit.ts';
import {
  type CachedFolder,
  type CachedMessage,
  type FlagResyncState,
  NO_FLAG_RESYNC,
  planFolderSync,
  planSyncQueries,
  type ServerCapabilities,
  type ServerFolder,
} from './plan.ts';

const NOW = 1_800_000_000_000;
const QRESYNC: ServerCapabilities = { condstore: true, qresync: true };
const CONDSTORE: ServerCapabilities = { condstore: true, qresync: false };
const PLAIN: ServerCapabilities = { condstore: false, qresync: false };

function msgs(entries: Array<[number, string[], bigint | null]>): Map<number, CachedMessage> {
  return new Map(entries.map(([uid, flags, modseq]) => [uid, { flags, modseq }]));
}

function cache(over: Partial<CachedFolder>): CachedFolder {
  return {
    uidValidity: 7,
    uidNext: 11,
    highestModSeq: 100n,
    lastMembershipCheckAt: NOW - 1000,
    messages: new Map(),
    ...over,
  };
}

function uidsOf(c: CachedFolder): number[] {
  return [...c.messages.keys()].sort((a, b) => a - b);
}

describe('initial sync', () => {
  it('plans nothing for an empty folder and records it as verified', () => {
    const box = new FakeMailbox();
    const { plan, queries } = runSync(EMPTY, box, QRESYNC, NOW);
    expect(queries).toMatchObject({ mode: 'initial', searchAll: false, changedSince: null, flagScan: null });
    expect(plan).toMatchObject({
      deleteUids: [],
      flagUpdates: [],
      fetchBatches: [],
      membershipVerified: true,
    });
    expect(plan.next).toEqual({
      uidValidity: 1000,
      uidNext: 1,
      highestModSeq: 1n,
      lastMembershipCheckAt: NOW,
    });
  });

  it('reads the UID set and fetches headers in batches, newest first', () => {
    const box = new FakeMailbox();
    for (let i = 0; i < 250; i++) box.append();
    for (const uid of [10, 11, 12]) box.expunge(uid);
    const {
      plan,
      queries,
      cache: after,
    } = runSync(EMPTY, box, CONDSTORE, NOW, {
      batchSize: 100,
      flagWindow: 50,
      fullFlagScanMax: 2000,
    });
    expect(queries.searchAll).toBe(true);
    expect(plan.fetchBatches.map((b) => b.uids.length)).toEqual([100, 100, 47]);
    expect(plan.fetchBatches[0]?.set).toBe('151:250');
    expect(plan.fetchBatches[2]?.set).toBe('1:9,13:50');
    expect(uidsOf(after)).toEqual(box.allUids());
    expect(after.highestModSeq).toBe(box.highestModSeq);
  });

  it('resumes an interrupted initial sync without refetching what it already has', () => {
    const box = new FakeMailbox();
    for (let i = 0; i < 5; i++) box.append();
    const partial: CachedFolder = {
      ...EMPTY,
      uidValidity: box.uidValidity,
      messages: msgs([
        [5, [], 6n],
        [4, [], 5n],
      ]),
    };
    box.setFlags(5, ['\\Seen']);
    const { plan, queries } = runSync(partial, box, CONDSTORE, NOW);
    expect(queries.mode).toBe('initial');
    expect(queries.flagScan).toBe('4:5');
    expect(plan.fetchBatches.flatMap((b) => b.uids)).toEqual([3, 2, 1]);
    expect(plan.flagUpdates).toEqual([{ uid: 5, flags: ['\\Seen'], modseq: box.highestModSeq }]);
  });
});

describe('resets', () => {
  const cached = cache({ messages: msgs([[3, [], 50n]]) });

  it('drops the cache when UIDVALIDITY changes', () => {
    const q = planSyncQueries(
      cached,
      { uidValidity: 8, uidNext: 2, exists: 1, highestModSeq: 1n },
      QRESYNC,
      NOW,
    );
    expect(q).toMatchObject({
      resetReason: 'uidvalidity-changed',
      mode: 'initial',
      searchAll: true,
      flagScan: null,
    });
  });

  it('treats a modseq going backwards as a resync, not as "nothing changed"', () => {
    const q = planSyncQueries(
      cached,
      { uidValidity: 7, uidNext: 11, exists: 1, highestModSeq: 99n },
      QRESYNC,
      NOW,
    );
    expect(q).toMatchObject({ resetReason: 'modseq-regressed', changedSince: null, searchAll: true });
  });

  it('treats a row newer than the server as a regression, even below the watermark', () => {
    // A sync wrote uid 3 at modseq 105 and stopped before recording its checkpoint (100).
    const crashed = cache({ messages: msgs([[3, ['\\Seen'], 105n]]) });
    const q = planSyncQueries(
      crashed,
      { uidValidity: 7, uidNext: 11, exists: 1, highestModSeq: 100n },
      QRESYNC,
      NOW,
    );
    expect(q.resetReason).toBe('modseq-regressed');
    const fine = planSyncQueries(
      crashed,
      { uidValidity: 7, uidNext: 11, exists: 1, highestModSeq: 105n },
      QRESYNC,
      NOW,
    );
    expect(fine.resetReason).toBeNull();
  });

  it('treats UIDNEXT going backwards as a resync', () => {
    const q = planSyncQueries(
      cached,
      { uidValidity: 7, uidNext: 10, exists: 1, highestModSeq: 100n },
      QRESYNC,
      NOW,
    );
    expect(q.resetReason).toBe('uidnext-regressed');
  });

  it('treats rows of an unknown epoch as void', () => {
    const q = planSyncQueries(
      cache({ uidValidity: null, messages: msgs([[1, [], null]]) }),
      { uidValidity: 7, uidNext: 11, exists: 0, highestModSeq: null },
      PLAIN,
      NOW,
    );
    expect(q.resetReason).toBe('uidvalidity-unknown');
  });

  it('refetches everything after a rebuild and a restore', () => {
    for (const disaster of ['rebuild', 'restore'] as const) {
      const box = new FakeMailbox();
      for (let i = 0; i < 4; i++) box.append();
      let c = runSync(EMPTY, box, QRESYNC, NOW).cache;
      if (disaster === 'rebuild') box.rebuild();
      else box.restore(0);
      box.append(['\\Seen']);
      const run = runSync(c, box, QRESYNC, NOW + 1);
      expect(run.plan.resetCache, disaster).toBe(true);
      c = run.cache;
      expect(uidsOf(c), disaster).toEqual(box.allUids());
      expect(c.messages.get(box.uidNext - 1)?.flags, disaster).toEqual(['\\Seen']);
    }
  });
});

describe('incremental sync with CONDSTORE', () => {
  it('skips everything when nothing changed and the membership check is recent', () => {
    const cached = cache({ messages: msgs([[3, [], 50n]]) });
    const server: ServerFolder = { uidValidity: 7, uidNext: 11, exists: 1, highestModSeq: 100n };
    const q = planSyncQueries(cached, server, QRESYNC, NOW);
    expect(q).toMatchObject({ changedSince: null, searchNew: null, flagScan: null, searchAll: false });
    const plan = planFolderSync({ cached, server, queries: q, answers: {}, now: NOW });
    expect(plan).toMatchObject({
      kind: 'plan',
      fetchBatches: [],
      flagUpdates: [],
      membershipVerified: false,
    });
  });

  it('asks for changes since the watermark with VANISHED on QRESYNC only', () => {
    const cached = cache({});
    const server: ServerFolder = { uidValidity: 7, uidNext: 11, exists: 0, highestModSeq: 120n };
    expect(planSyncQueries(cached, server, QRESYNC, NOW)).toMatchObject({
      changedSince: 100n,
      vanished: true,
    });
    expect(planSyncQueries(cached, server, CONDSTORE, NOW)).toMatchObject({
      changedSince: 100n,
      vanished: false,
    });
  });

  it('applies VANISHED (EARLIER) ranges to cached rows only', () => {
    const cached = cache({
      messages: msgs([
        [2, [], 10n],
        [5, [], 11n],
        [6, [], 12n],
        [9, [], 13n],
      ]),
    });
    const server: ServerFolder = { uidValidity: 7, uidNext: 11, exists: 1, highestModSeq: 130n };
    const queries = planSyncQueries(cached, server, QRESYNC, NOW);
    const plan = planFolderSync({
      cached,
      server,
      queries,
      answers: { changed: [], vanished: '1:6,8' },
      now: NOW,
    });
    expect(plan).toMatchObject({ kind: 'plan', deleteUids: [2, 5, 6] });
  });

  it('updates flags, ignores an answer older than what is cached, and fetches unknown UIDs', () => {
    const cached = cache({
      messages: msgs([
        [1, ['\\Seen'], 90n],
        [2, [], 105n],
        [3, ['\\Flagged'], 90n],
      ]),
    });
    const server: ServerFolder = { uidValidity: 7, uidNext: 11, exists: 4, highestModSeq: 130n };
    const queries = planSyncQueries(cached, server, CONDSTORE, NOW);
    const changed = [
      { uid: 1, flags: [], modseq: 110n },
      { uid: 2, flags: ['\\Seen'], modseq: 104n },
      { uid: 3, flags: ['\\Flagged'], modseq: 111n },
      { uid: 4, flags: [], modseq: 112n },
    ];
    const plan = planFolderSync({ cached, server, queries, answers: { changed }, now: NOW });
    expect(plan).toMatchObject({
      kind: 'plan',
      flagUpdates: [{ uid: 1, flags: [], modseq: 110n }],
      fetchBatches: [{ set: '4', uids: [4] }],
    });
  });

  it('looks for new UIDs by UID SEARCH even when CHANGEDSINCE says nothing changed', () => {
    const cached = cache({ messages: msgs([[3, [], 50n]]) });
    const server: ServerFolder = { uidValidity: 7, uidNext: 13, exists: 2, highestModSeq: 100n };
    const queries = planSyncQueries(cached, server, CONDSTORE, NOW);
    expect(queries.searchNew).toEqual([11, 12]);
    const plan = planFolderSync({ cached, server, queries, answers: { newUids: [12] }, now: NOW });
    expect(plan).toMatchObject({ kind: 'plan', fetchBatches: [{ uids: [12] }] });
  });

  it('accepts a UIDNEXT gap: allocated UIDs that hold no message', () => {
    const box = new FakeMailbox();
    box.append();
    let c = runSync(EMPTY, box, CONDSTORE, NOW).cache;
    box.burnUid();
    box.burnUid();
    box.append();
    const run = runSync(c, box, CONDSTORE, NOW + 1);
    c = run.cache;
    expect(run.reentered).toBe(false);
    expect(uidsOf(c)).toEqual([1, 4]);
  });
});

describe('expunges the answers do not report', () => {
  it('re-reads the UID set when a message was expunged and another added', () => {
    const box = new FakeMailbox();
    for (let i = 0; i < 3; i++) box.append();
    let c = runSync(EMPTY, box, CONDSTORE, NOW).cache;
    box.expunge(2);
    box.append();
    const run = runSync(c, box, CONDSTORE, NOW + 1);
    c = run.cache;
    expect(run.reentered).toBe(true);
    expect(run.plan.deleteUids).toEqual([2]);
    expect(uidsOf(c)).toEqual([1, 3, 4]);
  });

  it('does not take equal counts as proof: a hole plus an expunge waits for the periodic check', () => {
    const box = new FakeMailbox();
    for (let i = 0; i < 5; i++) box.append();
    const synced = runSync(EMPTY, box, CONDSTORE, NOW).cache;
    const holed = new Map(synced.messages);
    holed.delete(3);
    box.expunge(5);
    const c = { ...synced, messages: holed };

    const soon = runSync(c, box, CONDSTORE, NOW + 1000);
    expect(soon.plan.membershipVerified).toBe(false);
    expect(soon.cache.lastMembershipCheckAt).toBe(NOW);
    expect(uidsOf(soon.cache)).toEqual([1, 2, 4, 5]);

    const later = runSync(soon.cache, box, CONDSTORE, NOW + MEMBERSHIP_CHECK_INTERVAL_MS);
    expect(later.queries.searchAll).toBe(true);
    expect(later.plan.membershipVerified).toBe(true);
    expect(uidsOf(later.cache)).toEqual([1, 2, 3, 4]);
  });

  it('asks for the UID set when the flag scan misses a cached UID', () => {
    const cached = cache({
      highestModSeq: null,
      messages: msgs([
        [1, [], null],
        [2, [], null],
      ]),
    });
    const server: ServerFolder = { uidValidity: 7, uidNext: 11, exists: 2, highestModSeq: null };
    const queries = planSyncQueries(cached, server, PLAIN, NOW);
    expect(queries.flagScan).toBe('1:2');
    const answers = { flags: [{ uid: 1, flags: [], modseq: null }] };
    expect(planFolderSync({ cached, server, queries, answers, now: NOW })).toEqual({
      kind: 'need-membership',
      reason: 'flag-scan-missing-uids',
    });
  });
});

describe('server without CONDSTORE', () => {
  it('scans flags of the newest cached messages, and of all of them on a membership check', () => {
    const messages = msgs(Array.from({ length: 10 }, (_, i): [number, string[], null] => [i + 1, [], null]));
    const server: ServerFolder = { uidValidity: 7, uidNext: 11, exists: 10, highestModSeq: null };
    const options = { batchSize: 100, flagWindow: 3, fullFlagScanMax: 10 };
    const recent = planSyncQueries(cache({ highestModSeq: null, messages }), server, PLAIN, NOW, options);
    expect(recent).toMatchObject({ changedSince: null, searchAll: false, flagScan: '8:10' });
    const due = planSyncQueries(
      cache({ highestModSeq: null, messages, lastMembershipCheckAt: null }),
      server,
      PLAIN,
      NOW,
      options,
    );
    expect(due).toMatchObject({ searchAll: true, flagScan: '1:10' });
    const big = planSyncQueries(
      cache({ highestModSeq: null, messages, lastMembershipCheckAt: null }),
      server,
      PLAIN,
      NOW,
      {
        ...options,
        fullFlagScanMax: 9,
      },
    );
    expect(big.flagScan).toBe('8:10');
  });

  describe('flag resync with a kept state', () => {
    const MIN = 60_000;
    const options = {
      batchSize: 100,
      flagWindow: 50,
      fullFlagScanMax: 2000,
      flagSlice: 5000,
      recentFlagEveryMs: 10 * MIN,
      fullFlagEveryMs: 6 * 60 * MIN,
    };
    const messages = new Map<number, CachedMessage>(
      Array.from({ length: 12000 }, (_, i): [number, CachedMessage] => [i + 1, { flags: [], modseq: null }]),
    );
    const server: ServerFolder = { uidValidity: 7, uidNext: 12001, exists: 12000, highestModSeq: null };
    const at = (now: number, state: FlagResyncState) =>
      planSyncQueries(
        cache({ highestModSeq: null, messages, lastMembershipCheckAt: now - 1000 }),
        server,
        PLAIN,
        now,
        options,
        state,
      );

    it('walks the whole folder a slice per sync, keeping the newest fresh, then rests', () => {
      const first = at(NOW, NO_FLAG_RESYNC);
      expect(first.flagScan).toBe('7001:12000');
      expect(first.flagResync).toEqual({ recentAt: NOW, fullBelow: 7001, fullAt: NOW });
      const second = at(NOW + MIN, first.flagResync as FlagResyncState);
      expect(second.flagScan).toBe('2001:7000,11951:12000');
      expect(second.flagResync).toEqual({ recentAt: NOW, fullBelow: 2001, fullAt: NOW });
      const third = at(NOW + 2 * MIN, second.flagResync as FlagResyncState);
      expect(third.flagScan).toBe('1:2000,11951:12000');
      expect(third.flagResync).toEqual({ recentAt: NOW, fullBelow: null, fullAt: NOW });
      // between passes: the newest window each sync, the newest slice every ten minutes
      const quiet = at(NOW + 3 * MIN, third.flagResync as FlagResyncState);
      expect(quiet.flagScan).toBe('11951:12000');
      expect(quiet.flagResync).toEqual(third.flagResync);
      const recent = at(NOW + 11 * MIN, quiet.flagResync as FlagResyncState);
      expect(recent.flagScan).toBe('7001:12000');
      expect(recent.flagResync).toEqual({ recentAt: NOW + 11 * MIN, fullBelow: null, fullAt: NOW });
      const again = at(NOW + 6 * 60 * MIN, recent.flagResync as FlagResyncState);
      expect(again.flagScan).toBe('7001:12000');
      expect(again.flagResync).toMatchObject({ fullBelow: 7001, fullAt: NOW + 6 * 60 * MIN });
    });

    it('ends a pass whose remaining rows are gone, and keeps no state without one or with a modseq', () => {
      const gone = at(NOW + MIN, { recentAt: NOW, fullBelow: 1, fullAt: NOW });
      expect(gone.flagScan).toBe('11951:12000');
      expect(gone.flagResync).toEqual({ recentAt: NOW, fullBelow: null, fullAt: NOW });
      const none = planSyncQueries(cache({ highestModSeq: null, messages }), server, PLAIN, NOW, options);
      expect(none).toMatchObject({ flagScan: '11951:12000', flagResync: null });
      const modseq = planSyncQueries(
        cache({ highestModSeq: 5n, messages }),
        { ...server, highestModSeq: 6n },
        CONDSTORE,
        NOW,
        options,
        NO_FLAG_RESYNC,
      );
      expect(modseq).toMatchObject({ flagScan: null, flagResync: null, changedSince: 5n });
    });

    it('picks up a star set elsewhere on old mail within one pass', () => {
      const box = new FakeMailbox();
      for (let i = 0; i < 300; i++) box.append();
      const small = { ...options, flagWindow: 5, flagSlice: 100, fullFlagScanMax: 10 };
      let run = runSync(EMPTY, box, PLAIN, NOW, small);
      let state: FlagResyncState = NO_FLAG_RESYNC;
      box.setFlags(3, ['\\Flagged']);
      const seen: number[] = [];
      for (let i = 1; i <= 3; i++) {
        run = runSync(run.cache, box, PLAIN, NOW + i * MIN, small, { flagState: state });
        state = run.queries.flagResync as FlagResyncState;
        if (run.cache.messages.get(3)?.flags.includes('\\Flagged')) seen.push(i);
      }
      expect(seen).toEqual([3]);
    });
  });

  it('ignores a modseq the server reports when CONDSTORE is not enabled', () => {
    const q = planSyncQueries(
      cache({}),
      { uidValidity: 7, uidNext: 11, exists: 0, highestModSeq: 200n },
      PLAIN,
      NOW,
    );
    expect(q).toMatchObject({ condstore: false, changedSince: null });
  });
});

describe('guards', () => {
  const cached = cache({
    messages: msgs([
      [1, [], 1n],
      [12, [], 1n],
    ]),
    lastMembershipCheckAt: null,
  });
  const server: ServerFolder = { uidValidity: 7, uidNext: 11, exists: 1, highestModSeq: 100n };
  const queries = planSyncQueries(cached, server, QRESYNC, NOW);

  it('refuses to plan with an answer missing rather than reading it as no change', () => {
    expect(() => planFolderSync({ cached, server, queries, answers: {}, now: NOW })).toThrow(/allUids/);
  });

  it('retries when the UID set does not describe the selected mailbox', () => {
    for (const allUids of [[1, 2], [11], [1, 1]]) {
      expect(
        planFolderSync({ cached, server, queries, answers: { allUids }, now: NOW }),
        String(allUids),
      ).toEqual({
        kind: 'retry',
        reason: 'membership-inconsistent',
      });
    }
  });

  it('never prunes a row written while the sync ran, but prunes older rows above UIDNEXT', () => {
    const moved = cache({
      messages: new Map([
        [1, { flags: [], modseq: 1n }],
        [12, { flags: [], modseq: 1n, writtenAt: NOW }],
      ]),
      lastMembershipCheckAt: null,
    });
    const plan = planFolderSync({ cached: moved, server, queries, answers: { allUids: [1] }, now: NOW });
    expect(plan).toMatchObject({ kind: 'plan', deleteUids: [], membershipVerified: true });
    const ghost = planFolderSync({ cached, server, queries, answers: { allUids: [1] }, now: NOW });
    expect(ghost).toMatchObject({ kind: 'plan', deleteUids: [12] });
  });

  it('rejects a malformed UID from the server', () => {
    const q = planSyncQueries(cache({}), { ...server, uidNext: 12, exists: 0 }, QRESYNC, NOW);
    expect(() =>
      planFolderSync({ cached: cache({}), server, queries: q, answers: { newUids: [0] }, now: NOW }),
    ).toThrow(/Invalid UID/);
  });
});
