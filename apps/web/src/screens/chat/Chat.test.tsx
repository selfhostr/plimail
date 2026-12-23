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

