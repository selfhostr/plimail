import bcrypt from 'bcryptjs';
import { afterAll, describe, expect, it } from 'vitest';
import {
  BCRYPT_MAX_QUEUE,
  BCRYPT_TASK_TIMEOUT_MS,
  BcryptBusyError,
  bcryptCompare,
  bcryptHash,
  closeBcryptPool,
  configureBcryptPool,
} from './bcryptPool.ts';

afterAll(closeBcryptPool);

describe('bcryptPool', () => {
  it('produces and checks hashes that plain bcryptjs reads (existing rows keep working)', async () => {
    const hash = await bcryptHash('correct horse', 10);
    expect(hash).toMatch(/^\$2[ab]\$10\$/);
    expect(bcrypt.compareSync('correct horse', hash)).toBe(true);
    expect(await bcryptCompare('correct horse', hash)).toBe(true);
    expect(await bcryptCompare('wrong horse', hash)).toBe(false);
    expect(await bcryptCompare('x', bcrypt.hashSync('x', 4))).toBe(true);
  });

  it('rejects a malformed hash instead of hanging', async () => {
    await expect(bcryptCompare('x', 'not a hash')).resolves.toBe(false);
  });

  it('keeps the event loop free while several hashes run', async () => {
    await bcryptHash('warm up the workers', 4);
    let beats = 0;
    const timer = setInterval(() => beats++, 10);
    const t0 = performance.now();
    await Promise.all(Array.from({ length: 3 }, (_, i) => bcryptHash(`password ${i}`, 12)));
    const elapsed = performance.now() - t0;
    clearInterval(timer);
    // On the calling thread the loop would be blocked for the 100 ms slices of bcryptjs: a few beats.
    expect(beats).toBeGreaterThan((elapsed / 10) * 0.5);
  });

  it('refuses a job when the queue is full, then takes jobs again', async () => {
    configureBcryptPool({ maxQueue: 2 });
    try {
      // Cost 20 takes about a minute: these two stay in the queue.
      const slow = [bcryptHash('a', 20), bcryptHash('b', 20)].map((p) => p.catch((e: unknown) => e));
      await expect(bcryptHash('c', 4)).rejects.toBeInstanceOf(BcryptBusyError);
      await expect(
        bcryptCompare('c', '$2a$04$abcdefghijklmnopqrstuuabcdefghijklmnopqrstuvwxyz01234'),
      ).rejects.toBeInstanceOf(BcryptBusyError);
      await closeBcryptPool(); // ends the two slow jobs
      expect((await Promise.all(slow)).every((e) => e instanceof Error)).toBe(true);
    } finally {
      configureBcryptPool({ maxQueue: BCRYPT_MAX_QUEUE });
    }
    expect(await bcryptHash('after', 4)).toMatch(/^\$2[ab]\$04\$/);
  });

  it('replaces a worker whose job runs too long, and sends the jobs behind it again', async () => {
    await bcryptHash('warm up', 4);
    configureBcryptPool({ timeoutMs: 1500 });
    try {
      const stuck = bcryptHash('a', 20);
      const behind = bcryptHash('b', 4); // may share the stuck worker (one thread on small machines)
      await expect(stuck).rejects.toBeInstanceOf(BcryptBusyError);
      expect(await behind).toMatch(/^\$2[ab]\$04\$/);
    } finally {
      configureBcryptPool({ timeoutMs: BCRYPT_TASK_TIMEOUT_MS });
    }
    expect(await bcryptHash('still works', 4)).toMatch(/^\$2[ab]\$04\$/);
  });

  it('starts again after the pool was closed', async () => {
    await closeBcryptPool();
    const hash = await bcryptHash('again', 4);
    expect(await bcryptCompare('again', hash)).toBe(true);
  });
});
