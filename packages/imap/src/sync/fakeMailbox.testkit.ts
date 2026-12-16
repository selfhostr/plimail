// Test support: an in-memory IMAP mailbox that answers the queries of planSyncQueries the
// way a CONDSTORE/QRESYNC server would, and a driver that runs one complete sync against it.

import {
  applySyncPlan,
  type CachedFolder,
  type CachedMessage,
  type FlagResyncState,
  planFolderSync,
  planSyncQueries,
  type ServerCapabilities,
  type ServerFolder,
  type SyncAnswers,
  type SyncOptions,
  type SyncPlan,
  type SyncQueries,
} from './plan.ts';
import { formatUidSet, parseUidSet, rangesHas, type Uid } from './uidSet.ts';

/** mulberry32: small, seeded, good enough to generate scenarios. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FLAG_POOL = ['\\Seen', '\\Flagged', '\\Answered', '$Label1'];

export class FakeMailbox {
  uidValidity = 1000;
  uidNext = 1;
  highestModSeq = 1n;
  messages = new Map<Uid, CachedMessage>();
  /** Expunged UIDs with the modseq at which they went, for VANISHED (EARLIER). */
  expunged: Array<{ uid: Uid; modseq: bigint }> = [];
  /** UIDs allocated to nothing (UIDNEXT gaps). Servers may include them in VANISHED. */
  burned: Uid[] = [];
  /** States of the current epoch before each change, for restore(). */
  private history: Array<
    Pick<FakeMailbox, 'uidNext' | 'highestModSeq' | 'messages' | 'expunged' | 'burned'>
  > = [];

  private save(): void {
    this.history.push({
      uidNext: this.uidNext,
      highestModSeq: this.highestModSeq,
      messages: new Map(this.messages),
      expunged: [...this.expunged],
      burned: [...this.burned],
    });
  }

  append(flags: readonly string[] = []): Uid {
    this.save();
    const uid = this.uidNext++;
    this.highestModSeq++;
    this.messages.set(uid, { flags: [...flags], modseq: this.highestModSeq });
    return uid;
  }

  setFlags(uid: Uid, flags: readonly string[]): void {
    if (!this.messages.has(uid)) return;
    this.save();
    this.highestModSeq++;
    this.messages.set(uid, { flags: [...flags], modseq: this.highestModSeq });
  }

  expunge(uid: Uid): void {
    if (!this.messages.has(uid)) return;
    this.save();
    this.messages.delete(uid);
    this.highestModSeq++;
    this.expunged.push({ uid, modseq: this.highestModSeq });
  }

  burnUid(): void {
    this.save();
    this.burned.push(this.uidNext++);
  }

  /** Mailbox rebuilt: new epoch, every message renumbered from 1. */
  rebuild(): void {
    const kept = [...this.messages.values()];
    this.uidValidity++;
    this.uidNext = 1;
    this.messages = new Map();
    this.expunged = [];
    this.burned = [];
    for (const m of kept) this.append(m.flags);
    this.history = [];
  }

  /**
   * Restored from a backup without a new UIDVALIDITY, which RFC 7162 forbids but happens:
   * the mailbox goes back to an earlier state, `pick` in [0, 1) choosing how far back.
   */
  restore(pick: number): void {
    const at = Math.floor(pick * this.history.length);
    const state = this.history[at];
    if (!state) return;
    this.history = this.history.slice(0, at);
    Object.assign(this, state);
  }

  select(caps: ServerCapabilities): ServerFolder {
    return {
      uidValidity: this.uidValidity,
      uidNext: this.uidNext,
      exists: this.messages.size,
      highestModSeq: caps.condstore ? this.highestModSeq : null,
    };
  }

  allUids(): Uid[] {
    return [...this.messages.keys()].sort((a, b) => a - b);
  }

  answer(q: SyncQueries): SyncAnswers {
    const answers: SyncAnswers = {};
    if (q.changedSince !== null) {
      const since = q.changedSince;
      answers.changed = [...this.messages]
        .filter(([, m]) => (m.modseq as bigint) > since)
        .map(([uid, m]) => ({ uid, flags: m.flags, modseq: m.modseq }));
      if (q.vanished) {
        // Real servers answer with ranges and may cover UIDs the client never saw.
        const gone = this.expunged.filter((e) => e.modseq > since).map((e) => e.uid);
        answers.vanished = formatUidSet([...gone, ...this.burned]);
      }
    }
    if (q.searchNew) {
      const [lo, hi] = q.searchNew;
      answers.newUids = this.allUids().filter((u) => u >= lo && u <= hi);
    }
    if (q.flagScan !== null) {
      const ranges = parseUidSet(q.flagScan);
      answers.flags = [...this.messages]
        .filter(([uid]) => rangesHas(ranges, uid))
        .map(([uid, m]) => ({ uid, flags: m.flags, modseq: q.condstore ? m.modseq : null }));
    }
    if (q.searchAll) answers.allUids = this.allUids();
    return answers;
  }

  fetch(uids: Iterable<Uid>, caps: ServerCapabilities): Map<Uid, CachedMessage> {
    const out = new Map<Uid, CachedMessage>();
    for (const uid of uids) {
      const m = this.messages.get(uid);
      if (m) out.set(uid, { flags: m.flags, modseq: caps.condstore ? m.modseq : null });
    }
    return out;
  }

  randomFlags(r: () => number): string[] {
    return FLAG_POOL.filter(() => r() < 0.3);
  }
}

