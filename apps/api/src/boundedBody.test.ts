import { describe, expect, it } from 'vitest';
import { BodyTooLargeError, readBounded } from './boundedBody.ts';

describe('readBounded', () => {
  it('returns a body within the cap unchanged', async () => {
    expect((await readBounded(new Response('hello'), 10)).toString()).toBe('hello');
  });

  it('cuts an endless stream at the cap', async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled++;
        c.enqueue(new Uint8Array(1024));
      },
    });
    await expect(readBounded(new Response(body), 10 * 1024)).rejects.toBeInstanceOf(BodyTooLargeError);
    expect(pulled).toBeLessThan(50);
  });

  it('refuses a declared length over the cap', async () => {
    const res = new Response('x', { headers: { 'content-length': '999' } });
    await expect(readBounded(res, 10)).rejects.toBeInstanceOf(BodyTooLargeError);
  });
});
