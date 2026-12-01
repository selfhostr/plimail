import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

// A server that is allowed to answer once, with a redirect: the hop it points to must be checked too.
const requests: string[] = [];
let location = '';
vi.mock('node:https', () => ({
  request: (url: URL, _o: unknown, onResponse: (res: unknown) => void) => {
    requests.push(url.href);
    const req = new EventEmitter() as EventEmitter & { end(): void; destroy(): void };
    req.destroy = () => {};
    req.end = () => {
      const res = Object.assign(new EventEmitter(), { statusCode: 302, headers: { location }, resume() {} });
      queueMicrotask(() => onResponse(res));
    };
    return req;
  },
}));

const { fetchTextSafe } = await import('./safeFetch.ts');

describe('fetchTextSafe redirects', () => {
  it.each([
    ['plain HTTP', 'http://autoconfig.example.org/x'],
    ['a private literal', 'https://169.254.169.254/latest/meta-data'],
    ['a loopback literal', 'https://127.0.0.1:8080/'],
  ])('does not follow a redirect to %s', async (_n, target) => {
    requests.length = 0;
    location = target;
    // 8.8.8.8 is a public literal: no DNS, so the first hop is allowed.
    expect(await fetchTextSafe('https://8.8.8.8/config.xml', { allowPrivate: false })).toBeNull();
    expect(requests).toEqual(['https://8.8.8.8/config.xml']);
  });

  it('gives up after three redirects', async () => {
    requests.length = 0;
    location = 'https://8.8.4.4/next';
    expect(await fetchTextSafe('https://8.8.8.8/config.xml', { allowPrivate: false })).toBeNull();
    expect(requests).toHaveLength(4);
  });
});
