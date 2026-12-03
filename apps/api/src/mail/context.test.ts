import { describe, expect, it } from 'vitest';
import { REPAIR_RETRY_MS } from './body.ts';
import { MailRuntime, REPAIR_FAILED_MAX } from './context.ts';

describe('MailRuntime failed body repairs', () => {
  it('holds a failure for REPAIR_RETRY_MS, then forgets it', () => {
    let t = 1_000_000;
    const rt = new MailRuntime(() => t);
    expect(rt.repairFailedRecently('m1')).toBe(false);
    rt.noteRepairFailed('m1');
    t += REPAIR_RETRY_MS - 1;
    expect(rt.repairFailedRecently('m1')).toBe(true);
    t += 1;
    expect(rt.repairFailedRecently('m1')).toBe(false);
    expect(rt.repairFailedCount).toBe(0);
  });

  it('drops expired failures as new ones arrive', () => {
    let t = 1_000_000;
    const rt = new MailRuntime(() => t);
    for (let i = 0; i < 100; i++) rt.noteRepairFailed(`old${i}`);
    t += REPAIR_RETRY_MS;
    rt.noteRepairFailed('fresh');
    expect(rt.repairFailedCount).toBe(1);
    expect(rt.repairFailedRecently('fresh')).toBe(true);
  });

  it('keeps at most REPAIR_FAILED_MAX, oldest first out', () => {
    const rt = new MailRuntime(() => 5);
    for (let i = 0; i <= REPAIR_FAILED_MAX; i++) rt.noteRepairFailed(`m${i}`);
    expect(rt.repairFailedCount).toBe(REPAIR_FAILED_MAX);
    expect(rt.repairFailedRecently('m0')).toBe(false);
    expect(rt.repairFailedRecently(`m${REPAIR_FAILED_MAX}`)).toBe(true);
  });
});

describe('MailRuntime background work at shutdown', () => {
  const warned: string[] = [];
  const log = { warn: (_o: unknown, msg: string) => void warned.push(msg) } as never;

  it('drain waits for the running tasks and those they start, up to its budget', async () => {
    const rt = new MailRuntime();
    const done: string[] = [];
    rt.background(log, 'empty', async () => {
      await new Promise((r) => setTimeout(r, 5));
      rt.background(log, 'sync', async () => void done.push('sync'));
      done.push('empty');
    });
    await expect(rt.drain(1_000)).resolves.toBe(true);
    expect(done).toEqual(['empty', 'sync']);
    expect(rt.pendingCount).toBe(0);
    await expect(rt.drain(0)).resolves.toBe(true);
  });

  it('drain gives up after its budget and leaves the task running', async () => {
    const rt = new MailRuntime();
    let finish = () => {};
    rt.background(log, 'slow', () => new Promise<void>((r) => (finish = r)));
    await expect(rt.drain(10)).resolves.toBe(false);
    expect(rt.pendingCount).toBe(1);
    finish();
    await rt.idle();
    expect(rt.pendingCount).toBe(0);
  });

  it('close refuses new tasks, logged, and waits for the running ones', async () => {
    warned.length = 0;
    const rt = new MailRuntime();
    let fail = (_e: Error) => {};
    rt.background(log, 'push', () => new Promise<void>((_r, reject) => (fail = reject)));
    const closing = rt.close(1_000);
    let ran = false;
    rt.background(log, 'late', async () => {
      ran = true;
    });
    await Promise.resolve();
    fail(new Error('connection closed'));
    await expect(closing).resolves.toBe(true);
    expect(ran).toBe(false);
    expect(warned).toEqual(['late not started: the server is shutting down', 'push failed']);
  });
});
