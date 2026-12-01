import type { ImapFlow } from 'imapflow';
import { describe, expect, it, vi } from 'vitest';
import {
  FLAG_PUSH_MAX_ATTEMPTS,
  FlagPushQueue,
  LOCAL_WINS_WINDOW_MS,
  serverMayOverwrite,
} from './flagPush.ts';
import { setFlags } from './flags.ts';
import { markAllRead } from './markAllRead.ts';

const lockable = (extra: object) =>
  ({ getMailboxLock: async () => ({ release() {} }), ...extra }) as unknown as ImapFlow;
const ref = (uid: number) => ({ accountId: 'a', folder: 'INBOX', uid, messageId: null });

describe('setFlags', () => {
  it('an unconfirmed STORE is a failure, retried once, then thrown', async () => {
    const add = vi.fn(async () => false);
    const client = lockable({ messageFlagsAdd: add });
    await expect(
      setFlags(async (_a, fn) => fn(client), [ref(1)], ['\\Seen'], 'add', { retryDelayMs: 0 }),
    ).rejects.toThrow(/no matching/);
    expect(add).toHaveBeenCalledTimes(2);
  });
  it('succeeds on the second attempt', async () => {
    const add = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const client = lockable({ messageFlagsAdd: add });
    await setFlags(async (_a, fn) => fn(client), [ref(1), ref(2)], ['\\Seen'], 'add', { retryDelayMs: 0 });
    expect(add).toHaveBeenLastCalledWith('1,2', ['\\Seen'], { uid: true });
  });
  it('remove mode removes', async () => {
    const remove = vi.fn(async () => true);
    const client = lockable({ messageFlagsRemove: remove });
    await setFlags(async (_a, fn) => fn(client), [ref(3)], ['\\Flagged'], 'remove');
    expect(remove).toHaveBeenCalledWith('3', ['\\Flagged'], { uid: true });
  });
});

describe('local-wins window', () => {
  it('blocks the server value for 30 s', () => {
    expect(serverMayOverwrite(1000, 1000 + LOCAL_WINS_WINDOW_MS - 1)).toBe(false);
    expect(serverMayOverwrite(1000, 1000 + LOCAL_WINDOW())).toBe(true);
    expect(serverMayOverwrite(null, 5)).toBe(true);
  });
});
const LOCAL_WINDOW = () => LOCAL_WINS_WINDOW_MS;

describe('FlagPushQueue', () => {
  const op = { accountId: 'a', messageId: '<m>', flag: 'read' as const, value: true };
  it('re-bumps the marker every cycle while the op waits, and clears it on success', async () => {
    let fail = true;
    const hooks = {
      isConnected: () => true,
      push: vi.fn(async () => {
        if (fail) throw new Error('down');
        return true;
      }),
      bumpMarker: vi.fn(async () => {}),
      clearMarker: vi.fn(async () => {}),
    };
    const q = new FlagPushQueue(hooks);
    q.enqueue(op);
    await q.reconcile();
    await q.reconcile();
    expect(hooks.bumpMarker).toHaveBeenCalledTimes(2);
    expect(q.size).toBe(1);
    fail = false;
    await q.reconcile();
    expect(q.size).toBe(0);
    expect(hooks.clearMarker).toHaveBeenCalledTimes(1);
  });
  it('does not push for a disconnected account', async () => {
    const hooks = {
      isConnected: () => false,
      push: vi.fn(),
      bumpMarker: vi.fn(async () => {}),
      clearMarker: vi.fn(async () => {}),
    };
    const q = new FlagPushQueue(hooks);
    q.enqueue(op);
    await q.reconcile();
    expect(hooks.push).not.toHaveBeenCalled();
    expect(q.size).toBe(1);
  });
  it('gives up after the attempt cap and clears the marker', async () => {
    const hooks = {
      isConnected: () => true,
      push: vi.fn(async () => {
        throw new Error('x');
      }),
      bumpMarker: vi.fn(async () => {}),
      clearMarker: vi.fn(async () => {}),
    };
    const q = new FlagPushQueue(hooks);
    q.enqueue(op);
    for (let i = 0; i < FLAG_PUSH_MAX_ATTEMPTS; i++) await q.reconcile();
    expect(q.size).toBe(0);
    expect(hooks.clearMarker).toHaveBeenCalledTimes(1);
  });
});

describe('markAllRead', () => {
  it('skips cached unread-by-user UIDs and chunks by 500', async () => {
    const uids = Array.from({ length: 1200 }, (_, i) => i + 1);
    const add = vi.fn(async () => true);
    const client = lockable({ search: async () => uids, messageFlagsAdd: add });
    const n = await markAllRead(async (_a, fn) => fn(client), 'a', 'INBOX', { skipUids: new Set([1]) });
    expect(n).toBe(1199);
    expect(add).toHaveBeenCalledTimes(3);
  });
  it('an unconfirmed chunk throws with progress', async () => {
    const add = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    const uids = Array.from({ length: 600 }, (_, i) => i + 1);
    const client = lockable({ search: async () => uids, messageFlagsAdd: add });
    await expect(
      markAllRead(async (_a, fn) => fn(client), 'a', 'INBOX', { retryDelaysMs: [], chunkRetryDelayMs: 0 }),
    ).rejects.toThrow(/marked 500 of 600/);
  });
});
