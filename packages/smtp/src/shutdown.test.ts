import { describe, expect, it, vi } from 'vitest';
import type { HeldSends } from './held.ts';
import type { ScheduledSender } from './scheduled/sender.ts';
import { flushHeld, flushSends } from './shutdown.ts';

const held = (flush: () => Promise<number>) =>
  ({ beginShutdown: vi.fn(), flush: vi.fn(flush) }) as unknown as HeldSends & {
    beginShutdown: ReturnType<typeof vi.fn>;
    flush: ReturnType<typeof vi.fn>;
  };

describe('graceful stop', () => {
  it('stops holding new sends before it delivers the held ones, and stops the scheduled sender', async () => {
    const order: string[] = [];
    const h = held(async () => {
      order.push('flush');
      return 2;
    });
    h.beginShutdown.mockImplementation(() => order.push('begin'));
    const scheduled = { stop: vi.fn(async () => void order.push('stop')) } as unknown as ScheduledSender;
    await flushSends(h, scheduled, 1234);
    expect(order[0]).toBe('begin');
    expect(order.sort()).toEqual(['begin', 'flush', 'stop']);
    expect(h.flush).toHaveBeenCalledWith(1234);
    expect(scheduled.stop).toHaveBeenCalledWith(1234);
  });

  it('never rejects: a failing flush or stop does not keep the process from exiting', async () => {
    const h = held(async () => {
      throw new Error('smtp down');
    });
    const scheduled = {
      stop: vi.fn(async () => {
        throw new Error('stuck');
      }),
    } as unknown as ScheduledSender;
    await expect(flushSends(h, scheduled)).resolves.toBeUndefined();
    await expect(flushSends(h, null)).resolves.toBeUndefined();
    await expect(flushHeld(h, 100)).resolves.toBeUndefined();
  });

  it('the last flush never waits a negative time', async () => {
    const h = held(async () => 0);
    await flushHeld(h, -5);
    expect(h.flush).toHaveBeenCalledWith(0);
  });
});
