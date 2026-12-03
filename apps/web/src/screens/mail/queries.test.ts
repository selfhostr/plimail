import { describe, expect, it } from 'vitest';
import { MAX_PAGE_SIZE, PAGE_SIZE, pageSize } from './queries.ts';

describe('pageSize', () => {
  it('starts small, then grows with what is loaded, up to the server cap', () => {
    const sizes: number[] = [];
    let loaded = 0;
    while (loaded < 10_000) {
      const size = pageSize(loaded);
      sizes.push(size);
      loaded += size;
    }
    expect(sizes.slice(0, 6)).toEqual([PAGE_SIZE, 50, 100, 200, 400, MAX_PAGE_SIZE]);
    expect(Math.max(...sizes)).toBe(MAX_PAGE_SIZE);
    // 10 000 rows in 24 requests, not 200.
    expect(sizes).toHaveLength(24);
  });
});
