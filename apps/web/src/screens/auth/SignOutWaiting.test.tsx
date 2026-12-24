// The page shown while a sign-out waits for the network is a signed-out page: it follows the computer's theme, so the
// brand on its sheet of paper stays readable whatever theme the person had chosen.
import { render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { SignOutWaiting } from './SignOutWaiting.tsx';

afterEach(() => {
  delete document.documentElement.dataset.theme;
});

it('takes the theme of the computer, not the chosen one', () => {
  document.documentElement.dataset.theme = 'light';
  render(<SignOutWaiting />);
  expect(screen.getByRole('heading', { name: 'Déconnexion en attente' })).toBeTruthy();
  expect(document.documentElement.dataset.theme).toBe('system');
});
