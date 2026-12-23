// Administration > Organisations: a plain list, and a page for each organisation with its members and its actions.
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderApp } from '../test/renderApp.tsx';

async function open() {
  const view = await renderApp('/settings/admin/chat');
  await screen.findByRole('dialog', { name: 'Organisations' });
  const link = await screen.findByRole('link', { name: /Atelier Martin/ });
  return { user: userEvent.setup(), link, ...view };
}

describe('admin: organisations', () => {
  it('lists names and member counts only: no member, no key', async () => {
    const { link } = await open();
    expect(link.textContent).toContain('5 membres');
    expect(screen.queryByRole('list', { name: 'Membres' })).toBeNull();
    expect(screen.queryByText('Théo Rossier')).toBeNull();
    expect(screen.queryByText(/Giphy|transcription/i)).toBeNull();
  });

  it('opens an organisation on its own page, with its members, its actions and a way back', async () => {
    const { user, link, router } = await open();
    await user.click(link);
    const title = await screen.findByRole('heading', { level: 2, name: 'Atelier Martin' });
    await waitFor(() => expect(document.activeElement).toBe(title));
    const members = await screen.findByRole('list', { name: 'Membres' });
    expect(within(members).getAllByRole('listitem')).toHaveLength(5);
    expect(screen.getByRole('button', { name: 'Renommer' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Supprimer l’organisation' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ajouter un utilisateur' })).toBeTruthy();
    // Its own address: a reload or a shared link comes back here.
    expect(router.state.location.hash).not.toBe('');
    // The one of the page, after the navigation's.
    await user.click(screen.getAllByRole('link', { name: 'Organisations' }).at(-1) as HTMLElement);
    const again = await screen.findByRole('link', { name: /Atelier Martin/ });
    await waitFor(() => expect(document.activeElement).toBe(again));
    expect(screen.queryByRole('list', { name: 'Membres' })).toBeNull();
  });
});
