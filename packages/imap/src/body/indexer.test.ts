import { describe, expect, it, vi } from 'vitest';
import {
  BODY_INDEX_MAX_ATTEMPTS,
  BODY_INDEX_PACE_MS,
  BODY_INDEX_POLL_MS,
  BODY_INDEX_SET_ASIDE_MS,
  type BodyIndexCounts,
  BodyIndexer,
  type BodyIndexerDeps,
  type BodyIndexProgress,
  type BodyIndexSkipReason,
  indexBytes,
} from './indexer.ts';
import type { BodyRef } from './service.ts';
import type { StructNode } from './structure.ts';

const SWEEP = 999_999;
const PAUSE = 77_777;
const ref = (accountId: string, n: number, folder = 'INBOX'): BodyRef => ({
  id: `${accountId}-m${n}`,
  accountId,
  folder,
  uid: n,
});
const BODY = { html: '<p>x</p>', text: 'x', attachments: [], snippet: 'x', pgp: null };

type Opts = {
  rows?: Record<string, BodyRef[]>;
  sizes?: (accountId: string, folder: string, uid: number) => number | undefined;
  fetchBody?: (r: BodyRef) => Promise<unknown>;
  cooldownUntil?: (id: string) => string | null;
  syncBusy?: (id: string) => boolean;
  lastUserActivity?: () => number;
  measure?: BodyIndexerDeps['measure'];
  isRefusal?: (err: unknown) => boolean;
  tuning?: BodyIndexerDeps['tuning'];
  /** How long one body fetch takes on the clock. */
  fetchMs?: number;
};

/**
 * An indexer over in-memory rows: a fetched or skipped row leaves the queue, as the SQL would. A clock that
 * sleeping advances; the first sweep wait of an account stops it.
 */
function harness(o: Opts = {}) {
  const rows = o.rows ?? { a: [1, 2, 3].map((n) => ref('a', n)) };
  const filled = new Set<string>();
  const skipped = new Map<string, BodyIndexSkipReason>();
  const fetched: Array<[string, unknown]> = [];
  const sleeps: number[] = [];
  const seen: BodyIndexProgress[] = [];
  const stops: Promise<void>[] = [];
  const measured: Array<{ folder: string; uids: number[]; using: unknown }> = [];
  let clock = 1_000_000;
  const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  const counts = async (id: string): Promise<BodyIndexCounts> => {
    const all = rows[id] ?? [];
    return {
      total: all.length,
      filled: all.filter((r) => filled.has(r.id)).length,
      skipped: all.filter((r) => skipped.has(r.id)).length,
    };
  };
  const indexer: BodyIndexer = new BodyIndexer({
    db: {} as never,
    withClient: (() => {
      throw new Error('no IMAP in this test');
    }) as never,
    log,
    bodies: {
      fetchBody: (async (r: BodyRef, opts: unknown) => {
        fetched.push([r.id, opts]);
        clock += o.fetchMs ?? 0;
        const out = o.fetchBody ? await o.fetchBody(r) : BODY;
        filled.add(r.id);
        return out;
      }) as never,
      lastUserActivity: o.lastUserActivity ?? (() => 0),
    },
    cooldownUntil: o.cooldownUntil ?? (() => null),
    syncBusy: o.syncBusy ?? (() => false),
    tuning: o.tuning,
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
      for (const id of Object.keys(rows)) {
        const p = indexer.progress(id);
        if (p) seen.push(p);
      }
      if (ms === SWEEP)
        for (const id of Object.keys(rows))
          if (indexer.progress(id)?.state === 'done') stops.push(indexer.stop(id));
    },
    list: async (id, limit, tried) =>
      (rows[id] ?? [])
        .filter((r) => !filled.has(r.id) && !skipped.has(r.id) && !tried.has(r.id))
        .slice(0, limit),
    measure:
      o.measure ??
      (async (id, folder, uids, using) => {
        measured.push({ folder, uids, using });
        const m = new Map<number, number>();
        for (const uid of uids) {
          const size = o.sizes ? o.sizes(id, folder, uid) : 1000;
          if (size !== undefined) m.set(uid, size);
        }
        return m;
      }),
    counts,
    skip: async (r, reason) => {
      skipped.set(r.id, reason);
    },
    isRefusal: o.isRefusal ?? (() => false),
    sweepMs: SWEEP,
    pauseMs: PAUSE,
  });
  const run = async (ids = Object.keys(rows)) => {
    for (const id of ids) indexer.start(id);
    await vi.waitFor(() => expect(stops.length).toBeGreaterThanOrEqual(ids.length), { timeout: 5000 });
    await Promise.all(stops);
  };
  const advance = (ms: number) => {
    clock += ms;
  };
  return { indexer, run, fetched, skipped, filled, sleeps, seen, log, measured, clock: () => clock, advance };
}

