import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeliveryError } from './errors.ts';
import { HeldSends, holdMs, IDEMPOTENCY_INFLIGHT_TTL_MS, IdempotencyCache } from './held.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('holdMs', () => {
  it('caps the window at 30 s and holds only for a positive integer', () => {
    expect(holdMs(10)).toBe(10_000);
    expect(holdMs(300)).toBe(30_000);
    expect(holdMs(0)).toBe(0);
    expect(holdMs(2.5)).toBe(0);
    expect(holdMs('10')).toBe(0);
  });
});

describe('HeldSends', () => {
  const ok = { ok: true as const, sentFolder: 'Sent', messageId: '<m@x>' };

  it('sends when the window ends, and reads pending, then sent', async () => {
    const held = new HeldSends({ now: Date.now });
    const run = vi.fn(async () => ok);
    const { id, sendAt } = held.hold({ userId: 'u', delayMs: 10_000, run });
    expect(Date.parse(sendAt) - Date.now()).toBe(10_000);
    expect(held.status('u', id)).toEqual({ status: 'pending' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).toHaveBeenCalledOnce();
    expect(held.status('u', id)).toEqual({ status: 'sent', result: ok });
  });

  it('reads sending until the bookkeeping is over, then sent with the full result', async () => {
    const held = new HeldSends();
    let finish: () => void = () => {};
    const { id } = held.hold({
      userId: 'u',
      delayMs: 1,
      run: (accepted) =>
        new Promise((resolve) => {
          accepted({ ok: true });
          finish = () => resolve(ok);
        }),
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(held.status('u', id)).toEqual({ status: 'sending' });
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(held.status('u', id)).toEqual({ status: 'sent', result: ok });
  });

  it('cancel wins over a later send-now, and never sends', async () => {
    const held = new HeldSends();
    const run = vi.fn(async () => ok);
    const onCancel = vi.fn();
    const { id } = held.hold({ userId: 'u', delayMs: 10_000, run, onCancel });
    expect(await held.cancel('u', id)).toEqual({ cancelled: true });
    expect(held.sendNow('u', id)).toEqual({ started: false, status: 'cancelled' });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(run).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('send-now wins over a later cancel, and sends once', async () => {
    const held = new HeldSends();
    const run = vi.fn(async () => ok);
    const { id } = held.hold({ userId: 'u', delayMs: 10_000, run });
    expect(held.sendNow('u', id)).toEqual({ started: true, status: 'sending' });
    const answer = await held.cancel('u', id);
    expect(answer.cancelled).toBe(false);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(run).toHaveBeenCalledOnce();
  });

  it("answers unknown for another user's id, never touching it", async () => {
    const held = new HeldSends();
    const run = vi.fn(async () => ok);
    const { id } = held.hold({ userId: 'u', delayMs: 10_000, run });
    expect(held.status('other', id)).toEqual({ status: 'unknown' });
    expect(await held.cancel('other', id)).toEqual({ cancelled: false, status: 'unknown' });
    expect(held.sendNow('other', id)).toEqual({ started: false, status: 'unknown' });
    expect(held.status('u', id)).toEqual({ status: 'pending' });
  });

  it('records the public message and code of a failure', async () => {
    const held = new HeldSends();
    const smtp = Object.assign(new Error('535 5.7.139 SmtpClientAuthentication is disabled'), {
      responseCode: 535,
    });
    const { id } = held.hold({
      userId: 'u',
      delayMs: 1,
      run: async () => Promise.reject(new DeliveryError(smtp)),
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(held.status('u', id)).toMatchObject({ status: 'failed', code: 'smtp_auth_disabled' });
  });

  it('forgets a status after an hour', async () => {
    const held = new HeldSends();
    const { id } = held.hold({ userId: 'u', delayMs: 1, run: async () => ok });
    await vi.advanceTimersByTimeAsync(1);
    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(held.status('u', id)).toEqual({ status: 'unknown' });
  });

  it('flushes every held send on shutdown, and sends new ones at once', async () => {
    const held = new HeldSends();
    const run = vi.fn(async () => ok);
    held.hold({ userId: 'u', delayMs: 30_000, run });
    held.beginShutdown();
    expect(await held.flush(25_000)).toBe(1);
    expect(run).toHaveBeenCalledOnce();
    const late = held.hold({ userId: 'u', delayMs: 30_000, run });
    expect(held.status('u', late.id)).toEqual({ status: 'sending' });
    await held.flush(25_000);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe('IdempotencyCache', () => {
  it('reserves once, stores the answer for 24 h, and is per user', () => {
    const cache = new IdempotencyCache(Date.now);
    expect(cache.reserve('u', 'k')).toBe('fresh');
    expect(cache.reserve('u', 'k')).toBe(false);
    expect(cache.reserve('v', 'k')).toBe('fresh');
    expect(cache.get('u', 'k')).toBe('inflight');
    cache.store('u', 'k', { ok: true });
    vi.advanceTimersByTime(23 * 60 * 60 * 1000);
    expect(cache.get('u', 'k')).toEqual({ ok: true });
    vi.advanceTimersByTime(2 * 60 * 60 * 1000);
    expect(cache.get('u', 'k')).toBeNull();
  });
  it('lets an in-flight marker lapse past the longest send, and frees a released key', () => {
    const cache = new IdempotencyCache(Date.now);
    cache.reserve('u', 'k');
    vi.advanceTimersByTime(IDEMPOTENCY_INFLIGHT_TTL_MS + 1);
    expect(cache.reserve('u', 'k')).toBe('again');
    // and it says so until it is forgotten, whatever frees it
    cache.release('u', 'k');
    expect(cache.entry('u', 'k')).toBeNull();
    expect(cache.reserve('u', 'k')).toBe('again');
    cache.release('u', 'k');
    expect(cache.get('u', 'k')).toBeNull();
  });
  it('reads the header cut to 128 characters', () => {
    expect(IdempotencyCache.key('x'.repeat(200))).toHaveLength(128);
    expect(IdempotencyCache.key(undefined)).toBeNull();
    expect(IdempotencyCache.key('')).toBeNull();
  });
});