export const EMPTY: CachedFolder = {
  uidValidity: null,
  uidNext: null,
  highestModSeq: null,
  lastMembershipCheckAt: null,
  messages: new Map(),
};

export type SyncRun = {
  cache: CachedFolder;
  plan: SyncPlan;
  queries: SyncQueries;
  reentered: boolean;
  crashed: boolean;
};

/** One full sync: query, plan (re-entering with SEARCH ALL when asked), fetch, apply. */
export function runSync(
  cache: CachedFolder,
  box: FakeMailbox,
  caps: ServerCapabilities,
  now: number,
  options?: SyncOptions,
  hooks: {
    /** Runs between the answers and the header FETCHes: the mailbox moving under the sync. */
    beforeFetch?: () => void;
    /** Simulates a crash after this many fetch batches: rows written, checkpoint not. */
    crashAfterBatches?: number;
    /** The flag resync state the caller keeps (`queries.flagResync` of the previous run). */
    flagState?: FlagResyncState;
  } = {},
): SyncRun {
  const server = box.select(caps);
  const queries = planSyncQueries(cache, server, caps, now, options, hooks.flagState);
  let answers = box.answer(queries);
  let result = planFolderSync({ cached: cache, server, queries, answers, now, options });
  let reentered = false;
  if (result.kind === 'need-membership') {
    reentered = true;
    answers = { ...answers, allUids: box.allUids() };
    result = planFolderSync({ cached: cache, server, queries, answers, now, options });
  }
  if (result.kind !== 'plan') throw new Error(`sync did not produce a plan: ${JSON.stringify(result)}`);
  hooks.beforeFetch?.();
  const crash = hooks.crashAfterBatches;
  if (crash !== undefined && crash < result.fetchBatches.length) {
    const done = { ...result, fetchBatches: result.fetchBatches.slice(0, crash) };
    const fetched = box.fetch(
      done.fetchBatches.flatMap((b) => b.uids),
      caps,
    );
    const applied = applySyncPlan(cache, done, fetched);
    const keep = result.resetCache ? EMPTY : cache;
    const crashed: CachedFolder = {
      ...applied,
      uidNext: keep.uidNext,
      highestModSeq: keep.highestModSeq,
      lastMembershipCheckAt: keep.lastMembershipCheckAt,
    };
    return { cache: crashed, plan: result, queries, reentered, crashed: true };
  }
  const fetched = box.fetch(
    result.fetchBatches.flatMap((b) => b.uids),
    caps,
  );
  return { cache: applySyncPlan(cache, result, fetched), plan: result, queries, reentered, crashed: false };
}
