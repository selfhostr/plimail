import { describe, expect, it } from 'vitest';
import { retryOnConflict } from './folders.ts';

const pgError = (code: string) => Object.assign(new Error(code), { code });

describe('retryOnConflict', () => {
  it('runs the work again after a deadlock, a serialization failure or a unique violation', async () => {
    for (const code of ['40P01', '40001', '23505']) {
      let calls = 0;
      const result = await retryOnConflict(async () => {
        if (++calls === 1) throw pgError(code);
        return 'done';
      });
      expect([code, result, calls]).toEqual([code, 'done', 2]);
    }
  });

  it('throws any other error at once', async () => {
    let calls = 0;
    await expect(
      retryOnConflict(async () => {
        calls++;
        throw pgError('42P01');
      }),
    ).rejects.toThrow('42P01');
    expect(calls).toBe(1);
  });

  it('gives up after the last attempt with the conflict itself', async () => {
    let calls = 0;
    await expect(
      retryOnConflict(async () => {
        calls++;
        throw pgError('40P01');
      }, 3),
    ).rejects.toThrow('40P01');
    expect(calls).toBe(3);
  });
});