describe('BodyIndexer', () => {
  it('fetches every missing body newest first, in the background, one every pace, then reports done', async () => {
    const h = harness();
    await h.run();
    expect(h.fetched.map(([id]) => id)).toEqual(['a-m1', 'a-m2', 'a-m3']);
    for (const [, opts] of h.fetched) expect(opts).toEqual({ background: true });
    expect(h.sleeps.filter((ms) => ms === BODY_INDEX_PACE_MS)).toHaveLength(3);
    expect(h.seen.at(-1)).toEqual({ state: 'done', total: 3, filled: 3, skipped: 0 });
    expect(h.log.info).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'a', filled: 3, total: 3 }),
      'body index done',
    );
  });

  it('takes its pace from the tuning', async () => {
    const h = harness({ tuning: { paceMs: 500 } });
    await h.run();
    expect(h.sleeps.filter((ms) => ms === 500)).toHaveLength(3);
  });

  it('waits out the engine backoff before any IMAP read, and shows it as backoff', async () => {
    const END = 1_000_000 + 60_000;
    let now = () => 0;
    const h = harness({
      cooldownUntil: () => (now() < END ? new Date(END).toISOString() : null),
      measure: async (_id, _f, uids) => {
        expect(now()).toBeGreaterThanOrEqual(END);
        return new Map(uids.map((u) => [u, 10]));
      },
    });
    now = h.clock;
    await h.run();
    expect(h.sleeps[0]).toBe(60_000);
    expect(h.seen[0]?.state).toBe('backoff');
    expect(h.fetched).toHaveLength(3);
  });

  it('yields to the user and to a sync of the account, shown as paused', async () => {
    let busy = 3;
    const h = harness({
      syncBusy: () => busy-- > 0,
      lastUserActivity: () => 1_000_000 - 2000, // active 2 s ago: 6 s more of quiet needed
    });
    await h.run();
    expect(h.seen.some((p) => p.state === 'paused')).toBe(true);
    // the sync was polled, the user's quiet window waited out, before the first fetch
    expect(h.sleeps.slice(0, 3)).toEqual([6000, BODY_INDEX_POLL_MS, BODY_INDEX_POLL_MS]);
    expect(h.fetched).toHaveLength(3);
  });

  it('leaves out a message too big, gone from the server, or answered empty, for good', async () => {
    const h = harness({
      rows: { a: [1, 2, 3, 4].map((n) => ref('a', n)) },
      sizes: (_a, _f, uid) => (uid === 1 ? 50 * 1024 * 1024 : uid === 2 ? undefined : 1000),
      fetchBody: async (r) => (r.uid === 3 ? { html: null, text: null, attachments: [] } : BODY),
      tuning: { maxBytes: 1024 * 1024 },
    });
    await h.run();
    expect(h.fetched.map(([id]) => id)).toEqual(['a-m3', 'a-m4']);
    expect([...h.skipped]).toEqual([
      ['a-m1', 'too_big'],
      ['a-m2', 'gone'],
      ['a-m3', 'empty'],
    ]);
  });

  it('pauses on a provider refusal and goes on afterwards without losing the message', async () => {
    let refuse = true;
    const h = harness({
      isRefusal: (err) => (err as Error).message === 'refused',
      fetchBody: async (r) => {
        if (r.uid === 2 && refuse) {
          refuse = false;
          throw new Error('refused');
        }
        return BODY;
      },
    });
    await h.run();
    expect(h.sleeps).toContain(PAUSE);
    expect(h.seen.some((p) => p.state === 'backoff')).toBe(true);
    expect(h.fetched.map(([id]) => id)).toEqual(['a-m1', 'a-m2', 'a-m2', 'a-m3']);
    expect(h.skipped.size).toBe(0);
  });

  it(`leaves out a message after ${BODY_INDEX_MAX_ATTEMPTS} failures, across sweeps`, async () => {
    const h = harness({
      rows: { a: [ref('a', 1)] },
      fetchBody: async () => {
        throw new Error('boom');
      },
    });
    // each sweep tries it once; the harness stops at the first sweep, so start it again twice
    await h.run();
    expect(h.skipped.size).toBe(0);
    const h2 = h; // same indexer: its attempts survive the restart of the account's queue
    for (let i = 0; i < BODY_INDEX_MAX_ATTEMPTS - 1; i++) {
      const before = h2.fetched.length;
      h2.indexer.start('a');
      await vi.waitFor(() => expect(h2.fetched.length).toBe(before + 1));
      await vi.waitFor(() => expect(h2.indexer.progress('a')).toBeUndefined());
    }
    expect([...h.skipped]).toEqual([['a-m1', 'failed']]);
  });

  it('runs one queue per account, each with its own counters', async () => {
    const h = harness({
      rows: { a: [1, 2].map((n) => ref('a', n)), b: [1, 2, 3].map((n) => ref('b', n, 'Archive')) },
    });
    await h.run();
    expect(h.fetched.map(([id]) => id).sort()).toEqual(['a-m1', 'a-m2', 'b-m1', 'b-m2', 'b-m3']);
    const last = (id: string) => h.seen.filter((p) => p.total === (id === 'a' ? 2 : 3)).at(-1);
    expect(last('a')).toEqual({ state: 'done', total: 2, filled: 2, skipped: 0 });
    expect(last('b')).toEqual({ state: 'done', total: 3, filled: 3, skipped: 0 });
    expect(h.indexer.progress('a')).toBeUndefined();
  });

  it('logs a progress line periodically', async () => {
    const h = harness({ rows: { a: Array.from({ length: 5 }, (_, i) => ref('a', i + 1)) } });
    const ix = h.indexer as unknown as { deps: BodyIndexerDeps };
    ix.deps.logMs = BODY_INDEX_PACE_MS * 2;
    await h.run();
    expect(h.log.info).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'a', state: expect.any(String), total: 5 }),
      'body index progress',
    );
  });
});

