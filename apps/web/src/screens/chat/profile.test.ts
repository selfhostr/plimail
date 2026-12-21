import { describe, expect, it } from 'vitest';
import { graphemes } from './profile.ts';

describe('counting characters', () => {
  it('counts what the server counts: an emoji is one', () => {
    expect(graphemes('abc')).toBe(3);
    expect(graphemes('🏖️')).toBe(1);
    expect(graphemes('👨‍👩‍👧')).toBe(1);
  });
});
