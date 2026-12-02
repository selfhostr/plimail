import { describe, expect, it } from 'vitest';
import { countQuery } from './smart.ts';

describe('countQuery', () => {
  it('adds is:unread, once', () => {
    expect(countQuery('facture')).toBe('facture is:unread');
    expect(countQuery('x is:unread')).toBe('x is:unread');
    expect(countQuery('x is:read')).toBe('x is:read');
    expect(countQuery('x is:starred')).toBe('x is:starred is:unread');
  });
});
