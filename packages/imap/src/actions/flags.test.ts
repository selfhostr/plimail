import type { MessageRef } from '@plimail/contract';
import type { ImapFlow } from 'imapflow';
import { describe, expect, it, vi } from 'vitest';
import { fakeClient } from './fakeClient.ts';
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
const ref = (uid: number, over: Partial<MessageRef> = {}): MessageRef => ({
  accountId: 'a',
  folder: 'INBOX',
  uid,
  uidValidity: 7,
  messageId: `<m${uid}@x>`,
  ...over,
});
/** INBOX at UIDVALIDITY 7 holding UIDs 1..3 with Message-ID <m{uid}@x>; `store` replaces the STORE answer. */
function inbox(store?: (...args: unknown[]) => Promise<boolean>) {
  const fake = fakeClient({
    folders: { INBOX: [1, 2, 3].map((uid) => ({ uid, messageId: `<m${uid}@x>` })) },
    uidValidity: { INBOX: 7 },
  });
  const client = fake.client as unknown as Record<string, unknown>;
  if (store) client.messageFlagsAdd = store;
  const stores = () => fake.calls.filter((c) => c.name === 'flagsAdd' || c.name === 'flagsRemove');
  return {
    ...fake,
    stores,
    withClient: (async (_a: string, fn: (c: ImapFlow) => Promise<unknown>) => fn(fake.client)) as never,
  };
}

