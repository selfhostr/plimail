import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderApp } from '../test/renderApp.tsx';

async function open() {
  const user = userEvent.setup();
  await renderApp('/settings/general');
  const group = within(await screen.findByRole('region', { name: 'Mon profil dans la Messagerie' }));
  return { user, group };
}

describe('Général > Mon profil dans la Messagerie', () => {
  it('sets the name the others see, and keeps the username as the empty value', async () => {
    const { user, group } = await open();
    const field = group.getByRole('textbox', { name: 'Nom' }) as HTMLInputElement;
    expect(field.value).toBe('Noé');
    // Nothing to save until something is typed.
    expect(group.queryByRole('button', { name: 'Enregistrer' })).toBeNull();
    await user.clear(field);
    await user.type(field, 'Noé L.');
    await user.click(group.getByRole('button', { name: 'Enregistrer' }));
    expect(await group.findByText('Nom enregistré.')).toBeTruthy();
    // The new name is the one the app reads from now on (auth.me).
    await waitFor(() => expect(screen.getByRole('button', { name: /^Noé L\. / })).toBeTruthy());
    await user.clear(field);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(group.queryByRole('button', { name: 'Enregistrer' })).toBeNull());
    expect(field.value).toBe('');
    expect(field.placeholder).toBe('noe');
  });

  it('opens the dialog of the photo', async () => {
    const { user, group } = await open();
    await user.click(group.getByRole('button', { name: 'Changer : Photo' }));
    expect(await screen.findByRole('dialog', { name: 'Photo de profil' }, { timeout: 5000 })).toBeTruthy();
  });
});
