import { describe, expect, it } from 'vitest';
import { MessageMismatchError } from '../engine/errors.ts';
import { FLAG_PUSH_MAX_ATTEMPTS } from './flagPush.ts';
import { type MarkAllReadOp, MarkAllReadQueue } from './markAllReadQueue.ts';

function setup(run: (op: MarkAllReadOp) => Promise<number> = async () => 3) {
  const calls: string[] = [];
  const connected = new Set<string>();
  const queue = new MarkAllReadQueue({
    isConnected: (accountId) => connected.has(accountId),
    run: async (op) => {
      calls.push(`run ${op.folder} <= ${op.uidCeiling}`);
      return { marked: await run(op), skipped: 0, uidCeiling: op.uidCeiling };
    },
    hold: async (op) => {
      calls.push(`hold ${op.folder} <= ${op.uidCeiling}`);
    },
  });
  const marker = { begun: 0, ended: 0, begin() {}, end() {} };
  marker.begin = () => void marker.begun++;
  marker.end = () => void marker.ended++;
  const op = (over: Partial<MarkAllReadOp> = {}): MarkAllReadOp => ({
    accountId: 'a',
    folder: 'INBOX',
    uidCeiling: 10,
    uidValidity: 7,
    since: new Date(0),
    marker,
    ...over,
  });
  return { queue, calls, connected, marker, op };
}

describe('MarkAllReadQueue', () => {
  it('keeps a held op read on every tick until it is released, and brackets its marker', async () => {
    const t = setup();
    const op = t.op();
    t.queue.hold(op);
    t.queue.hold(op);
    await t.queue.tick();
    await t.queue.tick();
    expect(t.calls).toEqual(['hold INBOX <= 10', 'hold INBOX <= 10']);
    expect(t.marker).toMatchObject({ begun: 1, ended: 0 });
    t.queue.release(op);
    t.queue.release(op);
    await t.queue.tick();
    expect(t.calls).toHaveLength(2);
    expect(t.marker).toMatchObject({ begun: 1, ended: 1 });
  });

  it('runs a queued op only once its account is connected, holding its rows read meanwhile', async () => {
    const t = setup();
    t.queue.enqueue(t.op());
    await t.queue.tick();
    await t.queue.tick();
    expect(t.calls).toEqual(['hold INBOX <= 10', 'hold INBOX <= 10']);
    expect(t.queue.size).toBe(1);
    t.connected.add('a');
    await t.queue.tick();
    expect(t.calls.slice(2)).toEqual(['hold INBOX <= 10', 'run INBOX <= 10']);
    expect(t.queue.size).toBe(0);
    expect(t.marker).toMatchObject({ begun: 1, ended: 1 });
    // nothing is held any more: the next sync takes the server's (now \Seen) state
    await t.queue.tick();
    expect(t.calls).toHaveLength(4);
  });

  it('keeps retrying a failure, and gives up after the last attempt or on a renumbered folder', async () => {
    let fail: Error | null = new Error('socket hang up');
    const t = setup(async () => {
      if (fail) throw fail;
      return 0;
    });
    t.connected.add('a');
    t.queue.enqueue(t.op());
    for (let i = 1; i < FLAG_PUSH_MAX_ATTEMPTS; i++) await t.queue.reconcile();
    expect(t.queue.size).toBe(1);
    expect(t.marker.ended).toBe(0);
    await t.queue.reconcile();
    expect(t.queue.size).toBe(0);
    expect(t.marker.ended).toBe(1);

    fail = new MessageMismatchError('uidvalidity_changed', 'INBOX was renumbered');
    t.queue.enqueue(t.op());
    await t.queue.reconcile();
    expect(t.queue.size).toBe(0);
    expect(t.marker.ended).toBe(2);
  });

  it('one op per folder: a later click replaces an earlier one, never lowering its ceiling', async () => {
    const t = setup();
    const first = t.op({ uidCeiling: 20, since: new Date(1000) });
    t.queue.enqueue(first);
    t.queue.enqueue(t.op({ uidCeiling: 15, since: new Date(2000) }));
    t.queue.enqueue(t.op({ folder: 'Archive', uidCeiling: 4 }));
    expect(t.queue.size).toBe(2);
    // the replaced op is no longer held; its marker ended
    expect(t.marker).toMatchObject({ begun: 3, ended: 1 });
    t.connected.add('a');
    await t.queue.reconcile();
    expect(t.calls).toEqual(['run INBOX <= 20', 'run Archive <= 4']);
    // another numbering: the earlier ceiling means nothing there
    t.queue.enqueue(t.op({ uidCeiling: 20 }));
    t.queue.enqueue(t.op({ uidCeiling: 5, uidValidity: 8 }));
    await t.queue.reconcile();
    expect(t.calls.at(-1)).toBe('run INBOX <= 5');
  });

  it('forgets the ops of a stopped account', async () => {
    const t = setup();
    t.queue.enqueue(t.op());
    t.queue.enqueue(t.op({ accountId: 'b' }));
    t.queue.forget('a');
    expect(t.queue.size).toBe(1);
    expect(t.marker.ended).toBe(1);
  });
});
