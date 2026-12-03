import { ApiError, NetworkError } from '@plimail/client';
import { describe, expect, it, vi } from 'vitest';
import { createFlagQueue, MAX_ATTEMPTS, type QueuedFlag } from './queue.ts';
import { memoryStore } from './store.ts';

const describe404 = (i: QueuedFlag) => `refused ${i.messageId}`;

async function queueFor(user = 'u1') {
  const kv = memoryStore();
  const q = createFlagQueue(kv, () => 1);
  await q.load(user);
  return { kv, q };
}

describe('flag queue', () => {
  it('keeps one change per message and flag: the last one', async () => {
    const { q, kv } = await queueFor();
    await q.add({ messageId: 'a', flag: 'read', value: true });
    await q.add({ messageId: 'a', flag: 'read', value: false });
    await q.add({ messageId: 'a', flag: 'starred', value: true });
    expect(q.list().map((i) => [i.key, i.value])).toEqual([
      ['a:read', false],
      ['a:starred', true],
    ]);
    expect((await kv.getAll<QueuedFlag>('queue')).length).toBe(2);
  });

  it('sends in order, and stops at a network failure, keeping the rest for later', async () => {
    const { q } = await queueFor();
    await q.add({ messageId: 'a', flag: 'read', value: true });
    await q.add({ messageId: 'b', flag: 'read', value: true });
    await q.add({ messageId: 'c', flag: 'read', value: true });
    const send = vi.fn(async (i: QueuedFlag) => {
      if (i.messageId === 'b') throw new NetworkError('mail.setRead', new Error('down'));
    });
    expect(await q.flush(send, describe404)).toEqual(['a']);
    expect(send).toHaveBeenCalledTimes(2);
    expect(q.list().map((i) => [i.messageId, i.state])).toEqual([
      ['b', 'pending'],
      ['c', 'pending'],
    ]);
  });

  it('keeps a refused change visible with why, and goes on with the others', async () => {
    const { q } = await queueFor();
    await q.add({ messageId: 'gone', flag: 'starred', value: true });
    await q.add({ messageId: 'b', flag: 'read', value: true });
    const send = vi.fn(async (i: QueuedFlag) => {
      if (i.messageId === 'gone') throw new ApiError('mail.setStar', 404, { error: 'Message not found' });
    });
    expect(await q.flush(send, describe404)).toEqual(['b']);
    expect(q.list()).toEqual([
      expect.objectContaining({ messageId: 'gone', state: 'failed', error: 'refused gone' }),
    ]);
    // Failed entries are not sent again on their own.
    await q.flush(send, describe404);
    expect(send).toHaveBeenCalledTimes(2);
    await q.dismiss('gone:starred');
    expect(q.list()).toEqual([]);
  });

  it('retries a server error, then gives up and says so', async () => {
    const { q } = await queueFor();
    await q.add({ messageId: 'a', flag: 'read', value: true });
    const send = async () => {
      throw new ApiError('mail.setRead', 503, { error: 'busy' });
    };
    for (let n = 1; n < MAX_ATTEMPTS; n++) {
      await q.flush(send, describe404);
      expect(q.list()[0]).toEqual(expect.objectContaining({ state: 'pending', attempts: n }));
    }
    await q.flush(send, describe404);
    expect(q.list()[0]).toEqual(expect.objectContaining({ state: 'failed', error: 'refused a' }));
  });

  it('never sends another user’s changes', async () => {
    const kv = memoryStore();
    const first = createFlagQueue(kv);
    await first.load('u1');
    await first.add({ messageId: 'a', flag: 'read', value: true });
    const second = createFlagQueue(kv);
    await second.load('u2');
    expect(second.list()).toEqual([]);
    expect(await kv.getAll('queue')).toEqual([]);
  });

  it('survives a reload', async () => {
    const kv = memoryStore();
    const before = createFlagQueue(kv);
    await before.load('u1');
    await before.add({ messageId: 'a', flag: 'read', value: false });
    const after = createFlagQueue(kv);
    await after.load('u1');
    expect(after.list().map((i) => i.key)).toEqual(['a:read']);
  });
});
