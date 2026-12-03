import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Two fake servers, picked per test:
// - `drip` answers 200 and then sends one byte every 50 ms, forever: the socket is never silent, so only an
//   overall deadline can stop the fetch.
// - `slowRedirect` takes 350 ms to answer each request, always with a redirect to the next path: every hop
//   fits in a 400 ms budget on its own, only a deadline shared by all hops stops the chain at 400 ms.
let mode: 'drip' | 'slowRedirect' = 'drip';
let timer: ReturnType<typeof setInterval> | undefined;
vi.mock('node:https', () => ({
  request: (url: URL, _o: unknown, onResponse: (res: unknown) => void) => {
    const req = new EventEmitter() as EventEmitter & { end(): void; destroy(err?: Error): void };
    req.destroy = (err?: Error) => {
      clearInterval(timer);
      clearTimeout(timer);
      if (err) req.emit('error', err);
      req.emit('close');
    };
    req.end = () => {
      if (mode === 'drip') {
        const res = Object.assign(new EventEmitter(), { statusCode: 200, headers: {}, destroy() {} });
        queueMicrotask(() => {
          onResponse(res);
          timer = setInterval(() => res.emit('data', Buffer.from('a')), 50);
        });
        return;
      }
      const next = `/hop${Number(url.pathname.replace(/\D/g, '') || 0) + 1}`;
      const res = Object.assign(new EventEmitter(), {
        statusCode: 302,
        headers: { location: next },
        resume() {},
        destroy() {},
      });
      timer = setTimeout(() => {
        onResponse(res);
        req.emit('close');
      }, 350);
    };
    return req;
  },
}));

const { fetchTextChecked } = await import('./safeFetch.ts');

afterEach(() => {
  clearInterval(timer);
  clearTimeout(timer);
  mode = 'drip';
});

const opts = { allowPrivate: false, timeoutMs: 300, maxBytes: 1024 * 1024, headers: {} };

describe('fetchTextChecked deadline', () => {
  it('stops a body that trickles in, at the deadline of the whole fetch', async () => {
    const started = Date.now();
    const out = await fetchTextChecked('https://8.8.8.8/list.txt', opts);
    expect(out).toEqual({ ok: false, error: 'Request timed out' });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('shares one deadline across redirect hops, so slow hops cannot add up past the budget', async () => {
    mode = 'slowRedirect';
    const started = Date.now();
    const out = await fetchTextChecked('https://8.8.8.8/hop0', { ...opts, timeoutMs: 400 });
    expect(out).toEqual({ ok: false, error: 'Request timed out' });
    // A full budget per hop would let the second hop run to its end (2 x 350 ms) before noticing.
    expect(Date.now() - started).toBeLessThan(600);
  });
});