describe('setFlags', () => {
  it('an unconfirmed STORE is a failure, retried once, then thrown', async () => {
    const add = vi.fn(async () => false);
    const t = inbox(add);
    await expect(setFlags(t.withClient, [ref(1)], ['\\Seen'], 'add', { retryDelayMs: 0 })).rejects.toThrow(
      /no matching/,
    );
    expect(add).toHaveBeenCalledTimes(2);
  });
  it('succeeds on the second attempt', async () => {
    const add = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const t = inbox(add);
    const report = await setFlags(t.withClient, [ref(1), ref(2)], ['\\Seen'], 'add', { retryDelayMs: 0 });
    expect(add).toHaveBeenLastCalledWith('1,2', ['\\Seen'], { uid: true });
    expect(report).toEqual({ applied: [ref(1), ref(2)], gone: [], refused: [], skipped: [] });
  });
  it('remove mode removes', async () => {
    const t = inbox();
    await setFlags(t.withClient, [ref(3)], ['\\Flagged'], 'remove');
    expect(t.stores()).toEqual([{ name: 'flagsRemove', args: ['3', ['\\Flagged']] }]);
  });
  it('refuses a ref read under another UIDVALIDITY and never stores on it', async () => {
    const t = inbox();
    const stale = ref(2, { uidValidity: 6 });
    const report = await setFlags(t.withClient, [ref(1), stale], ['\\Seen'], 'add');
    expect(report.refused).toEqual([{ ref: stale, reason: 'uidvalidity_changed' }]);
    expect(report.applied).toEqual([ref(1)]);
    expect(t.stores()).toEqual([{ name: 'flagsAdd', args: ['1', ['\\Seen']] }]);
  });
  it('refuses a ref whose UID now holds another Message-ID, and reports a vanished UID as gone', async () => {
    const t = inbox();
    const other = ref(2, { messageId: '<someone-else@x>' });
    const report = await setFlags(t.withClient, [other, ref(9)], ['\\Seen'], 'add');
    expect(report).toEqual({
      applied: [],
      gone: [ref(9)],
      refused: [{ ref: other, reason: 'mismatch' }],
      skipped: [],
    });
    expect(t.stores()).toEqual([]);
  });
  it('a message without Message-ID is flagged only when its UIDVALIDITY was checked', async () => {
    const fake = fakeClient({ folders: { INBOX: [{ uid: 4 }] }, uidValidity: { INBOX: 7 } });
    const withClient = (async (_a: string, fn: (c: ImapFlow) => Promise<unknown>) =>
      fn(fake.client)) as never;
    const checked = ref(4, { messageId: null });
    const unchecked: MessageRef = { accountId: 'a', folder: 'INBOX', uid: 4, messageId: null };
    expect((await setFlags(withClient, [checked], ['\\Seen'], 'add')).applied).toEqual([checked]);
    expect((await setFlags(withClient, [unchecked], ['\\Seen'], 'add')).refused).toEqual([
      { ref: unchecked, reason: 'unprovable' },
    ]);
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
    const res = await markAllRead(async (_a, fn) => fn(client), 'a', 'INBOX', {
      uidCeiling: 1200,
      skipUids: new Set([1]),
    });
    expect(res).toEqual({ marked: 1199, skipped: 1, uidCeiling: 1200 });
    expect(add).toHaveBeenCalledTimes(3);
  });
  it('an unconfirmed chunk throws with progress', async () => {
    const add = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    const uids = Array.from({ length: 600 }, (_, i) => i + 1);
    const client = lockable({ search: async () => uids, messageFlagsAdd: add });
    await expect(
      markAllRead(async (_a, fn) => fn(client), 'a', 'INBOX', {
        uidCeiling: 600,
        retryDelaysMs: [],
        chunkRetryDelayMs: 0,
      }),
    ).rejects.toThrow(/marked 500 of 600/);
  });
  it('searches under the ceiling and never stores past it, even when the server answers more', async () => {
    const search = vi.fn(async () => [2, 4, 9]);
    const add = vi.fn(async () => true);
    const client = lockable({ search, messageFlagsAdd: add });
    const res = await markAllRead(async (_a, fn) => fn(client), 'a', 'INBOX', { uidCeiling: 4 });
    expect(search).toHaveBeenCalledWith({ seen: false, uid: '1:4' }, { uid: true });
    expect(add).toHaveBeenCalledWith('2,4', ['\\Seen'], { uid: true });
    expect(res).toEqual({ marked: 2, skipped: 0, uidCeiling: 4 });
  });
  it('a retry keeps the first ceiling and re-reads the UIDs to skip', async () => {
    const search = vi.fn().mockRejectedValueOnce(new Error('socket hang up')).mockResolvedValue([1, 2, 3]);
    const add = vi.fn(async () => true);
    const client = lockable({ search, messageFlagsAdd: add });
    const skips = [[1], [1, 2]];
    let reads = 0;
    const res = await markAllRead(async (_a, fn) => fn(client), 'a', 'INBOX', {
      uidCeiling: 3,
      retryDelaysMs: [0],
      skipUids: async () => skips[reads++] ?? [],
    });
    expect(search.mock.calls.map((c) => c[0])).toEqual([
      { seen: false, uid: '1:3' },
      { seen: false, uid: '1:3' },
    ]);
    // the failed attempt never got to read the skip list: the retry reads it once, fresh
    expect(reads).toBe(1);
    expect(add).toHaveBeenCalledWith('2,3', ['\\Seen'], { uid: true });
    expect(res).toEqual({ marked: 2, skipped: 1, uidCeiling: 3 });
  });
  it('counts the chunks a failed attempt had confirmed: the retry no longer finds them UNSEEN', async () => {
    const all = Array.from({ length: 600 }, (_, i) => i + 1);
    const search = vi.fn().mockResolvedValueOnce(all).mockResolvedValue(all.slice(500));
    const add = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockResolvedValue(true);
    const client = lockable({ search, messageFlagsAdd: add });
    const res = await markAllRead(async (_a, fn) => fn(client), 'a', 'INBOX', {
      uidCeiling: 600,
      retryDelaysMs: [0],
    });
    expect(res).toEqual({ marked: 600, skipped: 0, uidCeiling: 600 });
  });
  it('a ceiling of 0 marks nothing and opens no connection', async () => {
    const withClient = vi.fn();
    expect(await markAllRead(withClient as never, 'a', 'INBOX', { uidCeiling: 0 })).toEqual({
      marked: 0,
      skipped: 0,
      uidCeiling: 0,
    });
    expect(withClient).not.toHaveBeenCalled();
  });
  it('refuses a renumbered folder at once, without a retry or a store', async () => {
    const search = vi.fn(async () => [1]);
    const add = vi.fn(async () => true);
    const client = Object.assign(lockable({ search, messageFlagsAdd: add }), {
      mailbox: { uidValidity: 8n },
    });
    let leases = 0;
    await expect(
      markAllRead(
        async (_a, fn) => {
          leases++;
          return fn(client);
        },
        'a',
        'INBOX',
        { uidCeiling: 5, uidValidity: 7, retryDelaysMs: [0, 0] },
      ),
    ).rejects.toMatchObject({ name: 'MessageMismatchError', code: 'uidvalidity_changed' });
    expect(leases).toBe(1);
    expect(search).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });
  it('refuses as unprovable when the client has no open mailbox to read the UIDVALIDITY from', async () => {
    const search = vi.fn(async () => [1]);
    const add = vi.fn(async () => true);
    const client = lockable({ search, messageFlagsAdd: add });
    let leases = 0;
    await expect(
      markAllRead(
        async (_a, fn) => {
          leases++;
          return fn(client);
        },
        'a',
        'INBOX',
        { uidCeiling: 5, uidValidity: 7, retryDelaysMs: [0, 0] },
      ),
    ).rejects.toMatchObject({ name: 'MessageMismatchError', code: 'unprovable' });
    expect(leases).toBe(1);
    expect(search).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });
});
