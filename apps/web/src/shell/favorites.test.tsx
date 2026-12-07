import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fx from '../mocks/fixtures.ts';
import { preferencePatches, resetPreferences } from '../mocks/handlers.ts';
import { server } from '../mocks/server.ts';
import { endFolderDrag, FOLDER_DRAG, startFolderDrag } from '../screens/mail/folderMove.ts';
import { renderApp } from '../test/renderApp.tsx';

const perso = fx.accounts[0]?.id as string;
const asso = fx.accounts[4]?.id as string;

beforeEach(() => {
  localStorage.clear();
  resetPreferences();
});
afterEach(() => {
  endFolderDrag();
  localStorage.clear();
});

const nav = () => screen.getByRole('navigation', { name: 'Boîtes aux lettres' });
const section = () => within(nav()).queryByRole('region', { name: 'Favoris' });
const lastFavorites = () => preferencePatches.at(-1)?.favoriteFolders;

async function star(user: ReturnType<typeof userEvent.setup>, label: RegExp) {
  const link = await within(nav()).findByRole('link', { name: label });
  fireEvent.contextMenu(link);
  await user.click(await screen.findByRole('menuitem', { name: 'Ajouter aux favoris' }));
}

describe('favorite folders', () => {
  it('is hidden while empty', async () => {
    await renderApp('/mail');
    await within(nav()).findByRole('link', { name: /^Réception/ });
    expect(section()).toBeNull();
  });

  it('adds a folder from its menu, shows its account, and removes it from the menu', async () => {
    const user = userEvent.setup();
    await renderApp('/mail');
    await star(user, /^Réception/);
    await waitFor(() => expect(lastFavorites()).toEqual([`${perso}:INBOX`]));
    const fav = await waitFor(() => {
      const s = section();
      if (!s) throw new Error('no section');
      return s;
    });
    const row = within(fav).getByRole('link', { name: /^Réception/ });
    expect(row.textContent).toContain('Perso');
    expect(row.getAttribute('href')).toBe(`/mail/${perso}/INBOX`);

    fireEvent.contextMenu(row);
    await user.click(await screen.findByRole('menuitem', { name: 'Retirer des favoris' }));
    await waitFor(() => expect(lastFavorites()).toEqual([]));
    await waitFor(() => expect(section()).toBeNull());
  });

  it('reorders favorites with Alt + arrows', async () => {
    server.use(
      http.get('*/api/auth/preferences', () =>
        HttpResponse.json({ ...fx.preferences, favoriteFolders: [`${perso}:INBOX`, `${asso}:INBOX`] }),
      ),
    );
    const user = userEvent.setup();
    await renderApp('/mail');
    const fav = await waitFor(() => {
      const s = section();
      if (!s) throw new Error('no section');
      return s;
    });
    // A row renders once its account's folders have loaded: wait for both, or the order is not settled yet.
    const rows = await waitFor(() => {
      const found = within(fav).getAllByRole('link', { name: /^Réception/ });
      if (found.length < 2) throw new Error('only one favorite loaded');
      return found;
    });
    rows[0]?.focus();
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
    await waitFor(() => expect(lastFavorites()).toEqual([`${asso}:INBOX`, `${perso}:INBOX`]));
  });

  it('folds and remembers it', async () => {
    server.use(
      http.get('*/api/auth/preferences', () =>
        HttpResponse.json({ ...fx.preferences, favoriteFolders: [`${perso}:INBOX`] }),
      ),
    );
    const user = userEvent.setup();
    await renderApp('/mail');
    const fav = await waitFor(() => {
      const s = section();
      if (!s) throw new Error('no section');
      return s;
    });
    const toggle = within(fav).getByRole('button', { name: 'Favoris' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await user.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(localStorage.getItem('plimail.nav.favorites')).toBe('0');
  });

  it('takes a folder dropped on it, as a favorite only: no move reaches the server', async () => {
    let moved = false;
    server.events.on('request:start', ({ request }) => {
      if (request.method !== 'GET' && request.url.includes('/folders')) moved = true;
    });
    await renderApp('/mail');
    await within(nav()).findByRole('link', { name: /^Réception/ });
    const folder = { account_id: perso, path: 'Archives', delimiter: '/' } as never;
    act(() => startFolderDrag({ accountId: perso, folder, list: [folder] }));
    const drop = await waitFor(() => {
      const el = nav().querySelector('[data-favorites-drop]');
      if (!el) throw new Error('no drop target');
      return el;
    });
    const dataTransfer = { types: [FOLDER_DRAG], dropEffect: 'none' };
    fireEvent.dragOver(drop, { dataTransfer });
    fireEvent.drop(drop, { dataTransfer });
    await waitFor(() => expect(lastFavorites()).toEqual([`${perso}:Archives`]));
    expect(moved).toBe(false);
  });
});
