import { describe, expect, it, vi } from 'vitest';
import type { PushDeviceTarget } from './devices.ts';
import { changesMailState, createMailChangedPusher, MAIL_CHANGED_BODY } from './mailChanged.ts';

const target = (id: string, platform: 'ios' | 'android'): PushDeviceTarget => ({
  id,
  platform,
  endpoint: `https://relay.test/push/${id}`,
  p256dh: 'k',
  auth: 'a',
  previews: false,
});

function setup(targets: PushDeviceTarget[]) {
  let t = 1_000_000;
  const timers: Array<{ fn: () => void; ms: number; live: boolean }> = [];
  const send = vi.fn(async () => {});
  const pusher = createMailChangedPusher({
    devices: {
      any: async () => true,
      targets: async () => targets,
      removeIds: async () => {},
      touch: async () => {},
    },
    send,
    log: { warn: () => {}, error: () => {} },
    now: () => t,
    schedule: (fn, ms) => {
      const e = { fn, ms, live: true };
      timers.push(e);
      return { cancel: () => (e.live = false) };
    },
  });
  const run = async () => {
    const due = timers.filter((e) => e.live);
    for (const e of due) {
      e.live = false;
      e.fn();
    }
    await new Promise((r) => setTimeout(r, 0));
  };
  return { pusher, send, timers, run, advance: (ms: number) => (t += ms) };
}

describe('changesMailState', () => {
  it('reacts to reads, moves, deletes and synced flags, not to stars or new mail', () => {
    expect(changesMailState({ type: 'message_flags', changes: [{ is_read: true }] })).toBe(true);
    expect(changesMailState({ type: 'message_flags', changes: [{ is_read: false }] })).toBe(false);
    expect(changesMailState({ type: 'message_flags', changes: [{}] })).toBe(false);
    expect(changesMailState({ type: 'folder_updated' })).toBe(true);
    expect(changesMailState({ type: 'flags_synced' })).toBe(true);
    expect(changesMailState({ type: 'sync_complete' })).toBe(true);
    expect(changesMailState({ type: 'new_messages' })).toBe(false);
  });
});

describe('createMailChangedPusher', () => {
  it('sends one silent push to iOS installs only, with the sync topic and a short TTL', async () => {
    const { pusher, send, run } = setup([target('a', 'ios'), target('b', 'android')]);
    pusher.changed('u');
    await run();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: 'https://relay.test/push/a' }),
      MAIL_CHANGED_BODY,
      { ttl: 3600, urgency: 'low', topic: 'sync' },
    );
  });

  it('coalesces a burst into one push and spaces the next one', async () => {
    const { pusher, send, timers, run, advance } = setup([target('a', 'ios')]);
    pusher.changed('u');
    pusher.changed('u');
    expect(timers).toHaveLength(1);
    await run();
    advance(10_000);
    pusher.changed('u');
    expect(timers[1]?.ms).toBe(80_000); // 90 s since the last push
    await run();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('sends nothing to a user without an iOS install', async () => {
    const { pusher, send, run } = setup([target('b', 'android')]);
    pusher.changed('u');
    await run();
    expect(send).not.toHaveBeenCalled();
  });
});
