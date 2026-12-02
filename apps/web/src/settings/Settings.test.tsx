import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { preferencePatches, resetPreferences } from '../mocks/handlers.ts';
import { server } from '../mocks/server.ts';
import { renderApp } from '../test/renderApp.tsx';
import { resetLocalPrefs } from './prefs.ts';

beforeEach(() => {
  resetPreferences();
  resetLocalPrefs();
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
    expect(bodies).toEqual([{ theme: 'light' }, { threadedView: false }, { blockRemoteImages: false }]);
    expect(screen.getByRole('radio', { name: 'Clair' })).toHaveProperty('checked', true);
    expect(document.documentElement.dataset.theme).toBe('light');
    // Cached for theme-init.js, so the next load starts light before the preferences arrive.
    expect(localStorage.getItem('plimail.theme')).toBe('light');
  });

  it('keeps the undo delay in this browser, off the server', async () => {
    const bodies = preferencePatches;
    const { user } = await openGeneral();
    await user.selectOptions(screen.getByRole('combobox', { name: "Annuler l'envoi" }), '30');
    expect(JSON.parse(localStorage.getItem('plimail.settings.local') ?? '{}').undoDelay).toBe(30);
    expect(bodies).toEqual([]);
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
      'Comptes',
      'Signatures',
      'Règles et filtres',
      'Notifications',
      'Agenda',
      'Contacts',
      'Sécurité',
      'Assistant IA',
      'Avancé',
    ]);
    expect(within(nav).getByRole('link', { name: 'Général' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Retour : Réglages' }).getAttribute('href')).toBe('/mail');
  });

  it('shows the eight settings of Général in three groups', async () => {
    await renderApp('/settings/general');
    await screen.findByRole('heading', { level: 1, name: 'Général' });
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Affichage',
      'Lecture',
      'Envoi',
    ]);
    for (const name of ['Langue', 'Marquer comme lu', 'Images distantes', "Annuler l'envoi"]) {
      expect(screen.getByRole('combobox', { name })).toBeTruthy();
    }
    expect(screen.getByRole('radio', { name: 'Répondre à tous' })).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Raccourcis clavier' })).toHaveProperty('checked', true);
  });

  it('writes the language to the preferences route and the reply default to this browser', async () => {
    const bodies = preferencePatches;
    const user = userEvent.setup();
    await renderApp('/settings/general');
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Langue' }), 'de');
    await user.click(screen.getByRole('radio', { name: 'Répondre à tous' }));
    await waitFor(() => expect(bodies).toEqual([{ language: 'de' }]));
    expect(JSON.parse(localStorage.getItem('plimail.settings.local') ?? '{}').replyDefault).toBe('replyAll');
  });

  it('lists the accounts of the contract in Comptes, read-only', async () => {
    await renderApp('/settings/accounts');
    expect(await screen.findByText('noe@perso.test')).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(6);
    expect(screen.queryByRole('button', { name: /supprimer|modifier/i })).toBeNull();
  });

  it('shows Bientôt under the title of the other sections', async () => {
    await renderApp('/settings/security');
    expect(await screen.findByRole('heading', { level: 1, name: 'Sécurité' })).toBeTruthy();
    expect(screen.getByText('Bientôt')).toBeTruthy();
  });

  it('sends an unknown section back to Général', async () => {
    const { router } = await renderApp('/settings/nope');
    await screen.findByRole('heading', { level: 1, name: 'Général' });
    expect(router.state.location.pathname).toBe('/settings/general');
  });
});
