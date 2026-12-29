// Emoji alone in a message: sizes by count, and nothing that moves or is clicked.
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { BigEmoji } from './BigEmoji.tsx';
import { emojiOnly } from './emojiOnly.ts';

const view = (text: string) => render(<BigEmoji emoji={emojiOnly(text) as never} />);

afterEach(cleanup);

describe('an emoji alone', () => {
  it('is very large up to three and large up to ten', () => {
    view('😀🎉👍');
    expect(document.querySelector('[data-size="huge"]')?.children).toHaveLength(3);
    cleanup();
    view('😀😀😀😀😀');
    expect(document.querySelector('[data-size="big"]')?.children).toHaveLength(5);
  });

  it('is text: no picture, no button', () => {
    view('👍');
    expect(document.querySelector('[data-size="huge"]')?.textContent).toBe('👍');
    expect(document.querySelector('img, button')).toBeNull();
  });
});
