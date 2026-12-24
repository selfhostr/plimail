// An instance reached by http on the local network: the browser hides `crypto.randomUUID`, the locks, the service worker
// and the clipboard. e2e/insecure.spec.ts does it in Chromium, on the production build.
import { screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

// Before any module of the app is read.
const own = vi.hoisted(() => {
  const before = Object.getOwnPropertyDescriptor(Crypto.prototype, 'randomUUID');
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    value: undefined,
    configurable: true,
    writable: true,
  });
  return before;
});

import { findFromPicker } from '../test/fromPicker.ts';
import { renderApp } from '../test/renderApp.tsx';

beforeAll(() => {
  Range.prototype.getClientRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  document.elementFromPoint = () => null;
});
afterAll(() => {
  Reflect.deleteProperty(globalThis.crypto, 'randomUUID');
  if (own) expect(typeof globalThis.crypto.randomUUID).toBe('function');
});

it('opens, and writes a message', async () => {
  expect(crypto.randomUUID).toBeUndefined();
  await renderApp('/mail');
  await userEvent.click(await screen.findByRole('button', { name: 'Écrire' }));
  await findFromPicker(document.body);
  await userEvent.type(screen.getByRole('textbox', { name: 'Objet' }), 'Bonjour');
  await waitFor(() =>
    expect(Object.keys(localStorage).some((k) => k.startsWith('plimail.compose.0000'))).toBe(true),
  );
});
