import { describe, expect, it, vi } from 'vitest';
import { MailRuntime } from './mail/context.ts';
import { createShutdown, MAIL_DRAIN_MS } from './shutdown.ts';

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
      drainMail: async (ms: number) => void calls.push(`drainMail:${ms}`),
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
      `drainMail:${MAIL_DRAIN_MS}`,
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

  it('gives the mail drain only what the engine and the pool do not need', async () => {
    const { calls, parts: p } = parts();
    let t = 0;
    // flushHeld took 22 s: 28 - 4 - 22 = 2 s left for the drain
    createShutdown({
      ...p,
      now: () => t,
      flushHeld: async () => {
        t = 22_000;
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
      'pool',
      'exit:0',
    ]);
    expect(runtime.pendingCount).toBe(0);
  });
});
