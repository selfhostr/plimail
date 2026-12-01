import bcrypt from 'bcryptjs';
import { afterAll, describe, expect, it } from 'vitest';
import { bcryptCompare, bcryptHash, closeBcryptPool } from './bcryptPool.ts';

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

  it('starts again after the pool was closed', async () => {
    await closeBcryptPool();
    const hash = await bcryptHash('again', 4);
    expect(await bcryptCompare('again', hash)).toBe(true);
  });
});
