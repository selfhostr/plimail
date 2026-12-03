import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { installCrashHandlers, installSignalHandlers } from './crash.ts';
import { createShutdown } from './shutdown.ts';

function setup() {
  const proc = new EventEmitter();
  const fatal = vi.fn();
  const stop = vi.fn();
  installCrashHandlers(proc, { fatal }, stop);
  return { proc, fatal, stop };
}

describe('installCrashHandlers', () => {
  it('logs an unhandled rejection with its kind, then stops with code 1', () => {
    const { proc, fatal, stop } = setup();
    const reason = new Error('boom');
    proc.emit('unhandledRejection', reason, Promise.resolve());
    expect(fatal).toHaveBeenCalledWith(
      expect.objectContaining({ err: reason, kind: 'unhandledRejection' }),
      'unhandledRejection: stopping the process',
    );
    expect(stop).toHaveBeenCalledWith(1);
  });

  it('logs an uncaught exception with its origin, then stops with code 1', () => {
    const { proc, fatal, stop } = setup();
    const err = new TypeError('bad');
    proc.emit('uncaughtException', err, 'uncaughtException');
    expect(fatal).toHaveBeenCalledWith(
      expect.objectContaining({ err, kind: 'uncaughtException', origin: 'uncaughtException' }),
      'uncaughtException: stopping the process',
    );
    expect(stop).toHaveBeenCalledWith(1);
  });

  it('still stops when the logger throws', () => {
    const proc = new EventEmitter();
    const stop = vi.fn();
    installCrashHandlers(
      proc,
      {
        fatal: () => {
          throw new Error('logger down');
        },
      },
      stop,
    );
    proc.emit('uncaughtException', new Error('x'), 'uncaughtException');
    expect(stop).toHaveBeenCalledWith(1);
  });

  it('runs the graceful stop once, flushing held sends, and exits 1', async () => {
    const proc = new EventEmitter();
    const calls: string[] = [];
    const shutdown = createShutdown({
      forceExitMs: 28_000,
      stopTimers: () => {},
      cancelBoot: () => {},
      stopIndexBuild: async () => {},
      closeSockets: () => {},
      abortStreams: () => {},
      flushSends: async () => void calls.push('flushSends'),
      closeServer: async () => {},
      flushHeld: async () => void calls.push('flushHeld'),
      drainMail: async () => {},
      closeEngine: async () => {},
      drainBackground: async () => {},
      closePool: async () => {},
      exit: (code) => void calls.push(`exit:${code}`),
      stepFailed: () => {},
      now: () => 0,
    });
    installCrashHandlers(proc, { fatal: () => {} }, shutdown);
    proc.emit('unhandledRejection', new Error('a'), Promise.resolve());
    proc.emit('uncaughtException', new Error('b'), 'uncaughtException');
    await vi.waitFor(() => expect(calls.at(-1)).toBe('exit:1'));
    expect(calls).toEqual(['flushSends', 'flushHeld', 'exit:1']);
  });
});

describe('installSignalHandlers', () => {
  it('keeps listening after the first signal, so a second one does not kill the process', () => {
    const proc = new EventEmitter();
    const stop = vi.fn();
    installSignalHandlers(proc, stop);
    proc.emit('SIGTERM', 'SIGTERM');
    expect(proc.listenerCount('SIGTERM')).toBe(1);
    proc.emit('SIGTERM', 'SIGTERM');
    proc.emit('SIGINT', 'SIGINT');
    expect(stop).toHaveBeenCalledTimes(3);
    // The signal name never reaches the stop as an exit code.
    expect(stop.mock.calls.every((args) => args.length === 0)).toBe(true);
  });
});
