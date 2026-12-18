import { waitFor } from '@testing-library/react';
import { expect } from 'vitest';

/** A user in no organisation: the profile menu in the app bar is the plain one (reset after each test). */
export function noChat() {
  (globalThis as { __mockNoChat?: boolean }).__mockNoChat = true;
}

/**
 * Waits for the profile menu of a user in an organisation: it is loaded apart from the shell (the plain one stands
 * in), and clicking before it is there would lose the open menu to the swap.
 */
export async function chatProfileReady() {
  await waitFor(() => expect(document.querySelector('[data-photo]')).toBeTruthy());
}
