import { describe, expect, it } from 'vitest';
import { MEMBERSHIP_CHECK_INTERVAL_MS } from './counts.ts';
import { EMPTY, FakeMailbox, runSync } from './fakeMailbox.testkit.ts';
import {
  type CachedFolder,
  type CachedMessage,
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

  it('a resumed fill bigger than the full flag scan reads the flags of every row it already has', () => {
    const box = new FakeMailbox();
    for (let i = 0; i < 5000; i++) box.append();
    // an earlier run wrote the newest 3000 rows before it was cut off
    const partial: CachedFolder = {
      ...EMPTY,
      uidValidity: box.uidValidity,
      messages: msgs(Array.from({ length: 3000 }, (_, i): [number, string[], null] => [5000 - i, [], null])),
    };
    // flagged elsewhere after that run read it, far below the newest flag window
    box.setFlags(2500, ['\\Flagged']);
    const first = runSync(partial, box, CONDSTORE, NOW);
    expect(first.queries.flagScan).toBe('2001:5000');
    expect(first.plan.flagUpdates.map((u) => u.uid)).toEqual([2500]);
    // the checkpoint is the CHANGEDSINCE baseline from now on: the change must already be in
    expect(first.cache.messages.get(2500)?.flags).toEqual(['\\Flagged']);
    const next = runSync(first.cache, box, CONDSTORE, NOW);
    expect(next.queries.changedSince).toBe(null);
    expect(next.cache.messages.get(2500)?.flags).toEqual(['\\Flagged']);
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
