// The search of the settings: every row of every page is in its index, and opening a result brings the row into view.
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adminSectionIds } from '../../admin/sections.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { sectionIds } from '../sections.tsx';
import { allSettings, findSettings, hrefOf, whereIs } from './index.ts';

beforeEach(() => localStorage.setItem('plimail.mock.bots', '1'));
afterEach(cleanup);

/** Rows named after what the user has, not settings: a signature per account, a state, a preview. */
const NOT_SETTINGS = new Set([
  // The accounts and identities of « Par compte et par identité ».
  'Perso',
  'selfhostr',
  'Gmail',
  'Proton',
  'Association',
  'Factures',
  'Ajouter la signature',
]);

const all = () => true;
const names = (query: string, mayOpen = all) => findSettings(query, mayOpen).map((s) => s.name);

describe('the index of the settings', () => {
  it.each([...sectionIds, ...adminSectionIds.map((id) => `admin/${id}`)])(
    'has every setting of /settings/%s',
    async (page) => {
      await renderApp(`/settings/${page}`);
      const dialog = await screen.findByRole('dialog');
      const content = dialog.querySelector('[data-settings-content]') as HTMLElement;
      await waitFor(() => expect(content.querySelector('[data-setting]')).toBeTruthy(), { timeout: 10_000 });
      await waitFor(() => expect(content.querySelector('[aria-busy="true"]')).toBeNull(), {
        timeout: 10_000,
      });
      const known = new Set(
        allSettings()
          .filter((s) => hrefOf(s).split('#')[0] === `/settings/${page}`)
          .map((s) => s.name),
      );
      const missing = [...content.querySelectorAll<HTMLElement>('div[data-setting]')]
        // A line of a list is one of the user's things.
        .filter((row) => !row.closest('ul') && row.querySelector('input, select, textarea, button'))
        .map((row) => row.dataset.setting as string)
        .filter((name) => !known.has(name) && !NOT_SETTINGS.has(name));
      expect(missing, 'add them to settings/search/index.ts').toEqual([]);
    },
    40_000,
  );

  it.each([
    ['badge', 'Pastille sur l’icône de l’app'],
    ['pastille', 'Pastille sur l’icône de l’app'],
    ['icone', 'Pastille sur l’icône de l’app'],
    ['son', 'Sons'],
    ['push', 'Notifications push'],
    ['alerte', 'Notifications push'],
    ['notification', 'Notifications push'],
    ['mot de passe', 'Mot de passe'],
    ['signature', 'Bibliothèque'],
    ['notificatoin', 'Notifications push'],
  ])('finds %s', (query, name) => {
    expect(names(query)).toContain(name);
  });

  it('says where each one is, never twice the same step', () => {
    const badge = findSettings('badge', all).find((s) => s.name.startsWith('Pastille sur'));
    expect(badge && whereIs(badge)).toBe('Notifications › Pastilles');
    for (const s of allSettings()) {
      const steps = whereIs(s).split(' › ');
      expect(new Set(steps).size, s.name).toBe(steps.length);
      expect(whereIs(s)).not.toBe('');
    }
  });

  it('leaves out the administration someone may not open', () => {
    expect(names('smtp')).toContain('Serveur SMTP');
    expect(names('smtp', () => false)).not.toContain('Serveur SMTP');
  });
});

describe('the search of the settings', () => {
  it('opens the page of a result and lights its row, the control focused', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/settings/general');
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('searchbox', { name: 'Rechercher un réglage' }), 'badge');
    const results = await screen.findByRole('list', { name: 'Réglages trouvés' });
    const link = within(results).getByRole('link', { name: /Pastille sur l’icône de l’app/ });
    expect(link.textContent).toContain('Notifications › Pastilles');
    await user.click(link);
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/notifications'));
    const toggle = await screen.findByRole('switch', { name: 'Pastille sur l’icône de l’app' });
    await waitFor(() => expect(toggle.closest('[data-setting]')?.hasAttribute('data-found')).toBe(true));
    await waitFor(() =>
      expect(document.activeElement?.closest('[data-setting]')).toBe(toggle.closest('[data-setting]')),
    );
  });
});
