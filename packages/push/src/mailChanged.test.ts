import { describe, expect, it, vi } from 'vitest';
import type { PushDeviceTarget } from './devices.ts';
import { changesMailState, createMailChangedPusher, MAIL_CHANGED_BODY, readsChat } from './mailChanged.ts';

const target = (id: string, platform: 'ios' | 'android'): PushDeviceTarget => ({
  id,
  platform,
  endpoint: `https://relay.test/push/${id}`,
  p256dh: 'k',
  auth: 'a',
  previews: false,
});

function setup(targets: PushDeviceTarget[], badge?: () => Promise<number>) {
  let t = 1_000_000;
  const timers: Array<{ fn: () => void; ms: number; live: boolean }> = [];
  const send = vi.fn(async () => {});
  const pusher = createMailChangedPusher({
    devices: {
      any: async () => targets.length > 0,
      targets: async () => targets,
      removeIds: async () => {},
      touch: async () => {},
    },
    send,
    ...(badge ? { badge } : {}),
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
    expect(timers[1]?.ms).toBe(4_000);
    await run();
    expect(send).toHaveBeenCalledTimes(1);
    expect(timers[2]?.ms).toBe(80_000); // 90 s since the last push
    advance(80_000);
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

const SILENT = { ttl: 3600, urgency: 'low', topic: 'sync' };
const CLEAR = { ttl: 86_400, urgency: 'normal', topic: 'sync', clearBadge: true };

describe('the icon, once nothing is unread', () => {
  it('is cleared by the push itself, without waiting for the interval of the silent ones', async () => {
    let unread = 1;
    const { pusher, send, run, advance } = setup([target('a', 'ios')], async () => unread);
    pusher.changed('u');
    await run();
    expect(send).toHaveBeenLastCalledWith(expect.anything(), MAIL_CHANGED_BODY, SILENT);
    unread = 0;
    advance(10_000);
    pusher.changed('u');
    await run();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(expect.anything(), MAIL_CHANGED_BODY, CLEAR);
  });

  it('goes out at once again only when something unread came in between', async () => {
    const { pusher, send, timers, run, advance } = setup([target('a', 'ios')], async () => 0);
    pusher.changed('u');
    await run();
    expect(send).toHaveBeenCalledTimes(1);
    advance(10_000);
    pusher.changed('u');
    await run();
    expect(send).toHaveBeenCalledTimes(1);
    expect(timers.at(-1)?.ms).toBe(80_000);
    pusher.arrived('u');
    pusher.changed('u');
    await run();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(expect.anything(), MAIL_CHANGED_BODY, CLEAR);
  });

  it('keeps the zero on the later pushes: Apple holds only the last one for a phone that is off', async () => {
    const { pusher, send, run, advance } = setup([target('a', 'ios')], async () => 0);
    pusher.changed('u');
    await run();
    advance(100_000);
    pusher.changed('u');
    await run();
    expect(send).toHaveBeenLastCalledWith(expect.anything(), MAIL_CHANGED_BODY, { ...CLEAR, urgency: 'low' });
  });

  it('follows a chat read too, which sends nothing while something is unread or when it is clear already', async () => {
    let unread = 1;
    const { pusher, send, run, advance } = setup([target('a', 'ios')], async () => unread);
    pusher.chatRead('u');
    await run();
    expect(send).not.toHaveBeenCalled();
    unread = 0;
    pusher.chatRead('u');
    await run();
    expect(send).toHaveBeenCalledTimes(1);
    advance(100_000);
    pusher.chatRead('u');
    await run();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('stays as it is when the count cannot be read, and is tried again when no phone was reached', async () => {
    let fail = true;
    const { pusher, send, run, advance } = setup([target('a', 'ios')], async () => {
      if (fail) throw new Error('database away');
      return 0;
    });
    pusher.changed('u');
    await run();
    expect(send).toHaveBeenLastCalledWith(expect.anything(), MAIL_CHANGED_BODY, SILENT);
    fail = false;
    send.mockRejectedValueOnce(new Error('refused'));
    pusher.chatRead('u');
    await run();
    expect(send).toHaveBeenCalledTimes(2);
    advance(10_000);
    pusher.chatRead('u');
    await run();
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('does not count for a user without a phone', async () => {
    const badge = vi.fn(async () => 0);
    const { pusher, run } = setup([], badge);
    pusher.changed('u');
    await run();
    expect(badge).not.toHaveBeenCalled();
  });
});

describe('the events that move the icon', () => {
  it('tells a chat read from the other chat events', () => {
    expect(readsChat({ type: 'chat', kind: 'read' })).toBe(true);
    expect(readsChat({ type: 'chat', kind: 'message' })).toBe(false);
    expect(readsChat({ type: 'sync_complete' })).toBe(false);
  });
});
