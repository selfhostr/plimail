import { screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderApp } from '../../test/renderApp.tsx';

describe('the chat page', () => {
  it('has a primary « Nouveau message » button in the left column that opens the person picker', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    const nav = screen.getByRole('complementary');
    await user.click(await within(nav).findByRole('button', { name: 'Nouveau message' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('combobox'), 'claire');
    expect(within(dialog).getAllByRole('option')).toHaveLength(1);
  });

  it('no longer shows the webhooks next to the conversation', async () => {
    await renderApp('/chat');
    await screen.findByRole('heading', { level: 1, name: /support|général/ });
    expect(screen.queryByText('Webhooks entrants')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ajouter un webhook' })).toBeNull();
  });

  it('manages the webhooks of a team from the gear of its header, folded', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    await screen.findByRole('heading', { level: 1, name: /support|général/ });
    await user.click(screen.getByRole('button', { name: 'Réglages de l’équipe' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByText('Webhooks entrants'));
    expect(await within(dialog).findByRole('button', { name: 'Ajouter un webhook' })).toBeTruthy();
  });

  it('no longer lists the webhooks under Administration > Organisations', async () => {
    await renderApp('/settings/admin/chat');
    await screen.findByRole('heading', { level: 2, name: 'Organisations' });
    expect(screen.queryByText('Webhooks entrants')).toBeNull();
  });
});

describe('Administration > Organisations: the Giphy key', () => {
  it('shows the state, saves a key as a password field, replaces it and deletes it', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/admin/chat');
    await screen.findByRole('heading', { level: 2, name: 'Organisations' });
    expect(await screen.findByText('Recherche de GIF')).toBeTruthy();
    expect(screen.getByText('Non configurée')).toBeTruthy();
    expect(screen.getByText(/developers\.giphy\.com \(type API\)/)).toBeTruthy();
    const field = screen.getByLabelText('Clé API Giphy') as HTMLInputElement;
    expect(field.type).toBe('password');
    await user.type(field, 'abcdefgh1234');
    // The block of the transcription model has a key row too, below the Giphy one.
    await user.click(screen.getAllByRole('button', { name: 'Enregistrer la clé' })[0] as HTMLElement);
    expect(await screen.findByText('Configurée')).toBeTruthy();
    // The key is gone from the page: nothing to read back.
    expect(screen.queryByDisplayValue('abcdefgh1234')).toBeNull();
    expect(screen.queryByLabelText('Clé API Giphy')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Remplacer' }));
    expect((screen.getByLabelText('Clé API Giphy') as HTMLInputElement).value).toBe('');
    await user.type(screen.getByLabelText('Clé API Giphy'), 'zzzzzzzz9999');
    // The block of the transcription model has a key row too, below the Giphy one.
    await user.click(screen.getAllByRole('button', { name: 'Enregistrer la clé' })[0] as HTMLElement);
    await user.click(await screen.findByRole('button', { name: 'Supprimer la clé' }));
    expect(await screen.findByText('Non configurée')).toBeTruthy();
  });
});
