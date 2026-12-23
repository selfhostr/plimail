import { describe, expect, it } from 'vitest';
import { avatarStyle } from './avatarStyle.ts';

describe('avatarStyle', () => {
  it('puts white initials on the palette colour of the index', () => {
    expect(avatarStyle(3)).toEqual({ background: 'var(--a3)', color: '#fff' });
  });

  it('keeps the neutral ground when the server gave no colour (an old server, a former member)', () => {
    expect(avatarStyle(undefined)).toBeUndefined();
  });
});
