import { screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { preferencePatches, resetPreferences } from '../mocks/handlers.ts';
import { setCustomKeys } from '../shortcuts/custom.ts';
import { renderApp } from '../test/renderApp.tsx';

beforeEach(() => {
  resetPreferences();
  setCustomKeys(undefined);
});

describe('Réglages > Raccourcis clavier', () => {
  it('saves the key pressed for an action, refuses one that is taken, and puts the default back', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/general');
    await user.click(await screen.findByRole('button', { name: 'Personnaliser : Raccourcis clavier' }));
    await user.click(await screen.findByRole('button', { name: 'Répondre : touche r, modifier' }));
    await user.keyboard('p');
    await waitFor(() => expect(preferencePatches.at(-1)).toEqual({ shortcuts: { reply: 'p' } }));
    expect(await screen.findByRole('button', { name: 'Répondre : touche p, modifier' })).toBeTruthy();

    // « a » is Répondre à tous: refused, nothing saved.
    await user.click(screen.getByRole('button', { name: 'Transférer : touche f, modifier' }));
    await user.keyboard('a');
    expect((await screen.findByRole('alert')).textContent).toMatch(/déjà prise/);
    expect(preferencePatches).toHaveLength(1);
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: 'Rétablir la touche de Répondre' }));
    await waitFor(() => expect(preferencePatches.at(-1)).toEqual({ shortcuts: {} }));
    expect(await screen.findByRole('button', { name: 'Répondre : touche r, modifier' })).toBeTruthy();
  });
});
