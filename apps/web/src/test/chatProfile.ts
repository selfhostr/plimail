import { screen, waitFor } from '@testing-library/react';
import { expect } from 'vitest';

/** A user in no organisation: the profile menu in the app bar is the plain one (reset after each test). */
export function noChat() {
  (globalThis as { __mockNoChat?: boolean }).__mockNoChat = true;
}

/**
 * Waits for the profile menu of a user in an organisation: it is loaded apart from the shell (the plain one stands
 * in), and clicking before it is there would lose the open menu to the swap.
 */
/** Unfolds the status line of the profile menu (the one entry with `aria-expanded`). */
export async function expandStatus(user: { click: (el: Element) => Promise<void> }) {
  await user.click(await screen.findByRole('menuitem', { expanded: false }));
}

export async function chatProfileReady() {
  // The first load of the chat's own chunk in a test file takes more than the default second on a busy machine.
  await waitFor(() => expect(document.querySelector('[data-photo]')).toBeTruthy(), { timeout: 15_000 });
}
