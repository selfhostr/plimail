import dns from 'node:dns';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchTextSafe, guardedLookup } from './safeFetch.ts';

describe('fetchTextSafe', () => {
  it('refuses plain HTTP and private literals without connecting anywhere', async () => {
    expect(await fetchTextSafe('http://example.org/x', { allowPrivate: false })).toBeNull();
    expect(await fetchTextSafe('https://127.0.0.1/x', { allowPrivate: false })).toBeNull();
    expect(await fetchTextSafe('https://[::1]/x', { allowPrivate: false })).toBeNull();
    expect(await fetchTextSafe('https://169.254.169.254/latest', { allowPrivate: false })).toBeNull();
    expect(await fetchTextSafe('not a url', { allowPrivate: false })).toBeNull();
  });
});

describe('fetchTextSafe name resolution (SSRF)', () => {
  afterEach(() => vi.restoreAllMocks());

  const answers = (...addresses: string[]) =>
    vi.spyOn(dns, 'lookup').mockImplementation(((_host: string, _o: unknown, cb: (...a: unknown[]) => void) =>
      cb(
        null,
        addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
      )) as never);

  it('refuses a name that resolves to a private address, before any connection', async () => {
    const lookup = answers('10.0.0.5');
    expect(await fetchTextSafe('https://autoconfig.evil.example/x', { allowPrivate: false })).toBeNull();
    expect(lookup).toHaveBeenCalledOnce();
  });

  it('refuses a name when only one of its answers is private (rebinding trick)', async () => {
    answers('93.184.216.34', '192.168.1.10');
    expect(await fetchTextSafe('https://autoconfig.evil.example/x', { allowPrivate: false })).toBeNull();
  });

  it('refuses an IPv4-mapped IPv6 answer that points inside', async () => {
    answers('::ffff:127.0.0.1');
    expect(await fetchTextSafe('https://autoconfig.evil.example/x', { allowPrivate: false })).toBeNull();
  });
});

describe('guardedLookup (INV-18)', () => {
  it('fails with ETIMEOUT when the resolver never answers', async () => {
    const err = await new Promise<Error | null>((resolve) =>
      guardedLookup(false, (() => {}) as never, 20)('slow.example.test', { all: true }, (e) => resolve(e)),
    );
    expect(err).toMatchObject({ code: 'ETIMEOUT' });
  });
});
