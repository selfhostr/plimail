import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';
import { preferences } from '../mocks/fixtures.ts';
import { server } from '../mocks/server.ts';
import { closeLayer } from '../palette/openState.ts';
import { setShortcutsEnabled, shortcutsEnabled } from '../shortcuts/enabled.ts';
import { renderApp } from '../test/renderApp.tsx';
import { osKey, shortcutRows } from './ShortcutsHelp.tsx';

afterEach(() => {
  closeLayer();
  setShortcutsEnabled(true);
});

describe('the shortcuts help', () => {
  it('opens on ? and lists every shortcut of the app', async () => {
    const user = userEvent.setup();
    await renderApp('/mail');
    await user.keyboard('?');
    const dialog = await screen.findByRole('dialog', { name: 'Raccourcis clavier' });
    const text = dialog.textContent ?? '';
    for (const label of [
      'Mail suivant',
      'Mail précédent',
      'Ouvrir le mail',
      'Archiver',
      'Supprimer',
      'Suivre ou ne plus suivre',
      'Palette de commandes',
      'Afficher cette aide',
    ]) {
      expect(text).toContain(label);
    }
    expect(within(dialog).getAllByText('j').length).toBe(1);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('is off when the Raccourcis setting is off', async () => {
    server.use(
      http.get('*/api/auth/preferences', () =>
        HttpResponse.json({ ...preferences, shortcutsEnabled: false }),
      ),
    );
    const user = userEvent.setup();
    await renderApp('/calendar');
    await waitFor(() => expect(shortcutsEnabled()).toBe(false));
    await user.keyboard('?');
    expect(screen.queryByRole('dialog')).toBeNull();
    // The palette is not a single-key shortcut: it stays.
    await user.keyboard('{Control>}k{/Control}');
    expect(await screen.findByRole('dialog', { name: 'Palette de commandes' })).toBeTruthy();
  });

  it('does not open while typing a question mark in a field', async () => {
    const user = userEvent.setup();
    await renderApp('/mail');
    const field = screen.getByRole('searchbox', { name: 'Rechercher' });
    await user.type(field, 'qui?');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('lists the keys the mail list answers to', () => {
    const keys = shortcutRows('mail').flatMap((g) => g.rows.flatMap((r) => r.keys.flat()));
    for (const key of ['j', 'k', 'Entrée', 'o', 'e', '#', 's', '?']) expect(keys).toContain(key);
  });

  it('lists Suppr and Maj+I, written as the OS writes them', () => {
    const keys = shortcutRows('mail').flatMap((g) => g.rows.flatMap((r) => r.keys.flat()));
    for (const key of ['Suppr', 'Maj', '!', 'v', 'u', '*']) expect(keys).toContain(key);
    expect(osKey('Suppr', true)).toBe('⌫');
    expect(osKey('Maj', true)).toBe('⇧');
    expect(osKey('mod', true)).toBe('⌘');
    expect(osKey('Suppr', false)).toBe('Suppr');
    expect(osKey('mod', false)).toBe('Ctrl');
  });
});
