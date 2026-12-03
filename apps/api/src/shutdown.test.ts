import { describe, expect, it, vi } from 'vitest';
import { createShutdown, STEP_BUDGET_MS } from './shutdown.ts';

function parts() {
  const calls: string[] = [];
  const step = (name: string) => async () => void calls.push(name);
  return {
    calls,
    parts: {
      forceExitMs: 28_000,
      stopTimers: () => void calls.push('timers'),
      cancelBoot: () => void calls.push('cancelBoot'),
      closeSockets: () => void calls.push('sockets'),
      flushSends: step('flushSends'),
      closeServer: step('server'),
      flushHeld: async (ms: number) => void calls.push(`flushHeld:${ms}`),
      closeEngine: step('engine'),
      drainBackground: step('background'),
      closePool: step('pool'),
      exit: (code: number) => void calls.push(`exit:${code}`),
      stepFailed: (name: string, err: unknown) => void calls.push(`failed:${name}:${(err as Error).name}`),
      now: () => 0,
    },
  };
}

describe('createShutdown', () => {
  it('flushes sends, closes the server, the engine and the pool, then exits', async () => {
    const { calls, parts: p } = parts();
    createShutdown(p)();
    await vi.waitFor(() => expect(calls.at(-1)).toBe('exit:0'));
    expect(calls).toEqual([
      'timers',
      'cancelBoot',
      'sockets',
      'flushSends',
      'server',
      'flushHeld:27000',
      'engine',
      'background',
      'pool',
      'exit:0',
    ]);
  });

  it('runs once however many signals arrive', async () => {
    const { calls, parts: p } = parts();
    const stop = createShutdown(p);
    stop();
    stop();
    await vi.waitFor(() => expect(calls.at(-1)).toBe('exit:0'));
    expect(calls.filter((c) => c === 'flushSends')).toHaveLength(1);
  });

  it('exits with the code it was given', async () => {
    const { calls, parts: p } = parts();
    createShutdown(p)(1);
    await vi.waitFor(() => expect(calls.at(-1)).toBe('exit:1'));
  });

  it('exits non-zero when a crash arrives during a stop started by a signal', async () => {
    const { calls, parts: p } = parts();
    const stop = createShutdown(p);
    stop();
    stop(1);
    await vi.waitFor(() => expect(calls.at(-1)).toBe('exit:1'));
    expect(calls.filter((c) => c === 'flushSends')).toHaveLength(1);
  });

  it('runs the next steps when one throws, and logs it', async () => {
    const { calls, parts: p } = parts();
    const stop = createShutdown({
      ...p,
      closeServer: async () => {
        throw new Error('server');
      },
      closeEngine: async () => {
        throw new TypeError('engine');
      },
      stopTimers: () => {
        throw new Error('timers');
      },
    });
    stop();
    await vi.waitFor(() => expect(calls.at(-1)).toMatch(/^exit:/));
    expect(calls).toEqual([
      'failed:stopTimers:Error',
      'cancelBoot',
      'sockets',
      'flushSends',
      'failed:closeServer:Error',
      'flushHeld:27000',
      'failed:closeEngine:TypeError',
      'background',
      'pool',
      'exit:0',
    ]);
  });

  it('gives up on a hung step after its budget, closes the pool and exits 1', async () => {
    vi.useFakeTimers();
    try {
      const { calls, parts: p } = parts();
      createShutdown({ ...p, closeEngine: () => new Promise<void>(() => {}) })();
      await vi.advanceTimersByTimeAsync(STEP_BUDGET_MS.closeEngine - 1);
      expect(calls).not.toContain('background');
      await vi.advanceTimersByTimeAsync(1);
      expect(calls.slice(-4)).toEqual(['failed:closeEngine:StepTimeout', 'background', 'pool', 'exit:1']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('awaits the background work before it closes the pool', async () => {
    const { calls, parts: p } = parts();
    let finish = () => {};
    createShutdown({
      ...p,
      drainBackground: () =>
        new Promise<void>((resolve) => {
          finish = () => {
            calls.push('background');
            resolve();
          };
        }),
    })();
    await vi.waitFor(() => expect(calls.at(-1)).toBe('engine'));
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).not.toContain('pool');
    finish();
    await vi.waitFor(() => expect(calls.slice(-3)).toEqual(['background', 'pool', 'exit:0']));
  });

  it('exits 1 when the forced exit fires', async () => {
    vi.useFakeTimers();
    try {
      const { calls, parts: p } = parts();
      createShutdown({ ...p, flushSends: () => new Promise<void>(() => {}) })();
      await vi.advanceTimersByTimeAsync(28_000);
      expect(calls).toContain('exit:1');
      expect(calls).not.toContain('exit:0');
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets a request in flight finish for the time left minus what the later steps reserve', async () => {
    vi.useFakeTimers();
    try {
      const { calls, parts: p } = parts();
      // A send without undo window through a slow relay: the request ends 8 s into the stop.
      const reserved = STEP_BUDGET_MS.closeEngine + STEP_BUDGET_MS.drainBackground + STEP_BUDGET_MS.closePool;
      createShutdown({
        ...p,
        closeServer: () =>
          new Promise<void>((resolve) =>
            setTimeout(() => {
              calls.push('server');
              resolve();
            }, 8_000),
          ),
      })();
      await vi.advanceTimersByTimeAsync(8_000);
      expect(calls).toContain('server');
      await vi.advanceTimersByTimeAsync(0);
      expect(calls.at(-1)).toBe('exit:0');
      expect(calls.some((c) => c.startsWith('failed:'))).toBe(false);
      // The cap itself: the time left (27 s with a clock that does not move) minus the reserve.
      const { calls: hung, parts: q } = parts();
      createShutdown({ ...q, closeServer: () => new Promise<void>(() => {}) })();
      await vi.advanceTimersByTimeAsync(27_000 - reserved - 1);
      expect(hung).not.toContain('failed:closeServer:StepTimeout');
      await vi.advanceTimersByTimeAsync(1);
      expect(hung).toContain('failed:closeServer:StepTimeout');
    } finally {
      vi.useRealTimers();
    }
  });
});
