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

async function openPanel() {
  const user = userEvent.setup();
  await renderApp('/mail');
  const profile = await screen.findByRole('button', { name: /Profil et réglages/ });
  await user.click(profile);
  const dialog = await screen.findByRole('dialog', { name: 'Réglages' });
  return { user, profile, dialog };
}

describe('settings panel', () => {
  it('opens from the profile button and shows the four settings of the panel', async () => {
    const { profile, dialog } = await openPanel();
    expect(profile.getAttribute('aria-expanded')).toBe('true');
    expect(within(dialog).getByRole('heading', { level: 1, name: 'Réglages' })).toBeTruthy();
    expect(within(dialog).getByRole('radio', { name: 'Sombre' })).toHaveProperty('checked', true);
    expect(within(dialog).getByRole('switch', { name: 'Regrouper en fils' })).toHaveProperty('checked', true);
    expect(within(dialog).getByRole('combobox', { name: 'Images distantes' })).toHaveProperty('value', 'ask');
    expect(within(dialog).getByRole('combobox', { name: "Annuler l'envoi" })).toHaveProperty('value', '10');
    expect(within(dialog).queryByRole('combobox', { name: 'Langue' })).toBeNull();
    expect(
      within(dialog)
        .getAllByRole('button', { expanded: false })
        .map((b) => b.textContent),
    ).toEqual([
      'Comptes6',
      'Signatures',
      'Règles et filtres',
      'Notifications',
      'Agenda et contacts',
      'Sécurité',
      'Assistant IA',
      'Avancé',
    ]);
  });

  it('closes with Escape and gives the focus back to the profile button', async () => {
    const { user, profile } = await openPanel();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(profile);
    expect(profile.getAttribute('aria-expanded')).toBe('false');
  });

  it('closes with the X button and with a click outside', async () => {
    const { user, profile } = await openPanel();
    await user.click(screen.getByRole('button', { name: 'Fermer les réglages' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(profile);

    await user.click(profile);
    await screen.findByRole('dialog');
    await user.click(document.body);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps the focus inside while open', async () => {
    const { user, dialog } = await openPanel();
    for (let i = 0; i < 30; i++) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
  });

  it('opens the full page from « Ouvrir en grand » and closes', async () => {
    const { user } = await openPanel();
    await user.click(screen.getByRole('link', { name: 'Ouvrir en grand' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByRole('heading', { level: 1, name: 'Général' })).toBeTruthy();
  });

  it('searches the settings, accents ignored, including those the panel hides', async () => {
    const { user, dialog } = await openPanel();
    await user.type(within(dialog).getByRole('textbox', { name: 'Chercher un réglage' }), 'LANGUE');
    expect(within(dialog).getByRole('combobox', { name: 'Langue' })).toBeTruthy();
    expect(within(dialog).queryByRole('radio', { name: 'Sombre' })).toBeNull();
    await user.clear(within(dialog).getByRole('textbox', { name: 'Chercher un réglage' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Chercher un réglage' }), 'secu');
    expect(within(dialog).getByRole('button', { name: 'Sécurité' })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Comptes' })).toBeNull();
    await user.clear(within(dialog).getByRole('textbox', { name: 'Chercher un réglage' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Chercher un réglage' }), 'zzz');
    expect(within(dialog).getByText('Aucun réglage trouvé.')).toBeTruthy();
  });

  it('unfolds a section: Comptes lists the accounts, the others say Bientôt', async () => {
    const { user, dialog } = await openPanel();
    await user.click(within(dialog).getByRole('button', { name: /^Comptes/ }));
    expect(await within(dialog).findByText('noe@selfhostr.test')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Sécurité' }));
    expect(within(dialog).getByText('Bientôt')).toBeTruthy();
  });

  it('writes the theme, the threads and the images to the preferences route', async () => {
    const bodies = preferencePatches;
    const { user, dialog } = await openPanel();
    await user.click(within(dialog).getByRole('radio', { name: 'Clair' }));
    await user.click(within(dialog).getByRole('switch', { name: 'Regrouper en fils' }));
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Images distantes' }), 'always');
    await waitFor(() => expect(bodies).toHaveLength(3));
    expect(bodies).toEqual([{ theme: 'light' }, { threadedView: false }, { blockRemoteImages: false }]);
    expect(within(dialog).getByRole('radio', { name: 'Clair' })).toHaveProperty('checked', true);
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('keeps the undo delay in this browser, off the server', async () => {
    const bodies = preferencePatches;
    const { user, dialog } = await openPanel();
    await user.selectOptions(within(dialog).getByRole('combobox', { name: "Annuler l'envoi" }), '30');
    expect(JSON.parse(localStorage.getItem('plimail.settings.local') ?? '{}').undoDelay).toBe(30);
    expect(bodies).toEqual([]);
  });

  it('puts a setting back when the server refuses it', async () => {
    server.use(
      http.patch('*/api/auth/preferences', () => HttpResponse.json({ error: 'non' }, { status: 400 })),
    );
    const { user, dialog } = await openPanel();
    await user.click(within(dialog).getByRole('switch', { name: 'Regrouper en fils' }));
    expect(await within(dialog).findByRole('alert')).toHaveProperty(
      'textContent',
      "Impossible d'enregistrer ce réglage.",
    );
    expect(within(dialog).getByRole('switch', { name: 'Regrouper en fils' })).toHaveProperty('checked', true);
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
