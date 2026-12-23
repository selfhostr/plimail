import { route } from '@plimail/client';
import { act, screen, waitFor, within } from '@testing-library/react';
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
    await user.selectOptions(screen.getByRole('combobox', { name: 'Images dans les mails' }), 'always');
    await waitFor(() =>
      expect(bodies).toEqual([{ keepConversationsTogether: true }, { remoteImages: 'always' }]),
    );
  });

  it('writes the undo delay, the images and the mark-as-read choice with the contract keys', async () => {
    const bodies = preferencePatches;
    const { user } = await openMail();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Délai pour annuler un envoi' }), '30');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Images dans les mails' }), 'never');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Marquer comme lu' }), 'delay');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Marquer comme lu' }), 'manual');
    await waitFor(() => expect(bodies).toHaveLength(4));
    expect(bodies).toEqual([
      { undoSendDelay: 30 },
      { remoteImages: 'never' },
      { markReadBehavior: 'delay', markReadDelay: '2' },
      { markReadBehavior: 'manual' },
    ]);
    expect(screen.getByRole('combobox', { name: 'Images dans les mails' })).toHaveProperty('value', 'never');
  });

  it('offers to block unknown senders (the default), every sender, none, or with no way to show them', async () => {
    const bodies = preferencePatches;
    const { user } = await openMail();
    const images = screen.getByRole('combobox', { name: 'Images dans les mails' });
    expect(images).toHaveProperty('value', 'unknown');
    expect([...(images as HTMLSelectElement).options].map((o) => o.textContent)).toEqual([
      'Demander si l’expéditeur est inconnu',
      'Toujours demander',
      'Toujours afficher',
      'Ne jamais afficher',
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
    await user.click(await screen.findByRole('button', { name: 'Toujours afficher les images de (3)' }));
    const box = await screen.findByRole('dialog', { name: 'Toujours afficher les images de' });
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

  it('keeps the button of the senders whose images always show disabled while there is none', async () => {
    await openMail();
    const button = await screen.findByRole('button', { name: 'Toujours afficher les images de (0)' });
    expect(button.hasAttribute('disabled')).toBe(true);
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
      'Notifications',
      'Comptes',
      'Courrier',
      'Agenda et contacts',
      'Sécurité',
      'Assistant IA',
      'Aide et à propos',
    ]);
    expect(within(nav).getByRole('link', { name: 'Général' }).getAttribute('aria-current')).toBe('page');
  });

  it('is a modal dialog named by its title, with the avatar and the account count at the bottom of the nav', async () => {
    await renderApp('/settings/general');
    const dialog = await screen.findByRole('dialog', { name: 'Général' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(within(dialog).getByRole('button', { name: 'Fermer les réglages' })).toBeTruthy();
    expect(await within(dialog).findByText(/^\d+ comptes?$/)).toBeTruthy();
    // The avatar is on the colour of the user, as in the rail.
    expect(within(dialog).getByText('N').getAttribute('style')).toMatch(/var\(--a0/);
  });

  it('opens over the mail when the address is typed, and Échap goes back to the mail', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/settings/security');
    await screen.findByRole('dialog', { name: 'Sécurité' });
    // The app stays mounted behind the window.
    expect(document.querySelector('[data-settings-backdrop]')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/mail'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes with the cross, back to the view it opened over', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/calendar');
    await screen.findByRole('main', { hidden: true });
    await act(() => router.navigate({ to: '/settings/$section', params: { section: 'mail' } }));
    const dialog = await screen.findByRole('dialog', { name: 'Courrier' });
    expect(document.querySelector('[data-settings-backdrop]')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Fermer les réglages' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/calendar'));
    expect(document.querySelector('[data-settings-backdrop]')).toBeNull();
  });

  it('keeps the focus inside the window and gives it back to the opener when it closes', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/mail');
    await screen.findByRole('main', { hidden: true });
    const opener = document.createElement('button');
    opener.textContent = 'opener';
    document.body.append(opener);
    opener.focus();
    await act(() => router.navigate({ to: '/settings/$section', params: { section: 'general' } }));
    const dialog = await screen.findByRole('dialog', { name: 'Général' });
    for (let i = 0; i < 60; i++) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    // On an (i), the first Escape closes the tip the focus opened; the next one closes the window.
    if (document.activeElement?.hasAttribute('data-infotip')) await user.keyboard('{Escape}');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
    opener.remove();
  });

  it('filters the tabs and their pages by label from the search field', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/general');
    const dialog = await screen.findByRole('dialog', { name: 'Général' });
    const nav = within(dialog).getByRole('navigation', { name: 'Sections des réglages' });
    await user.type(within(dialog).getByRole('searchbox', { name: 'Rechercher un réglage' }), 'secu');
    // The settings it finds have their own list (search/index.test.tsx).
    const tabs = () =>
      within(nav)
        .getAllByRole('link')
        .filter((a) => !a.closest('ul'))
        .map((a) => a.textContent);
    expect(tabs()).toEqual(['Sécurité']);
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
    expect(await screen.findByRole('dialog', { name: 'Général' })).toBeTruthy();
  });

  it('has one level of titles: none in Général, one per group in Courrier', async () => {
    const { unmount } = await renderApp('/settings/general');
    await screen.findByRole('heading', { level: 1, name: 'Général' });
    expect(screen.queryAllByRole('heading', { level: 2 })).toEqual([]);
    expect(screen.getByRole('switch', { name: 'Raccourcis clavier' })).toHaveProperty('checked', true);
    unmount();
    await openMail();
    expect(screen.getAllByRole('heading').map((h) => `${h.tagName} ${h.textContent}`)).toEqual([
      'H1 Courrier',
      'H2 Lecture',
      'H2 Rédaction',
      'H2 Signatures',
      'H2 Signature de chaque compte',
      'H2 Modèles de réponse',
      'H2 Réponse automatique',
      'H2 Règles',
      'H2 Adresses bloquées',
      'H2 Filtres du serveur de mail',
      'H2 Étiquettes',
    ]);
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
      ['data', 'accounts', 'data'],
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
