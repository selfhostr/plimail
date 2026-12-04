import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Notices } from './Notices.tsx';
import { offerUndo, resetUndo } from './undo.ts';

afterEach(() => resetUndo());

describe('the undo bar', () => {
  it('closes when its progress bar reaches the end', () => {
    render(<Notices />);
    act(() => offerUndo('Mail archivé.', () => {}));
    expect(screen.getByText('Mail archivé.')).toBeTruthy();
    fireEvent(
      document.querySelector('[data-undo-progress]') as Element,
      new Event('animationend', { bubbles: true }),
    );
    expect(screen.queryByText('Mail archivé.')).toBeNull();
  });
});
