import { describe, expect, it } from 'vitest';
import { AccountErrors } from './accountErrors.ts';

describe('AccountErrors', () => {
  it('shows a refusal only from the second consecutive failure', () => {
    const e = new AccountErrors(2);
    expect(e.record('a', 'Too many connections')).toBeNull();
    expect(e.record('a', 'Too many connections')).toEqual({
      kind: 'error',
      code: 'connection',
      text: 'Too many connections',
    });
  });

  it('a refusal then a success shows nothing and clears nothing', () => {
    const e = new AccountErrors(2);
    e.record('a', 'Too many connections');
    expect(e.clear('a')).toBeNull();
    expect(e.record('a', 'Too many connections')).toBeNull();
  });

  it('shows auth and other failures at once, and a repeat only once', () => {
    const e = new AccountErrors(2);
    expect(e.record('a', 'Invalid credentials')?.kind).toBe('error');
    expect(e.record('a', 'Invalid credentials')).toBeNull();
    expect(e.record('a', 'connect ECONNREFUSED')).toEqual({
      kind: 'error',
      code: 'connection',
      text: 'connect ECONNREFUSED',
    });
    expect(e.shown('a')?.text).toBe('connect ECONNREFUSED');
    expect(e.clear('a')).toEqual({ kind: 'cleared' });
    expect(e.shown('a')).toBeNull();
  });
});
