import { act, fireEvent, render, screen } from '@testing-library/react';
import { lazy } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { whenOpened } from './whenOpened.tsx';

const shortcut = vi.fn();
document.addEventListener('keydown', shortcut);
afterEach(() => shortcut.mockClear());

it('the keys pressed before a window is there are not shortcuts of the page behind it', async () => {
  let come = () => {};
  const file = new Promise<{ default: (p: { isOpen: boolean }) => React.ReactNode }>((resolve) => {
    come = () => resolve({ default: ({ isOpen }) => (isOpen ? <p>the window</p> : null) });
  });
  const Window = whenOpened(
    lazy(() => file),
    (p) => p.isOpen,
  );
  const view = render(<Window isOpen={false} />);
  fireEvent.keyDown(document.body, { key: 'e' });
  expect(shortcut).toHaveBeenCalledTimes(1);

  view.rerender(<Window isOpen />);
  fireEvent.keyDown(document.body, { key: 'e' });
  expect(shortcut).toHaveBeenCalledTimes(1);

  await act(async () => come());
  await screen.findByText('the window');
  fireEvent.keyDown(document.body, { key: 'e' });
  expect(shortcut).toHaveBeenCalledTimes(2);

  // Closed again, it is there and takes nothing.
  view.rerender(<Window isOpen={false} />);
  fireEvent.keyDown(document.body, { key: 'e' });
  expect(shortcut).toHaveBeenCalledTimes(3);
});
