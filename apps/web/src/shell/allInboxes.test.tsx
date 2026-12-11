// Réglages › « Afficher « Toutes les boîtes » » (`showAllInboxes`): shown unless the preference is false; hidden,
// the unified view opens the first account's inbox instead.
import { route } from '@plimail/client';
import { screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { sortAccounts } from '../accounts/order.ts';
import { api } from '../app/api.ts';
import * as fx from '../mocks/fixtures.ts';
import { resetPreferences } from '../mocks/handlers.ts';
import { renderApp } from '../test/renderApp.tsx';

afterEach(() => resetPreferences());

describe('the « Toutes les boîtes » entry', () => {
  it('is shown by default, and the unified view stays', async () => {
    const { router } = await renderApp('/mail');
    expect(await screen.findByRole('link', { name: /^Toutes les boîtes/ })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/mail');
  });

  it('goes away when the preference is false, and the unified view opens the first inbox', async () => {
    await api.call(route('auth.patchPreferences'), { body: { showAllInboxes: false } });
    const { router } = await renderApp('/mail');
    await screen.findByRole('navigation', { name: 'Boîtes aux lettres' });
    const first = sortAccounts(fx.accounts)[0]?.id as string;
    await waitFor(() => expect(router.state.location.pathname).toBe(`/mail/${first}/INBOX`));
    expect(screen.queryByRole('link', { name: /^Toutes les boîtes/ })).toBeNull();
  });

  it('leaves a folder that is not the unified view alone', async () => {
    await api.call(route('auth.patchPreferences'), { body: { showAllInboxes: false } });
    const asso = fx.accounts[4]?.id as string;
    const { router } = await renderApp(`/mail/${asso}/INBOX`);
    await screen.findByRole('navigation', { name: 'Boîtes aux lettres' });
    expect(router.state.location.pathname).toBe(`/mail/${asso}/INBOX`);
  });
});

describe('the setting', () => {
  it('is a switch in the General tab that writes showAllInboxes', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/general');
    const toggle = await screen.findByRole('switch', { name: /Afficher « Toutes les boîtes »/ });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await user.click(toggle);
    await waitFor(async () => {
      const prefs = await api.call(route('auth.getPreferences'));
      expect(prefs.showAllInboxes).toBe(false);
    });
  });
});
