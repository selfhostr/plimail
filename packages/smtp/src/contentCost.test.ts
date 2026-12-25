// What the content of a send costs, counted: it is worked out in one go while everybody waits.
import { beforeEach, expect, it, vi } from 'vitest';

let hmacs = 0;
let hashed = 0;
vi.mock('node:crypto', async (original) => {
  const crypto = await original<typeof import('node:crypto')>();
  return {
    ...crypto,
    createHmac: (...args: Parameters<typeof crypto.createHmac>) => {
      hmacs++;
      const h = crypto.createHmac(...args);
      const update = h.update.bind(h);
      h.update = ((data: string | Uint8Array) => {
        hashed += data.length;
        return update(data);
      }) as typeof h.update;
      return h;
    },
  };
});
const { contentKey, contentOf } = await import('./content.ts');
const { validateSendInput } = await import('./input.ts');

const KEY = contentKey('x');
const of = (body: string, options: Parameters<typeof contentOf>[3] = {}) =>
  contentOf(KEY, 'u', validateSendInput({ accountId: 'a', to: ['a@b.c'], body, bodyIsHtml: true }), options);
beforeEach(() => {
  hmacs = 0;
  hashed = 0;
});

it('reads the bytes of a picture once, however often the text shows it', () => {
  const content = Buffer.alloc(1024 * 1024, 1);
  const got = of('<img src="cid:a@b"><img src="cid:A%40b">'.repeat(400), {
    parts: [{ cid: 'a@b', content }],
  });
  expect(got?.pictures).toHaveLength(800);
  expect(new Set(got?.pictures).size).toBe(1);
  expect(got?.pictures[0]).toEqual(expect.any(String));
  expect(hmacs).toBeLessThan(6);
  expect(hashed).toBeLessThan(1.1 * content.length);
});

it('looks at each part once, and at a bounded number of pictures, whose places all count', () => {
  let looks = 0;
  const parts = Array.from({ length: 100 }, (_, i) => ({
    get cid() {
      looks++;
      return `p${i}`;
    },
    content: Buffer.from(String(i)),
  }));
  const body = Array.from({ length: 20_000 }, (_, i) => `<img src="cid:p${i}">`).join('');
  const got = of(body, { parts });
  expect(looks).toBeLessThanOrEqual(2 * parts.length);
  expect(got?.pictures).toHaveLength(1000);
  expect(hmacs).toBeLessThan(1_200);
  expect(of(body.slice(0, body.lastIndexOf('<img')), { parts })?.hash).not.toBe(got?.hash);
});
