import { route } from '@plimail/client';
import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { api } from '../app/api.ts';
import { preferencePatches, resetPreferences } from '../mocks/handlers.ts';
import { server } from '../mocks/server.ts';
import { mockRoute } from '../mocks/settings/route.ts';
import { shortcutsEnabled } from '../shortcuts/enabled.ts';
import { openManaged, settingsPage } from '../test/dialogs.ts';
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

async function openMail() {
  const user = userEvent.setup();
  await renderApp('/settings/mail');
  await screen.findByRole('heading', { level: 1, name: 'Courrier' });
  return { user };
}

describe('settings saving', () => {
  it('writes the theme to the preferences route', async () => {
    const bodies = preferencePatches;
    const { user } = await openGeneral();
    await user.click(screen.getByRole('radio', { name: 'Clair' }));
    await waitFor(() => expect(bodies).toEqual([{ theme: 'selfhostr-light' }]));
    expect(screen.getByRole('radio', { name: 'Clair' })).toHaveProperty('checked', true);
    expect(document.documentElement.dataset.theme).toBe('light');
    // Cached for theme-init.js, so the next load starts light before the preferences arrive.
    expect(localStorage.getItem('plimail.theme')).toBe('light');
  });

  it('writes the threads and the images to the preferences route', async () => {
    const bodies = preferencePatches;
    const { user } = await openMail();
    await user.click(screen.getByRole('switch', { name: 'Regrouper les mails par conversation' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Afficher les images' }), 'always');
    await waitFor(() =>
      expect(bodies).toEqual([{ keepConversationsTogether: true }, { remoteImages: 'always' }]),
    );
  });

  it('writes the undo delay, the images and the mark-as-read choice with the contract keys', async () => {
    const bodies = preferencePatches;
    const { user } = await openMail();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Délai pour annuler un envoi' }), '30');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Afficher les images' }), 'never');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Marquer comme lu' }), 'delay');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Marquer comme lu' }), 'manual');
    await waitFor(() => expect(bodies).toHaveLength(4));
    expect(bodies).toEqual([
      { undoSendDelay: 30 },
      { remoteImages: 'never' },
      { markReadBehavior: 'delay', markReadDelay: '2' },
      { markReadBehavior: 'manual' },
    ]);
    expect(screen.getByRole('combobox', { name: 'Afficher les images' })).toHaveProperty('value', 'never');
  });

  it('offers to block unknown senders (the default), every sender, none, or with no way to show them', async () => {
    const bodies = preferencePatches;
    const { user } = await openMail();
    const images = screen.getByRole('combobox', { name: 'Afficher les images' });
    expect(images).toHaveProperty('value', 'unknown');
    expect([...(images as HTMLSelectElement).options].map((o) => o.textContent)).toEqual([
      'Si l’expéditeur est connu',
      'Toujours demander',
      'Toujours',
      'Jamais',
    ]);
    await user.selectOptions(images, 'block');
    await user.selectOptions(images, 'unknown');
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies).toEqual([
      { remoteImages: 'ask', remoteImagesKnown: false },
      { remoteImages: 'ask', remoteImagesKnown: true },
    ]);
  });

  it('writes the text size and the density, and puts them on the page', async () => {
    const bodies = preferencePatches;
    const { user } = await openGeneral();
    await user.click(screen.getByRole('radio', { name: 'Grande' }));
    await user.click(screen.getByRole('radio', { name: 'Compact' }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies).toEqual([{ fontSize: 'large' }, { layout: 'compact' }]);
    await waitFor(() => expect(document.documentElement.dataset.textSize).toBe('large'));
    expect(document.documentElement.dataset.density).toBe('compact');
  });

  it('lists the trusted senders the previous app saved, and removes one entry at a time', async () => {
    // The shape the old backend wrote: as typed, `@domain` included.
    await api.call(route('auth.patchPreferences'), {
      body: {
        imageWhitelist: { addresses: ['Bob@News.example'], domains: ['@shop.example', 'cdn.example'] },
      },
    });
    preferencePatches.length = 0;
    const user = userEvent.setup();
    await renderApp('/settings/mail');
    const box = await openManaged(user, 'Toujours afficher les images de');
    expect(
      within(box)
        .getAllByRole('button', { name: /^Retirer / })
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Retirer bob@news.example', 'Retirer shop.example', 'Retirer cdn.example']);
    expect(within(box).getAllByText('Domaine de confiance')).toHaveLength(2);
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

  it('says so when there is no sender whose images always show', async () => {
    const { user } = await openMail();
    const box = await openManaged(user, 'Toujours afficher les images de');
    expect(within(box).getByText('Personne pour l’instant.')).toBeTruthy();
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
    await user.click(await screen.findByRole('switch', { name: 'Proposer « Annuler » après une action' }));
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

  it('does not let « Regrouper les mails par conversation » be switched before the preferences are known', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get('*/api/auth/preferences', async () => {
        await gate;
        return HttpResponse.json({ keepConversationsTogether: false });
      }),
    );
    await openMail();
    const toggle = screen.getByRole('switch', { name: 'Regrouper les mails par conversation' });
    expect(toggle).toHaveProperty('disabled', true);
    release();
    await waitFor(() => expect(toggle).toHaveProperty('disabled', false));
    expect(toggle).toHaveProperty('checked', false);
    expect(preferencePatches).toEqual([]);
  });

  it('puts a setting back when the server refuses it', async () => {
    server.use(
      http.patch('*/api/auth/preferences', () => HttpResponse.json({ error: 'non' }, { status: 400 })),
    );
    const { user } = await openMail();
    await user.click(screen.getByRole('switch', { name: 'Regrouper les mails par conversation' }));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      "Impossible d'enregistrer ce réglage.",
    );
    expect(screen.getByRole('switch', { name: 'Regrouper les mails par conversation' })).toHaveProperty(
      'checked',
      false,
    );
  });
});

describe('settings page', () => {
  it('goes from /settings to Général, with the sections on the left', async () => {
    const { router } = await renderApp('/settings');
    expect(await screen.findByRole('heading', { level: 1, name: 'Général' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/settings/general');
    const nav = screen.getByRole('navigation', { name: 'Sections des réglages' });
    // The pages of the administration follow in their own group (admin.test.tsx).
    expect(
      within(nav)
        .getAllByRole('link')
        .filter((a) => !a.closest('[role="group"]'))
        .map((a) => a.textContent),
    ).toEqual([
      'Général',
      'Comptes',
      'Courrier',
      'Agenda et contacts',
      'Notifications',
      'Assistant IA',
      'Sécurité et données',
      'Aide et à propos',
    ]);
    expect(within(nav).getByRole('link', { name: 'Général' }).getAttribute('aria-current')).toBe('page');
  });

  it('is a page of the app: no dialog, its own column in place of the app’s, the rail still there', async () => {
    await renderApp('/settings/general');
    const settings = await settingsPage('Général');
    expect(screen.getByRole('main').contains(settings)).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(settings.closest('[aria-modal]')).toBeNull();
    expect(within(settings).getByRole('button', { name: 'Fermer les réglages' })).toBeTruthy();
    expect(document.getElementById('app-nav')?.hidden).toBe(true);
    expect(screen.getByRole('link', { name: /^Courrier, / }).hasAttribute('aria-current')).toBe(false);
  });

  it('opens on the address typed, and Échap goes to the mail', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/settings/security');
    await settingsPage('Sécurité et données');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/mail'));
    expect(document.querySelector('[data-settings-page]')).toBeNull();
    expect(document.getElementById('app-nav')?.hidden).toBe(false);
  });

  it('closes with the arrow above its column, back to the view it opened from', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/calendar');
    await screen.findByRole('main', { hidden: true });
    await act(() => router.navigate({ to: '/settings/$section', params: { section: 'mail' } }));
    const settings = await settingsPage('Courrier');
    await user.click(within(settings).getByRole('button', { name: 'Fermer les réglages' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/calendar'));
  });

  it('starts the keyboard at the title and gives it back to what opened the settings', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/mail');
    await screen.findByRole('main', { hidden: true });
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    await act(() => router.navigate({ to: '/settings/$section', params: { section: 'general' } }));
    await settingsPage('Général');
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Général' })),
    );
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(opener));
    opener.remove();
  });

  it('does not close on the Échap that leaves a field, nor go elsewhere on a single key', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/settings/general');
    const field = await screen.findByRole('textbox', { name: 'Nom' });
    await user.type(field, ' M.');
    await user.keyboard('{Escape}');
    expect(document.activeElement).toBe(document.body);
    expect(router.state.location.pathname).toBe('/settings/general');
    await user.keyboard('gm');
    expect(router.state.location.pathname).toBe('/settings/general');
    expect(field).toHaveProperty('value', 'Noé M.');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/mail'));
  });

  it('filters the tabs and their pages by label from the search field', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/general');
    const dialog = await settingsPage('Général');
    const nav = within(dialog).getByRole('navigation', { name: 'Sections des réglages' });
    await user.type(within(dialog).getByRole('searchbox', { name: 'Rechercher un réglage' }), 'secu');
    // The settings it finds have their own list (search/index.test.tsx).
    const tabs = () =>
      within(nav)
        .getAllByRole('link')
        .filter((a) => !a.closest('ul'))
        .map((a) => a.textContent);
    expect(tabs()).toEqual(['Sécurité et données']);
    await user.clear(within(dialog).getByRole('searchbox', { name: 'Rechercher un réglage' }));
    // A page of a tab is found under its tab.
    await user.type(within(dialog).getByRole('searchbox', { name: 'Rechercher un réglage' }), 'signature');
    expect(tabs()).toEqual(['Courrier', 'Signatures']);
    expect(within(nav).getByRole('link', { name: 'Signatures' }).getAttribute('href')).toBe(
      '/settings/mail#signatures',
    );
    await user.clear(within(dialog).getByRole('searchbox', { name: 'Rechercher un réglage' }));
    await user.type(within(dialog).getByRole('searchbox', { name: 'Rechercher un réglage' }), 'zzzz');
    expect(await within(dialog).findByText('Aucun réglage ne correspond.')).toBeTruthy();
    expect(within(nav).queryAllByRole('link')).toHaveLength(0);
  });

  it('opens with Ctrl+virgule from the mail', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/mail');
    await screen.findByRole('main', { hidden: true });
    await user.keyboard('{Control>},{/Control}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/general'));
    expect(await settingsPage('Général')).toBeTruthy();
  });

  it('has one level of titles, one per group, in the order they are read', async () => {
    const titles = () => screen.getAllByRole('heading').map((h) => `${h.tagName} ${h.textContent}`);
    const { unmount } = await renderApp('/settings/general');
    await screen.findByRole('heading', { name: 'Mon profil dans la Messagerie' });
    expect(titles()).toEqual([
      'H1 Général',
      'H2 Affichage',
      'H2 Aperçu',
      'H2 Langue et clavier',
      'H2 Mon profil dans la Messagerie',
      'H2 Messagerie',
    ]);
    unmount();
    await openMail();
    expect(titles()).toEqual([
      'H1 Courrier',
      'H2 Liste des mails',
      'H2 Lecture',
      'H2 Écriture',
      'H2 Signatures',
      'H2 Étiquettes',
      'H2 Tri et réponse automatiques',
    ]);
  });

  it('shows a few sample mails with the hours as they are chosen, and says nothing of them to a screen reader', async () => {
    const { user } = await openGeneral();
    const sample = document.querySelector('[data-preview]') as HTMLElement;
    expect(sample.closest('[aria-hidden="true"]')).toBeTruthy();
    expect(sample.textContent).toContain('09:52');
    await user.click(screen.getByRole('radio', { name: '12 h' }));
    await waitFor(() => expect(sample.textContent).toMatch(/9:52\s?AM/i));
  });

  it('has no name nor photo to set for who is not in the Messagerie', async () => {
    server.use(mockRoute(route('chat.me'), () => HttpResponse.json({ error: 'x' }, { status: 404 })));
    await openGeneral();
    expect(screen.queryByRole('textbox', { name: 'Nom' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Mon profil dans la Messagerie' })).toBeNull();
  });

  it('offers the language, and no control that changes nothing (Réponse par défaut)', async () => {
    await renderApp('/settings/general');
    await screen.findByRole('heading', { level: 1, name: 'Général' });
    const language = screen.getByRole('combobox', { name: 'Langue' });
    const options = [...language.querySelectorAll('option')].map((o) => o.textContent ?? '');
    for (const name of ['Français', 'English', 'Deutsch', 'Italiano'])
      expect(options.join('|')).toContain(name);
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
      ['contacts', 'calendar', 'contacts'],
      ['data', 'security', 'data'],
      ['accounts#data', 'security', 'data'],
      ['autoreply', 'mail', 'autoreply'],
      ['advanced', 'system', 'advanced'],
    ] as const) {
      const { router, unmount } = await renderApp(`/settings/${old}`);
      await waitFor(() => expect(router.state.location.pathname).toBe(`/settings/${tab}`));
      expect(router.state.location.hash).toBe(part);
      unmount();
    }
  });

  it('opens À propos in « Aide et à propos »', async () => {
    const { router, unmount } = await renderApp('/settings/about');
    expect(await screen.findByRole('heading', { level: 1, name: 'Aide et à propos' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/settings/about');
    expect(screen.getByTestId('web-version')).toBeTruthy();
    expect(
      within(screen.getByRole('navigation', { name: 'Sections des réglages' }))
        .getByRole('link', { name: 'Aide et à propos' })
        .getAttribute('aria-current'),
    ).toBe('page');
    unmount();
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
