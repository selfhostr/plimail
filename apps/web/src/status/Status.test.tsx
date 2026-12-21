import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fx from '../mocks/fixtures.ts';
import { server } from '../mocks/server.ts';
import { renderApp } from '../test/renderApp.tsx';

afterEach(() => vi.restoreAllMocks());

function setOnline(online: boolean) {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
  act(() => {
    window.dispatchEvent(new Event(online ? 'online' : 'offline'));
  });
}

describe('offline', () => {
  it('shows "Hors ligne" when the browser loses the network and removes it when it is back', async () => {
    await renderApp('/mail');
    expect(screen.queryByText('Hors ligne')).toBeNull();
    setOnline(false);
    expect((await screen.findByText('Hors ligne')).closest('[role=status]')?.textContent).toContain(
      'partiront au retour',
    );
    setOnline(true);
    await waitFor(() => expect(screen.queryByText('Hors ligne')).toBeNull());
  });
});

describe('account in error', () => {
  const broken = {
    ...fx.accounts[1],
    sync_error: 'AUTHENTICATIONFAILED Invalid credentials',
    sync_error_code: 'auth_failed',
  };

  it('is shown on every screen with its cause and the action, and Réessayer tries again', async () => {
    let reconnects = 0;
    server.use(
      http.get('*/api/accounts', () => HttpResponse.json([fx.accounts[0], broken])),
      http.post('*/api/accounts/:id/reconnect', () => {
        reconnects++;
        return HttpResponse.json({
          ok: true,
          connection: 'failed',
          code: 'auth_failed',
          error: 'AUTHENTICATIONFAILED',
        });
      }),
    );
    const user = userEvent.setup();
    await renderApp('/contacts');
    const region = await screen.findByRole('region', { name: 'Comptes en erreur' });
    expect(region.textContent).toContain('selfhostr : Mot de passe refusé');
    expect(screen.getByRole('link', { name: 'Ouvrir les réglages' }).getAttribute('href')).toBe(
      '/settings/accounts',
    );
    await user.click(screen.getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(reconnects).toBe(1));
    expect(await screen.findByText('La connexion échoue encore.')).toBeTruthy();
  });

  it('offers to reconnect an OAuth account whose authorization ran out', async () => {
    server.use(
      http.get('*/api/accounts', () =>
        HttpResponse.json([{ ...broken, oauth_provider: 'google', sync_error_code: 'oauth_reauth' }]),
      ),
    );
    await renderApp('/mail');
    // a repair of this very account, for the user the page shows
    const href = (await screen.findByRole('link', { name: 'Reconnecter' })).getAttribute('href') ?? '';
    const url = new URL(href, 'http://x');
    expect(url.pathname).toBe('/oauth/google');
    expect(url.searchParams.get('accountId')).toBe(broken.id);
    expect(url.searchParams.has('user')).toBe(false);
  });

  it('shows nothing for healthy accounts', async () => {
    await renderApp('/mail');
    await screen.findByRole('navigation', { name: 'Boîtes aux lettres' });
    expect(screen.queryByRole('region', { name: 'Comptes en erreur' })).toBeNull();
  });
});

describe('load errors', () => {
  it('gives Contacts a Réessayer that loads the list again', async () => {
    let calls = 0;
    server.use(
      http.get('*/api/address-books/:id/contacts', () => {
        calls++;
        return HttpResponse.json({ error: 'boom' }, { status: 500 });
      }),
    );
    const user = userEvent.setup();
    await renderApp('/contacts');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Impossible de charger les contacts');
    const before = calls;
    await user.click(within(alert).getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(calls).toBeGreaterThan(before));
  });
});
