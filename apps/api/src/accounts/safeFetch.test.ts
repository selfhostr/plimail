import { describe, expect, it } from 'vitest';
import { fetchTextSafe } from './safeFetch.ts';

describe('fetchTextSafe', () => {
  it('refuses plain HTTP and private literals without connecting anywhere', async () => {
    expect(await fetchTextSafe('http://example.org/x', { allowPrivate: false })).toBeNull();
    expect(await fetchTextSafe('https://127.0.0.1/x', { allowPrivate: false })).toBeNull();
    expect(await fetchTextSafe('https://[::1]/x', { allowPrivate: false })).toBeNull();
    expect(await fetchTextSafe('https://169.254.169.254/latest', { allowPrivate: false })).toBeNull();
    expect(await fetchTextSafe('not a url', { allowPrivate: false })).toBeNull();
  });
});
