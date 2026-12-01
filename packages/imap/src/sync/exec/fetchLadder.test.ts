import { describe, expect, it } from 'vitest';
import { FetchLadder, imapErrorText, isServerLimitFailure } from './fetchLadder.ts';

const plain = new Error('Command failed');
const limit = Object.assign(new Error('Command failed'), {
  serverResponseCode: 'LIMIT',
  responseText: 'slow down',
});

describe('FetchLadder', () => {
  it('retries with growing delays, then halves the batch', () => {
    const l = new FetchLadder(100, 1000);
    expect(l.failed(plain, 1)).toEqual({ kind: 'retry', delayMs: 1000, batchSize: 100 });
    expect(l.failed(plain, 1)).toEqual({ kind: 'retry', delayMs: 2000, batchSize: 100 });
    expect(l.failed(plain, 1)).toEqual({ kind: 'retry', delayMs: 3000, batchSize: 50 });
    expect(l.batchSize).toBe(50);
  });

  it('a success resets the streak', () => {
    const l = new FetchLadder(10, 1000);
    l.failed(plain, 1);
    l.failed(plain, 1);
    l.succeeded();
    expect(l.failed(plain, 1)).toMatchObject({ kind: 'retry', batchSize: 10 });
  });

  it('at batch size one, skips the UID, and aborts after three skips in a row', () => {
    const l = new FetchLadder(1, 0);
    const fail3 = (uid: number) => [l.failed(plain, uid), l.failed(plain, uid), l.failed(plain, uid)].at(-1);
    expect(fail3(9)).toEqual({ kind: 'skip', uid: 9, delayMs: 0 });
    expect(fail3(8)).toEqual({ kind: 'skip', uid: 8, delayMs: 0 });
    expect(fail3(7)).toMatchObject({ kind: 'abort', uid: 7 });
  });

  it('aborts at once when the server refuses service', () => {
    const l = new FetchLadder(1, 0);
    l.failed(limit, 5);
    l.failed(limit, 5);
    expect(l.failed(limit, 5)).toMatchObject({ kind: 'abort' });
    expect(l.failed(limit, 5)).not.toHaveProperty('uid');
  });
});

describe('imapErrorText', () => {
  it('prefers the server text and its response code', () => {
    expect(imapErrorText(limit)).toBe('[LIMIT] slow down');
    expect(isServerLimitFailure(limit)).toBe(true);
    expect(isServerLimitFailure(plain)).toBe(false);
    expect(imapErrorText(new AggregateError([plain, limit]))).toBe('Command failed; [LIMIT] slow down');
  });
});
