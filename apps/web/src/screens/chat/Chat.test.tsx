import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderApp } from '../../test/renderApp.tsx';

describe('the chat page', () => {
  it('offers a new message, team or voice room from « Nouveau message » above the search, and no organisation name', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    const nav = screen.getByRole('complementary');
    await within(nav).findByRole('link', { name: /général/ });
    expect(within(nav).getByRole('searchbox', { name: 'Rechercher' }).getAttribute('placeholder')).toBe(
      'Rechercher',
    );
    expect(screen.queryByText('Atelier Martin')).toBeNull();
    await within(nav).findByRole('link', { name: /Détente/ });
    // The big button comes first, the search just under it, and the old « Nouveau » icon is gone.
    const big = within(nav).getByRole('button', { name: 'Nouveau message' });
    const field = within(nav).getByRole('searchbox', { name: 'Rechercher' });
    expect(big.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(nav).queryByRole('button', { name: 'Nouveau' })).toBeNull();
    await user.click(within(nav).getByRole('button', { name: 'Nouveau message' }));
    const menu = await screen.findByRole('menu', { name: 'Nouveau message' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((i) => i.textContent),
    ).toEqual(['Nouveau message', 'Nouvelle équipe', 'Nouveau salon vocal']);
    await user.click(within(menu).getByRole('menuitem', { name: 'Nouveau message' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('combobox'), 'claire');
    expect(within(dialog).getAllByRole('option')).toHaveLength(1);
  });

  it('searches the teams, the bots and the people in one place', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    const people = await screen.findByRole('list', { name: 'Personnes' });
    await within(people).findByRole('link', { name: /Claire/ });
    const field = screen.getByRole('searchbox', { name: 'Rechercher' });
    await user.type(field, 'claire');
    expect(within(screen.getByRole('list', { name: 'Personnes' })).getByRole('link')).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'Salons' })).queryByRole('link')).toBeNull();
  });

  it('opens the menu of a person from the keyboard, gives the focus back, and marks as read', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    const people = await screen.findByRole('list', { name: 'Personnes' });
    const row = await within(people).findByRole('link', { name: /Claire.*non lu/ });
    act(() => row.focus());
    await user.keyboard('{Shift>}{F10}{/Shift}');
    let menu = await screen.findByRole('menu', { name: 'Actions pour Claire Dubois' });
    // Outside a call there is nothing to hear and nowhere to be taken out of.
    expect(screen.queryByRole('slider')).toBeNull();
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((i) => i.textContent),
    ).toEqual(['Envoyer un message', 'Marquer comme lu']);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(row));
    fireEvent.contextMenu(row, { clientX: 40, clientY: 40 });
    menu = await screen.findByRole('menu', { name: 'Actions pour Claire Dubois' });
    await user.click(within(menu).getByRole('menuitem', { name: 'Marquer comme lu' }));
    await waitFor(() => expect(within(people).queryByRole('link', { name: /Claire.*non lu/ })).toBeNull());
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
