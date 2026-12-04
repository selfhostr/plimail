import { route } from '@plimail/client';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { api } from '../app/api.ts';
import { preferencePatches, resetPreferences } from '../mocks/handlers.ts';
import { server } from '../mocks/server.ts';
import { shortcutsEnabled } from '../shortcuts/enabled.ts';
import { renderApp } from '../test/renderApp.tsx';

beforeEach(() => {
  resetPreferences();
});

async function openGeneral() {
  const user = userEvent.setup();
  await renderApp('/settings/general');
  await screen.findByRole('heading', { level: 1, name: 'Général' });
  return { user };
}

describe('settings saving', () => {
  it('writes the theme, the threads and the images to the preferences route', async () => {
    const bodies = preferencePatches;
    const { user } = await openGeneral();
    await user.click(screen.getByRole('radio', { name: 'Clair' }));
    await user.click(screen.getByRole('switch', { name: 'Regrouper en fils de discussion' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Images distantes' }), 'always');
    await waitFor(() => expect(bodies).toHaveLength(3));
    expect(bodies).toEqual([
      { theme: 'selfhostr-light' },
      { threadedView: false },
      { remoteImages: 'always' },
    ]);
    expect(screen.getByRole('radio', { name: 'Clair' })).toHaveProperty('checked', true);
    expect(document.documentElement.dataset.theme).toBe('light');
    // Cached for theme-init.js, so the next load starts light before the preferences arrive.
    expect(localStorage.getItem('plimail.theme')).toBe('light');
  });

  it('writes the undo delay, the images and the mark-as-read choice with the contract keys', async () => {
    const bodies = preferencePatches;
    const { user } = await openGeneral();
    await user.selectOptions(screen.getByRole('combobox', { name: "Annuler l'envoi" }), '30');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Images distantes' }), 'never');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Marquer comme lu' }), 'delay');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Marquer comme lu' }), 'manual');
    await waitFor(() => expect(bodies).toHaveLength(4));
    expect(bodies).toEqual([
      { undoSendDelay: 30 },
      { remoteImages: 'never' },
      { markReadBehavior: 'delay', markReadDelay: '2' },
      { markReadBehavior: 'manual' },
    ]);
    expect(screen.getByRole('combobox', { name: 'Images distantes' })).toHaveProperty('value', 'never');
  });

  it('writes the text size and the list density, and puts them on the page', async () => {
    const bodies = preferencePatches;
    const { user } = await openGeneral();
    await user.click(screen.getByRole('radio', { name: 'Grande' }));
    await user.click(screen.getByRole('radio', { name: 'Compacte' }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies).toEqual([{ fontSize: 'large' }, { layout: 'compact' }]);
    await waitFor(() => expect(document.documentElement.dataset.textSize).toBe('large'));
    expect(document.documentElement.dataset.density).toBe('compact');
  });

  it('lists the trusted senders MailFlow saved, and removes one entry at a time', async () => {
    // The shape the old backend wrote: as typed, `@domain` included.
    await api.call(route('auth.patchPreferences'), {
      body: {
        imageWhitelist: { addresses: ['Bob@News.example'], domains: ['@shop.example', 'cdn.example'] },
      },
    });
    preferencePatches.length = 0;
    const { user } = await openGeneral();
    const box = await screen.findByRole('region', { name: 'Expéditeurs de confiance' });
    expect(
      within(box)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Adressebob@news.example', 'Domaineshop.example', 'Domainecdn.example']);
    await user.click(within(box).getByRole('button', { name: 'Retirer shop.example' }));
    await waitFor(() => expect(preferencePatches).toHaveLength(1));
    expect(preferencePatches[0]).toEqual({
      imageWhitelist: { addresses: ['bob@news.example'], domains: ['cdn.example'] },
    });
    await waitFor(() => expect(within(box).queryByText('shop.example')).toBeNull());
    await user.click(within(box).getByRole('button', { name: 'Retirer bob@news.example' }));
    await waitFor(() => expect(preferencePatches).toHaveLength(2));
    expect(preferencePatches[1]).toEqual({ imageWhitelist: { addresses: [], domains: ['cdn.example'] } });
  });

  it('says so when no sender is trusted yet', async () => {
    await openGeneral();
    const box = await screen.findByRole('region', { name: 'Expéditeurs de confiance' });
    expect(within(box).queryAllByRole('listitem')).toHaveLength(0);
    expect(within(box).getByText(/Aucun expéditeur de confiance/)).toBeTruthy();
  });

  it('turns the keyboard shortcuts off for real, and back on', async () => {
    const bodies = preferencePatches;
    const { user } = await openGeneral();
    expect(shortcutsEnabled()).toBe(true);
    await user.click(screen.getByRole('switch', { name: 'Raccourcis clavier' }));
    await waitFor(() => expect(shortcutsEnabled()).toBe(false));
    await user.click(screen.getByRole('switch', { name: 'Raccourcis clavier' }));
    await waitFor(() => expect(shortcutsEnabled()).toBe(true));
    expect(bodies).toEqual([{ shortcutsEnabled: false }, { shortcutsEnabled: true }]);
  });

  it('turns the undo notices off in Courrier, and the bar stops being offered', async () => {
    const bodies = preferencePatches;
    const user = userEvent.setup();
    await renderApp('/settings/mail');
    await user.click(await screen.findByRole('switch', { name: "Afficher les notifications d'annulation" }));
    await waitFor(() => expect(bodies).toEqual([{ undoNotices: false }]));
    const { holdAction, resetUndo } = await import('../screens/mail/undo.ts');
    let sent = false;
    holdAction({
      label: 'Mail archivé.',
      ids: ['x'],
      apply: () => {},
      revert: () => {},
      commit: async () => {
        sent = true;
      },
    });
    expect(sent).toBe(true);
    resetUndo();
  });

  it('puts a setting back when the server refuses it', async () => {
    server.use(
      http.patch('*/api/auth/preferences', () => HttpResponse.json({ error: 'non' }, { status: 400 })),
    );
    const { user } = await openGeneral();
    await user.click(screen.getByRole('switch', { name: 'Regrouper en fils de discussion' }));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      "Impossible d'enregistrer ce réglage.",
    );
    expect(screen.getByRole('switch', { name: 'Regrouper en fils de discussion' })).toHaveProperty(
      'checked',
      true,
    );
  });
});

describe('settings page', () => {
  it('goes from /settings to Général, with the sections on the left', async () => {
    const { router } = await renderApp('/settings');
    expect(await screen.findByRole('heading', { level: 1, name: 'Général' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/settings/general');
    const nav = screen.getByRole('navigation', { name: 'Sections des réglages' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual([
      'Général',
      'Comptes et identités',
      'Courrier',
      'Agenda et contacts',
      'Sécurité et confidentialité',
      'Assistant IA',
      'Système',
      'État de la synchronisation',
    ]);
    expect(within(nav).getByRole('link', { name: 'Général' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Retour : Réglages' }).getAttribute('href')).toBe('/mail');
  });

  it('shows the settings of Général in three groups', async () => {
    await renderApp('/settings/general');
    await screen.findByRole('heading', { level: 1, name: 'Général' });
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Affichage',
      'Lecture',
      'Envoi',
    ]);
    for (const name of ['Marquer comme lu', 'Images distantes', "Annuler l'envoi"]) {
      expect(screen.getByRole('combobox', { name })).toBeTruthy();
    }
    expect(screen.getByRole('switch', { name: 'Raccourcis clavier' })).toHaveProperty('checked', true);
  });

  it('offers no control that changes nothing: Langue and Réponse par défaut are not there', async () => {
    await renderApp('/settings/general');
    await screen.findByRole('heading', { level: 1, name: 'Général' });
    expect(screen.queryByRole('combobox', { name: 'Langue' })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Répondre à tous' })).toBeNull();
  });

  it('shows the assistant settings under Assistant IA', async () => {
    await renderApp('/settings/ai');
    expect(await screen.findByRole('heading', { level: 1, name: 'Assistant IA' })).toBeTruthy();
    expect(await screen.findByRole('switch', { name: "Activer l'assistant IA" })).toBeTruthy();
  });

  it('sends the old addresses to the tab that holds the page now, with the page as hash', async () => {
    for (const [old, tab, part] of [
      ['signatures', 'mail', 'signatures'],
      ['rules', 'mail', 'rules'],
      ['notifications', 'mail', 'notifications'],
      ['contacts', 'calendar', 'contacts'],
      ['data', 'accounts', 'data'],
      ['advanced', 'system', 'advanced'],
    ] as const) {
      const { router, unmount } = await renderApp(`/settings/${old}`);
      await waitFor(() => expect(router.state.location.pathname).toBe(`/settings/${tab}`));
      expect(router.state.location.hash).toBe(part);
      unmount();
    }
  });

  it('opens À propos and Quoi de neuf as pages of Système', async () => {
    const { router, unmount } = await renderApp('/settings/about');
    expect(await screen.findByRole('heading', { level: 1, name: 'Système' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/settings/about');
    expect(await screen.findByRole('heading', { level: 2, name: 'À propos' })).toBeTruthy();
    expect(screen.getByTestId('web-version')).toBeTruthy();
    expect(
      within(screen.getByRole('navigation', { name: 'Sections des réglages' }))
        .getByRole('link', { name: 'Système' })
        .getAttribute('aria-current'),
    ).toBe('page');
    unmount();
    await renderApp('/settings/whats-new');
    expect(await screen.findByRole('heading', { level: 2, name: 'Quoi de neuf' })).toBeTruthy();
    expect(screen.getByText('Palette de commandes')).toBeTruthy();
  });

  it('redirects /about to the About page of Réglages', async () => {
    const { router } = await renderApp('/about');
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/about'));
  });

  it('sends an unknown section back to Général', async () => {
    const { router } = await renderApp('/settings/nope');
    await screen.findByRole('heading', { level: 1, name: 'Général' });
    expect(router.state.location.pathname).toBe('/settings/general');
  });
});
