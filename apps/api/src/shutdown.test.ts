import { describe, expect, it, vi } from 'vitest';
import { createShutdown } from './shutdown.ts';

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
      closePool: step('pool'),
      exit: (code: number) => void calls.push(`exit:${code}`),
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
});
