import { describe, expect, it, vi } from 'vitest';
import { AiRuns } from './ai/services.ts';
import { MailRuntime } from './mail/context.ts';
import { createShutdown, MAIL_DRAIN_MS, STEP_BUDGET_MS } from './shutdown.ts';

function parts() {
  const calls: string[] = [];
  const step = (name: string) => async () => void calls.push(name);
  return {
    calls,
    parts: {
      forceExitMs: 28_000,
      stopTimers: () => void calls.push('timers'),
      cancelBoot: () => void calls.push('cancelBoot'),
      stopIndexBuild: async () => void calls.push('stopIndexBuild'),
      closeSockets: () => void calls.push('sockets'),
      abortStreams: () => void calls.push('abortStreams'),
      flushSends: step('flushSends'),
      closeServer: step('server'),
      flushHeld: async (ms: number) => void calls.push(`flushHeld:${ms}`),
      drainMail: async (ms: number) => void calls.push(`drainMail:${ms}`),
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
      'stopIndexBuild',
      'sockets',
      'abortStreams',
      'flushSends',
      'server',
      'flushHeld:27000',
      `drainMail:${MAIL_DRAIN_MS}`,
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
      'stopIndexBuild',
      'sockets',
      'abortStreams',
      'flushSends',
      'failed:closeServer:Error',
      'flushHeld:27000',
      `drainMail:${MAIL_DRAIN_MS}`,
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

  it('cancels the index build at once and closes the pool only once it let go of its connection', async () => {
    const { calls, parts: p } = parts();
    let release = () => {};
    createShutdown({
      ...p,
      stopIndexBuild: () => {
        calls.push('stopIndexBuild');
        return new Promise<void>((resolve) => {
          release = () => {
            calls.push('indexBuildStopped');
            resolve();
          };
        });
      },
    })();
    // Asked before anything is awaited: the cancel runs while sends flush and the server closes.
    expect(calls.slice(0, 3)).toEqual(['timers', 'cancelBoot', 'stopIndexBuild']);
    await vi.waitFor(() => expect(calls.at(-1)).toBe('background'));
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).not.toContain('pool');
    release();
    await vi.waitFor(() => expect(calls.slice(-3)).toEqual(['indexBuildStopped', 'pool', 'exit:0']));
  });

  it('a stuck index build costs the background budget, never the forced exit', async () => {
    vi.useFakeTimers();
    try {
      const { calls, parts: p } = parts();
      createShutdown({ ...p, stopIndexBuild: () => new Promise<void>(() => {}) })();
      await vi.advanceTimersByTimeAsync(STEP_BUDGET_MS.drainBackground);
      expect(calls.slice(-3)).toEqual(['failed:drainBackground:StepTimeout', 'pool', 'exit:1']);
    } finally {
      vi.useRealTimers();
    }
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

  it('gives the mail drain only what the engine and the pool do not need', async () => {
    const { calls, parts: p } = parts();
    let t = 0;
    // flushHeld ended 8 s in: 28 - 1 - 8 = 19 s left, minus the 17 s the engine, the background and the
    // pool keep = 2 s for the drain
    createShutdown({
      ...p,
      now: () => t,
      flushHeld: async () => {
        t = 8_000;
      },
    })();
    await vi.waitFor(() => expect(calls.at(-1)).toBe('exit:0'));
    expect(calls).toContain('drainMail:2000');
    const late = parts();
    t = 0;
    createShutdown({
      ...late.parts,
      now: () => t,
      flushHeld: async () => {
        t = 27_000;
      },
    })();
    await vi.waitFor(() => expect(late.calls.at(-1)).toBe('exit:0'));
    expect(late.calls).toContain('drainMail:0');
  });

  it('a pending mail task completes, or is cancelled by the engine stop, before the pool closes', async () => {
    const { calls, parts: p } = parts();
    const runtime = new MailRuntime();
    const log = { warn: (_o: unknown, msg: string) => void calls.push(`warn:${msg}`) } as never;
    let finishEmpty = () => {};
    runtime.background(log, 'empty folder', async () => {
      await new Promise<void>((r) => {
        finishEmpty = r;
      });
      calls.push('empty folder done');
    });
    // an IMAP command that only ends when the engine closes its connection
    let dropConnection = (_err: Error) => {};
    runtime.background(log, 'folder sync', async () => {
      await new Promise<void>((_r, reject) => {
        dropConnection = reject;
      });
    });
    createShutdown({
      ...p,
      drainMail: async (ms) => {
        setTimeout(() => finishEmpty(), 5);
        const drained = await runtime.drain(Math.min(ms, 50));
        calls.push(`drained:${drained}`);
      },
      closeEngine: async () => {
        calls.push('engine');
        dropConnection(new Error('connection closed'));
        calls.push(`closed:${await runtime.close(1_000)}`);
      },
    })();
    await vi.waitFor(() => expect(calls.at(-1)).toBe('exit:0'));
    expect(calls.slice(calls.indexOf('flushHeld:27000') + 1)).toEqual([
      'empty folder done',
      'drained:false',
      'engine',
      'warn:folder sync failed',
      'closed:true',
      'background',
      'pool',
      'exit:0',
    ]);
    expect(runtime.pendingCount).toBe(0);
  });

  it('aborts an AI stream first, so the server closes at once instead of after its 120 s', async () => {
    vi.useFakeTimers();
    try {
      const { calls, parts: p } = parts();
      const runs = new AiRuns();
      // A streamed AI answer: the connection stays open until the provider ends (120 s) or the run aborts.
      const stream = new AbortController();
      runs.track(stream);
      const streamEnd = new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 120_000);
        stream.signal.addEventListener('abort', () => {
          clearTimeout(t);
          resolve();
        });
      });
      createShutdown({
        ...p,
        abortStreams: () => runs.abortAll(),
        closeServer: async () => {
          await streamEnd;
          calls.push('server');
        },
      })();
      await vi.advanceTimersByTimeAsync(0);
      expect(stream.signal.aborted).toBe(true);
      expect(calls).toContain('server');
      await vi.advanceTimersByTimeAsync(0);
      expect(calls.at(-1)).toBe('exit:0');
      expect(calls.some((c) => c.startsWith('failed:'))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
