import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { emojiOnly } from './emojiOnly.ts';

const count = (t: string) => emojiOnly(t)?.glyphs.length ?? null;

describe('a message made only of emoji', () => {
  it('counts by grapheme: a family, a flag, a skin tone and a keycap are one', () => {
    assert.equal(count('👨‍👩‍👧‍👦'), 1);
    assert.equal(count('🇨🇭'), 1);
    assert.equal(count('👍🏽'), 1);
    assert.equal(count('1️⃣'), 1);
    assert.equal(count('❤️'), 1);
    assert.equal(count('🏴󠁧󠁢󠁥󠁮󠁧󠁿'), 1);
    assert.equal(count('🇨🇭🇫🇷'), 2);
  });

  it('is huge up to 3, big up to 10, and plain text beyond', () => {
    assert.equal(emojiOnly('😀😀😀')?.size, 'huge');
    assert.equal(emojiOnly('😀😀😀😀')?.size, 'big');
    assert.equal(emojiOnly('😀'.repeat(10))?.size, 'big');
    assert.equal(emojiOnly('😀'.repeat(11)), null);
  });

  it('allows spaces and new lines between emoji', () => {
    assert.equal(count(' 😀  🎉\n👍 '), 3);
  });

  it('is not one as soon as there is text, a digit, a symbol or nothing', () => {
    assert.equal(emojiOnly('😀 ok'), null);
    assert.equal(emojiOnly('12'), null);
    assert.equal(emojiOnly('©'), null);
    assert.equal(emojiOnly('#'), null);
    assert.equal(emojiOnly('   '), null);
    assert.equal(emojiOnly(''), null);
  });
});
