import { describe, expect, it } from 'vitest';
import { repathFolderKeys, retryOnConflict } from './folders.ts';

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

describe('repathFolderKeys', () => {
  const A = 'acc-a';
  it('moves the folder and its subtree of that account only, keeping order and other entries', () => {
    expect(
      repathFolderKeys(
        [`${A}:Work`, `${A}:Work/2026`, `${A}:Workshop`, 'acc-b:Work', `${A}:INBOX`, 42],
        A,
        'Work',
        'Old/Work',
        '/',
      ),
    ).toEqual([`${A}:Old/Work`, `${A}:Old/Work/2026`, `${A}:Workshop`, 'acc-b:Work', `${A}:INBOX`, 42]);
  });

  it('keeps one key when the new path was already listed', () => {
    expect(
      repathFolderKeys([`${A}:Clients`, `${A}:Work/Clients`], A, 'Work/Clients', 'Clients', '/'),
    ).toEqual([`${A}:Clients`]);
  });

  it("reads MailFlow's { [accountId]: path[] } shape and leaves anything else alone", () => {
    expect(
      repathFolderKeys({ [A]: ['INBOX.Work.x'], b: ['INBOX.Work'] }, A, 'INBOX.Work', 'INBOX.W', '.'),
    ).toEqual({
      [A]: ['INBOX.W.x'],
      b: ['INBOX.Work'],
    });
    expect(repathFolderKeys('junk', A, 'Work', 'X', '/')).toBe('junk');
    expect(repathFolderKeys(null, A, 'Work', 'X', '/')).toBe(null);
  });
});
