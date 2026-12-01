import type { Database, Logger } from '@plimail/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SnippetRunResult } from '../readmodel/index.ts';
import {
  SNIPPET_BACKOFF_MAX_MS,
  SNIPPET_BACKOFF_MIN_MS,
  SNIPPET_SWEEP_MS,
  SnippetScheduler,
} from './snippetScheduler.ts';

const silent = { debug() {}, info() {}, warn() {}, error() {} } as unknown as Logger;
const done = (stopped: SnippetRunResult['stopped'] = 'done'): SnippetRunResult => ({
  indexed: 0,
  attempted: 0,
  batches: 0,
  stopped,
});

function setup(
  opts: { backlog?: boolean; hosts?: Record<string, string | null>; results?: SnippetRunResult[] } = {},
) {
  const calls: Array<{ accountId: string; deps: Record<string, unknown>; signal?: AbortSignal }> = [];
  const results = [...(opts.results ?? [])];
  let backlog = opts.backlog ?? true;
  const withClient = (async () => {}) as never;
  const lastUserActivity = () => 7;
  const scheduler = new SnippetScheduler({
    db: {} as Database,
    log: silent,
    withClient,
    lastUserActivity,
    hostOf: (id) => (opts.hosts ?? { a: 'h', b: 'h' })[id] ?? null,
    index: (async (deps: unknown, accountId: string, o?: { signal?: AbortSignal }) => {
      calls.push({ accountId, deps: deps as never, ...(o?.signal ? { signal: o.signal } : {}) });
      return results.shift() ?? done();
    }) as never,
    backlog: async () => backlog,
    now: () => Date.now(),
  });
  return { scheduler, calls, withClient, lastUserActivity, setBacklog: (b: boolean) => (backlog = b) };
}

afterEach(() => vi.useRealTimers());

describe('SnippetScheduler', () => {
  it('sweeps every 10 minutes, only while there is a backlog, with the engine client and activity', async () => {
    vi.useFakeTimers();
    const t = setup();
    t.scheduler.start('a');
    await vi.advanceTimersByTimeAsync(SNIPPET_SWEEP_MS - 1);
    expect(t.calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]?.deps.withClient).toBe(t.withClient);
    expect(t.calls[0]?.deps.lastUserActivity).toBe(t.lastUserActivity);
    t.setBacklog(false);
    await vi.advanceTimersByTimeAsync(SNIPPET_SWEEP_MS);
    expect(t.calls).toHaveLength(1);
    await t.scheduler.stopAll();
  });

  it('kick runs at once without asking for a backlog, and skips an account whose profile has no indexer', async () => {
    const t = setup({ backlog: false, hosts: { a: 'h', b: null } });
    await t.scheduler.kick('a');
    await t.scheduler.kick('b');
    expect(t.calls.map((c) => c.accountId)).toEqual(['a']);
  });

  it('stop ends the timer and aborts a run in flight', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const s = new SnippetScheduler({
      db: {} as Database,
      log: silent,
      withClient: (async () => {}) as never,
      lastUserActivity: () => 0,
      hostOf: () => 'h',
      backlog: async () => true,
      index: (async (_d: unknown, _id: string, o?: { signal?: AbortSignal }) => {
        signal = o?.signal;
        await new Promise<void>((r) => o?.signal?.addEventListener('abort', () => r()));
        return done('aborted');
      }) as never,
    });
    s.start('a');
    await vi.advanceTimersByTimeAsync(SNIPPET_SWEEP_MS);
    expect(signal?.aborted).toBe(false);
    await s.stop('a');
    expect(signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(SNIPPET_SWEEP_MS * 3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a refusal backs the whole host off 10 minutes, doubling up to 2 hours, and a clean run resets it', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const t = setup({
      results: [
        done('refusal'),
        done('refusal'),
        done('refusal'),
        done('refusal'),
        done('refusal'),
        done('refusal'),
        done('refusal'),
        done('done'),
        done('refusal'),
      ],
    });
    await t.scheduler.kick('a');
    expect(t.calls).toHaveLength(1);
    // the other account on the same host is held back too
    await t.scheduler.kick('b');
    await vi.advanceTimersByTimeAsync(SNIPPET_BACKOFF_MIN_MS - 1);
    await t.scheduler.kick('a');
    expect(t.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await t.scheduler.kick('a');
    expect(t.calls).toHaveLength(2);
    // second refusal: 20 minutes
    await vi.advanceTimersByTimeAsync(2 * SNIPPET_BACKOFF_MIN_MS - 1);
    await t.scheduler.kick('a');
    expect(t.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await t.scheduler.kick('a');
    expect(t.calls).toHaveLength(3);
    // keeps doubling, capped at 2 hours
    let delay = 4 * SNIPPET_BACKOFF_MIN_MS;
    for (let n = 4; n <= 7; n++) {
      await vi.advanceTimersByTimeAsync(Math.min(delay, SNIPPET_BACKOFF_MAX_MS));
      await t.scheduler.kick('a');
      expect(t.calls).toHaveLength(n);
      delay *= 2;
    }
    // at the cap: one more refusal still waits exactly 2 hours
    await vi.advanceTimersByTimeAsync(SNIPPET_BACKOFF_MAX_MS - 1);
    await t.scheduler.kick('a');
    expect(t.calls).toHaveLength(7);
    await vi.advanceTimersByTimeAsync(1);
    await t.scheduler.kick('a');
    expect(t.calls).toHaveLength(8); // returned 'done': backoff cleared
    await t.scheduler.kick('b');
    expect(t.calls).toHaveLength(9);
    // after the reset the next refusal starts at 10 minutes again
    await vi.advanceTimersByTimeAsync(SNIPPET_BACKOFF_MIN_MS);
    await t.scheduler.kick('a');
    expect(t.calls).toHaveLength(10);
  });
});
