import { describe, expect, it, vi } from 'vitest';
import type { BodyRef } from './service.ts';
import { warmNewBodies } from './warm.ts';

const refs = (n: number): BodyRef[] =>
  Array.from({ length: n }, (_, i) => ({ id: `m${i + 1}`, accountId: 'a', folder: 'INBOX', uid: i + 1 }));
const log = { warn: vi.fn() };

function run(n: number, profile = {}, fail: number[] = []) {
  const fetchBody = vi.fn(async (ref: BodyRef, _o?: unknown) => {
    if (fail.includes(Number(ref.uid))) throw new Error('boom');
    return {} as never;
  });
  return { fetchBody, out: warmNewBodies({ bodies: { fetchBody }, log, profile }, refs(n)) };
}

describe('warmNewBodies', () => {
  it('warms every new message of a small batch, in the background', async () => {
    const { fetchBody, out } = run(3);
    expect(await out).toEqual({ warmed: 3 });
    expect(fetchBody.mock.calls.map((c) => [c[0].id, c[1]])).toEqual([
      ['m1', { background: true }],
      ['m2', { background: true }],
      ['m3', { background: true }],
    ]);
  });

  it('leaves a bulk import (more than 5 new messages) alone', async () => {
    const { fetchBody, out } = run(6);
    expect(await out).toEqual({ warmed: 0 });
    expect(fetchBody).not.toHaveBeenCalled();
  });

  it('does nothing when the profile turns it off', async () => {
    const { fetchBody, out } = run(2, { prefetchNewBodies: false });
    expect(await out).toEqual({ warmed: 0 });
    expect(fetchBody).not.toHaveBeenCalled();
  });

  it('warms only the newest when the profile caps it', async () => {
    const { fetchBody, out } = run(4, { prefetchNewBodiesLimit: 1 });
    expect(await out).toEqual({ warmed: 1 });
    expect(fetchBody.mock.calls.map((c) => c[0].id)).toEqual(['m4']);
  });

  it('survives a failing fetch and warns', async () => {
    const { out } = run(3, {}, [2]);
    expect(await out).toEqual({ warmed: 2 });
    expect(log.warn).toHaveBeenCalled();
  });
});
