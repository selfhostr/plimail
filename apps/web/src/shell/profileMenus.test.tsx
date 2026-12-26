// The avatar's menu on the Messagerie, while the chat's own is still on its way.
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fx from '../mocks/fixtures.ts';
import { renderApp } from '../test/renderApp.tsx';

const file = vi.hoisted(() => {
  let come = () => {};
  const held = new Promise<void>((resolve) => {
    come = resolve;
  });
  let here = () => {};
  /** The file has come, and all it brings: on a slow machine that is long after it was let go. */
  const arrived = new Promise<void>((resolve) => {
    here = resolve;
  });
  return { held, come: () => come(), arrived, here: () => here() };
});
vi.mock('../screens/chat/ChatProfileMenu.tsx', async (original) => {
  await file.held;
  const module = await original();
  file.here();
  return module as object;
});

beforeEach(() => {
  (globalThis as { __mockNoChat?: boolean }).__mockNoChat = false;
});
afterEach(() => file.come());

const avatar = () => screen.findByRole('button', { name: /Profil et réglages/ });

it('a press begun before the chat’s menu comes opens a menu, which stays until it is closed', async () => {
  await renderApp(`/chat?c=${fx.id(7102)}`);
  const button = await avatar();
  const user = userEvent.setup();
  await user.pointer({ keys: '[MouseLeft>]', target: button });
  await act(async () => {
    file.come();
    await file.arrived;
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(button.isConnected).toBe(true);
  await user.pointer({ keys: '[/MouseLeft]' });
  const signOut = await screen.findByRole('menuitem', { name: 'Se déconnecter' });
  // Not changed for another under the pointer.
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(signOut.isConnected).toBe(true);
  expect(screen.queryByRole('menuitem', { name: 'Modifier mon profil' })).toBeNull();

  fireEvent.keyDown(signOut, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'Se déconnecter' })).toBeNull());
  await user.click(await avatar());
  await screen.findByRole('menuitem', { name: 'Modifier mon profil' });
  await screen.findByRole('menuitem', { name: 'Se déconnecter' });
});