describe('BodyIndexer during the polls of a poll-only account', () => {
  const tick = (async () => {
    throw new Error('the harness fetches nothing');
  }) as never;

  it('fills at most the per-poll count, newest first, on the poll connection only, and resumes at the next poll', async () => {
    const rows = { a: Array.from({ length: 25 }, (_, i) => ref('a', i + 1)) };
    const h = harness({ rows });
    expect(await h.indexer.runOn('a', tick)).toBe(10);
    expect(h.fetched.map(([id]) => id)).toEqual(rows.a.slice(0, 10).map((r) => r.id));
    for (const [, opts] of h.fetched) expect(opts).toEqual({ background: true, using: tick });
    for (const m of h.measured) expect(m.using).toBe(tick);
    // no pace, no queue: the poll's connection is its own
    expect(h.sleeps).toEqual([]);
    expect(h.indexer.queued('a')).toBe(false);
    expect(h.indexer.progress('a')).toEqual({ state: 'running', total: 25, filled: 10, skipped: 0 });
    expect(await h.indexer.runOn('a', tick)).toBe(10);
    expect(await h.indexer.runOn('a', tick)).toBe(5);
    expect(h.indexer.progress('a')).toEqual({ state: 'done', total: 25, filled: 25, skipped: 0 });
    expect(await h.indexer.runOn('a', tick)).toBe(0);
  });

  it('takes the same caps and skips as the queue', async () => {
    const h = harness({
      rows: { a: [1, 2, 3, 4].map((n) => ref('a', n)) },
      sizes: (_a, _f, uid) => (uid === 2 ? undefined : uid === 3 ? 10 * 1024 * 1024 : 1000),
      fetchBody: async (r) => (r.uid === 4 ? { html: null, text: null, attachments: [] } : BODY),
    });
    expect(await h.indexer.runOn('a', tick)).toBe(1);
    expect([...h.skipped]).toEqual([
      ['a-m2', 'gone'],
      ['a-m3', 'too_big'],
      ['a-m4', 'empty'],
    ]);
  });

  it('stops at its time budget, and takes its budget from the tuning', async () => {
    const h = harness({ rows: { a: Array.from({ length: 30 }, (_, i) => ref('a', i + 1)) }, fetchMs: 2_000 });
    // 2 s per body: 7 end inside the 15 s default; the 8th, still running at the end, is the connection's
    expect(await h.indexer.runOn('a', tick)).toBe(7);
    expect(await h.indexer.runOn('a', tick, { maxMs: 4_000 })).toBe(1);
    const t = harness({ rows: { a: [1, 2, 3, 4].map((n) => ref('a', n)) }, tuning: { pollBodies: 3 } });
    expect(await t.indexer.runOn('a', tick)).toBe(3);
    const off = harness({ tuning: { pollBodies: 0 } });
    expect(await off.indexer.runOn('a', tick)).toBe(0);
    expect(off.fetched).toEqual([]);
  });

  it('sets aside a body that outlives a whole pass at every poll, never one that only ran late', async () => {
    // the newest body takes longer than a full pass: before, it came first at every poll, forever
    const never = () => new Promise<never>(() => {});
    let stuck = true;
    const h = harness({
      rows: { a: [1, 2].map((n) => ref('a', n)) },
      fetchBody: async (r) => {
        if (r.uid !== 1 || !stuck) return BODY;
        h.advance(20_000);
        return never();
      },
    });
    for (let i = 0; i < BODY_INDEX_MAX_ATTEMPTS; i++) expect(await h.indexer.runOn('a', tick)).toBe(0);
    expect(h.fetched.map(([id]) => id)).toEqual(Array(BODY_INDEX_MAX_ATTEMPTS).fill('a-m1'));
    // the others go on; the body is still to do, not left out for good: the server may only have been slow
    expect(await h.indexer.runOn('a', tick)).toBe(1);
    expect(await h.indexer.runOn('a', tick)).toBe(0);
    expect(h.skipped.size).toBe(0);
    expect(h.indexer.progress('a')).toEqual({ state: 'running', total: 2, filled: 1, skipped: 0 });
    expect(h.log.warn).toHaveBeenCalledTimes(1);
    stuck = false;
    h.advance(BODY_INDEX_SET_ASIDE_MS);
    expect(await h.indexer.runOn('a', tick)).toBe(1);
    expect(h.indexer.progress('a')).toEqual({ state: 'done', total: 2, filled: 2, skipped: 0 });
    // a pass cut short by the poll (less than the full budget) proves nothing against the body
    const short = harness({ rows: { a: [ref('a', 1)] }, fetchMs: 20_000, fetchBody: never });
    for (let i = 0; i < BODY_INDEX_MAX_ATTEMPTS + 1; i++)
      await short.indexer.runOn('a', tick, { maxMs: 5_000 });
    expect(short.log.warn).not.toHaveBeenCalled();
    // nor does a pass whose time went on reading the structures: the body had next to nothing left
    const measured = harness({
      rows: { a: [ref('a', 1)] },
      measure: async () => {
        measured.advance(14_990);
        return new Map([[1, 1000]]);
      },
      fetchBody: never,
    });
    for (let i = 0; i < BODY_INDEX_MAX_ATTEMPTS + 1; i++) await measured.indexer.runOn('a', tick);
    expect(measured.fetched).toHaveLength(BODY_INDEX_MAX_ATTEMPTS + 1);
    expect(measured.log.warn).not.toHaveBeenCalled();
    // nor does one still running at the end of a pass that others used first: it comes first next time
    let slow = 0;
    const late = harness({
      rows: { a: [1, 2].map((n) => ref('a', n)) },
      fetchMs: 9_000,
      fetchBody: async (r) => (r.uid === 2 && slow++ < BODY_INDEX_MAX_ATTEMPTS - 1 ? never() : BODY),
    });
    expect(await late.indexer.runOn('a', tick)).toBe(1);
    expect(await late.indexer.runOn('a', tick)).toBe(0);
    expect(await late.indexer.runOn('a', tick)).toBe(1);
    expect(late.log.warn).not.toHaveBeenCalled();
  });

  it('a switch to poll-only does not wait for the fetch of the queue under way', async () => {
    let started!: () => void;
    const fetching = new Promise<void>((r) => (started = r));
    let finish!: () => void;
    const hung = new Promise<void>((r) => (finish = r));
    let queueFetch = false;
    const h = harness({
      rows: { a: [1, 2].map((n) => ref('a', n)) },
      fetchBody: async (r) => {
        if (r.uid === 1 && !queueFetch) {
          queueFetch = true;
          started();
          await hung;
        }
        return BODY;
      },
    });
    h.indexer.start('a');
    await fetching;
    // resolves while the fetch still runs, and the first poll's pass is not held off by the queue
    await h.indexer.stop('a', true);
    expect(h.indexer.queued('a')).toBe(false);
    expect(await h.indexer.runOn('a', tick)).toBeGreaterThanOrEqual(1);
    // a full stop (account removed, shutdown) still waits for that fetch
    let stopped = false;
    const full = h.indexer.stopAll().then(() => {
      stopped = true;
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(stopped).toBe(false);
    finish();
    await full;
  });

  it('ends the pass at a refusal, and leaves a message out after repeated failures across polls', async () => {
    const refused = new Error('too many connections');
    const r = harness({
      rows: { a: [1, 2].map((n) => ref('a', n)) },
      fetchBody: async () => {
        throw refused;
      },
      isRefusal: (e) => e === refused,
    });
    expect(await r.indexer.runOn('a', tick)).toBe(0);
    expect(r.fetched).toHaveLength(1);
    expect(r.skipped.size).toBe(0);
    const f = harness({
      rows: { a: [ref('a', 1)] },
      fetchBody: async () => {
        throw new Error('broken message');
      },
    });
    for (let i = 0; i < BODY_INDEX_MAX_ATTEMPTS; i++) await f.indexer.runOn('a', tick);
    expect([...f.skipped]).toEqual([['a-m1', 'failed']]);
  });

  it('ends the pass at a dead poll connection without counting it against the messages', async () => {
    let usable = true;
    const h = harness({
      rows: { a: [1, 2, 3].map((n) => ref('a', n)) },
      fetchBody: async () => {
        usable = false;
        throw new Error('Connection not available');
      },
    });
    for (let i = 0; i < BODY_INDEX_MAX_ATTEMPTS + 1; i++) {
      usable = true;
      expect(await h.indexer.runOn('a', tick, { alive: () => usable })).toBe(0);
    }
    expect(h.fetched).toHaveLength(BODY_INDEX_MAX_ATTEMPTS + 1);
    expect(h.skipped.size).toBe(0);
  });

  it('does nothing for an account with a queue, and forgets the polls when stopped', async () => {
    const h = harness({ rows: { a: [ref('a', 1)], b: [ref('b', 1)] }, syncBusy: () => true });
    h.indexer.start('a');
    expect(h.indexer.queued('a')).toBe(true);
    expect(await h.indexer.runOn('a', tick)).toBe(0);
    await h.indexer.stop('a');
    expect(await h.indexer.runOn('b', tick)).toBe(1);
    expect(h.indexer.progress('b')).toMatchObject({ state: 'done', filled: 1 });
    await h.indexer.stop('b', true);
    expect(h.indexer.progress('b')).toBeDefined();
    await h.indexer.stop('b');
    expect(h.indexer.progress('b')).toBeUndefined();
  });
});

describe('indexBytes', () => {
  const pdf: StructNode = {
    part: '2',
    type: 'application/pdf',
    disposition: 'attachment',
    dispositionParameters: { filename: 'big.pdf' },
    size: 30 * 1024 * 1024,
  };

  it('counts the text parts, not the attachments', () => {
    const s: StructNode = {
      type: 'multipart/mixed',
      childNodes: [{ part: '1', type: 'text/plain', parameters: { charset: 'utf-8' }, size: 1200 }, pdf],
    };
    expect(indexBytes(s)).toBe(1200);
  });

  it('counts the inline images the body may embed', () => {
    const s: StructNode = {
      type: 'multipart/related',
      childNodes: [
        { part: '1', type: 'text/html', parameters: { charset: 'utf-8' }, size: 800 },
        { part: '2', type: 'image/png', id: '<logo@x>', disposition: 'inline', size: 4000 },
      ],
    };
    expect(indexBytes(s)).toBe(4800);
  });
});
