import { describe, expect, it } from 'vitest';
import { type Backoff, sendWithBackoff } from './backoff.ts';
import type { DeliveryResult } from './providers/types.ts';
import type { Registration } from './store.ts';

const reg: Registration = { token: 't', platform: 'fcm', deviceToken: 'd', serverKey: 'k', sandbox: false };
const delivery = { ciphertext: Buffer.alloc(0), ttl: 60, urgency: 'normal' as const };
const busy: DeliveryResult = { ok: false, gone: false, retryable: true, reason: 'HTTP 503', status: 503 };

function run(replies: (DeliveryResult | Error)[], backoff: Backoff, random = () => 1) {
  let t = 0;
  const waits: number[] = [];
  let calls = 0;
  const provider = {
    send: async () => {
      const r = replies[Math.min(calls++, replies.length - 1)] as DeliveryResult | Error;
      if (r instanceof Error) throw r;
      return r;
    },
  };
  const result = sendWithBackoff(provider, reg, delivery, {
    backoff,
    now: () => t,
    sleep: async (ms) => {
      waits.push(ms);
      t += ms;
    },
    random,
  });
  return result.then((r) => ({ r, waits, calls }));
}

const B: Backoff = { attempts: 5, baseMs: 100, maxMs: 1000, budgetMs: 10_000 };

describe('sendWithBackoff', () => {
  it('doubles the wait up to the cap, then gives up after the last attempt', async () => {
    const { r, waits, calls } = await run([busy], B);
    expect(waits).toEqual([100, 200, 400, 800]);
    expect(calls).toBe(5);
    expect(r).toMatchObject({ ok: false, status: 503, attempts: 5 });
    expect((await run([busy], { ...B, attempts: 7 })).waits).toEqual([100, 200, 400, 800, 1000, 1000]);
  });

  it('jitters each wait between half and all of it', async () => {
    expect((await run([busy], B, () => 0)).waits).toEqual([50, 100, 200, 400]);
  });

  it('stops before a wait would run past the time budget', async () => {
    const { waits, calls } = await run([busy], { ...B, attempts: 10, budgetMs: 1000 });
    expect(waits).toEqual([100, 200, 400]);
    expect(calls).toBe(4);
  });

  it('retries a thrown network error, and returns at once on success or a final refusal', async () => {
    expect(await run([new Error('ECONNRESET'), { ok: true }], B)).toMatchObject({
      r: { ok: true },
      calls: 2,
    });
    const gone: DeliveryResult = { ok: false, gone: true, retryable: false, reason: 'gone' };
    expect(await run([gone], B)).toMatchObject({ r: { gone: true }, calls: 1, waits: [] });
  });

  it('honours a longer Retry-After, but not one above the cap', async () => {
    const throttled = (ms: number): DeliveryResult => ({ ...busy, status: 429, retryAfterMs: ms });
    expect(await run([throttled(700), { ok: true }], B)).toMatchObject({ waits: [700], calls: 2 });
    expect(await run([throttled(5000), { ok: true }], B)).toMatchObject({ waits: [], calls: 1 });
  });
});
