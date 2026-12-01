import { describe, expect, it } from 'vitest';
import { compareMessageIds, STORED_ID_LIMIT } from './identity.ts';

describe('compareMessageIds with a truncated stored value', () => {
  const full = `${'a'.repeat(599)}@example.test`;

  it('stores Message-IDs up to 500 characters, as the old backend did', () => {
    expect(STORED_ID_LIMIT).toBe(500);
  });

  it('a 600-char server ID matches its first 500 characters', () => {
    expect(compareMessageIds(full.slice(0, 500), full)).toBe(true);
    expect(compareMessageIds(full, full.slice(0, 500))).toBe(true);
  });

  it('a stored value cut at 255 characters is not a truncated match', () => {
    expect(compareMessageIds(full.slice(0, 255), full)).toBe(false);
  });
});
