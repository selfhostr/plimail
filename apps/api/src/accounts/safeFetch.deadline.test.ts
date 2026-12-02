import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

// A server that answers 200 and then sends one byte every 50 ms, forever: the socket is never silent, so
// only an overall deadline can stop the fetch.
let drip: ReturnType<typeof setInterval> | undefined;
vi.mock('node:https', () => ({
  request: (_url: URL, _o: unknown, onResponse: (res: unknown) => void) => {
    const req = new EventEmitter() as EventEmitter & { end(): void; destroy(err?: Error): void };
    const res = Object.assign(new EventEmitter(), { statusCode: 200, headers: {}, destroy() {} });
    req.destroy = (err?: Error) => {
      clearInterval(drip);
      if (err) req.emit('error', err);
      req.emit('close');
    };
    req.end = () => {
      queueMicrotask(() => {
        onResponse(res);
        drip = setInterval(() => res.emit('data', Buffer.from('a')), 50);
      });
    };
    return req;
  },
}));

const { fetchTextChecked } = await import('./safeFetch.ts');

afterEach(() => clearInterval(drip));

describe('fetchTextChecked deadline', () => {
  it('stops a body that trickles in, at the deadline of the whole fetch', async () => {
    const started = Date.now();
    const out = await fetchTextChecked('https://8.8.8.8/list.txt', {
      allowPrivate: false,
      timeoutMs: 300,
      maxBytes: 1024 * 1024,
      headers: {},
    });
    expect(out).toEqual({ ok: false, error: 'Request timed out' });
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
