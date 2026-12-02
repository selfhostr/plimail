import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { act } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { syncStoreFor } from '../app/sync.ts';
import { listAccounts, syncedFolderCalls } from '../mocks/onboardingMock.ts';
import { server } from '../mocks/server.ts';
import { renderApp } from '../test/renderApp.tsx';

beforeEach(() => {
  (globalThis as { __mockNoAccounts?: boolean }).__mockNoAccounts = true;
});

async function toServerStep(user: ReturnType<typeof userEvent.setup>, email: string) {
  const { queryClient } = await renderApp('/mail');
  await user.type(await screen.findByRole('textbox', { name: 'Adresse e-mail' }), email);
  await user.click(screen.getByRole('button', { name: 'Continuer' }));
  await screen.findByLabelText('Mot de passe');
  return queryClient;
}

async function connect(user: ReturnType<typeof userEvent.setup>, password: string) {
  await user.type(screen.getByLabelText('Mot de passe'), password);
  await user.click(screen.getByRole('button', { name: 'Se connecter' }));
}

describe('first run', () => {
  it('shows the flow instead of the app when the user has no account, and fills the servers from the lookup', async () => {
    const user = userEvent.setup();
    await toServerStep(user, 'noe@perso.test');
    expect(screen.queryByRole('navigation', { name: 'Boîtes aux lettres' })).toBeNull();
    expect(screen.getByText(/Réglages trouvés/)).toBeTruthy();
    await user.click(screen.getByText('Réglages du serveur'));
    expect((screen.getByLabelText('Serveur IMAP') as HTMLInputElement).value).toBe('imap.perso.test');
    expect((screen.getByLabelText('Port SMTP') as HTMLInputElement).value).toBe('587');
  });

  it('does not show the flow to a user who has accounts', async () => {
    (globalThis as { __mockNoAccounts?: boolean }).__mockNoAccounts = false;
    await renderApp('/mail');
    expect(await screen.findByRole('navigation', { name: 'Boîtes aux lettres' })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Adresse e-mail' })).toBeNull();
  });

  it('lets the user type the servers when the lookup finds nothing', async () => {
    const user = userEvent.setup();
    await toServerStep(user, 'noe@inconnu.test');
    expect(screen.getByText(/Saisis les réglages du serveur à la main/)).toBeTruthy();
    expect((screen.getByLabelText('Serveur IMAP') as HTMLInputElement).value).toBe('');
  });

  it('refuses an address without a domain and says how to write it', async () => {
    const user = userEvent.setup();
    await renderApp('/mail');
    const input = await screen.findByRole('textbox', { name: 'Adresse e-mail' });
    server.use(
      http.post('*/api/accounts/autodiscover', () =>
        HttpResponse.json({ error: 'A valid email address is required' }, { status: 400 }),
      ),
    );
    await user.type(input, 'noe@x');
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect((await screen.findByRole('alert')).textContent).toContain('nom@domaine');
  });

  it('says the password was refused, removes the half-made account and keeps the form', async () => {
    const user = userEvent.setup();
    await toServerStep(user, 'noe@perso.test');
    await connect(user, 'refuse');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Mot de passe refusé');
    expect(listAccounts()).toHaveLength(0);
    expect((screen.getByLabelText('Mot de passe') as HTMLInputElement).value).toBe('refuse');
  });

  it('asks for an app password, with the link, when Gmail refuses', async () => {
    const user = userEvent.setup();
    await toServerStep(user, 'noe@gmail.com');
    await connect(user, 'refuse');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Mot de passe d’application requis');
    expect(screen.getByRole('link', { name: 'Créer un mot de passe d’application' })).toBeTruthy();
  });

  it('says the server does not exist and opens the server settings', async () => {
    const user = userEvent.setup();
    await toServerStep(user, 'noe@perso.test');
    await user.click(screen.getByText('Réglages du serveur'));
    const host = screen.getByLabelText('Serveur IMAP');
    await user.clear(host);
    await user.type(host, 'introuvable.test');
    await connect(user, 'secret');
    expect((await screen.findByRole('alert')).textContent).toContain('Serveur introuvable');
    expect(host.closest('details')?.open).toBe(true);
  });

  it('offers to trust an invalid certificate and connects once it is accepted', async () => {
    const user = userEvent.setup();
    await toServerStep(user, 'noe@perso.test');
    await user.click(screen.getByText('Réglages du serveur'));
    const host = screen.getByLabelText('Serveur IMAP');
    await user.clear(host);
    await user.type(host, 'cert.test');
    await connect(user, 'secret');
    expect((await screen.findByRole('alert')).textContent).toContain('Certificat invalide');
    await user.click(screen.getByRole('button', { name: 'Accepter ce certificat' }));
    expect(await screen.findByRole('list', { name: 'Dossiers à synchroniser' })).toBeTruthy();
    expect(listAccounts()[0]?.imap_skip_tls_verify).toBe(true);
  });

  it('goes from the connection to the chosen folders and then shows the real progress of the first sync', async () => {
    const user = userEvent.setup();
    const queryClient = await toServerStep(user, 'noe@perso.test');
    await connect(user, 'secret');
    const list = await screen.findByRole('list', { name: 'Dossiers à synchroniser' });
    await user.click(within(list).getByRole('checkbox', { name: /Archive/ }));
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    await waitFor(() => expect(syncedFolderCalls).toEqual([['INBOX', 'Sent']]));

    const bar = await screen.findByRole('progressbar', { name: 'Progression de la synchronisation' });
    expect(screen.getByText(/Connexion à la boîte/)).toBeTruthy();
    const id = listAccounts()[0]?.id as string;
    act(() => {
      const store = syncStoreFor(queryClient);
      store.dispatch({ type: 'backfill_progress', accountId: id, synced: 150, total: 600 });
    });
    await waitFor(() => expect(bar.getAttribute('aria-valuenow')).toBe('25'));
    expect(screen.getByText('150 sur 600 mails')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Continuer en arrière-plan' })).toBeTruthy();
  });

  it('says every folder is synced when the server cannot limit them yet (404)', async () => {
    server.use(
      http.put('*/api/accounts/:id/synced-folders', () =>
        HttpResponse.json({ error: 'Not found' }, { status: 404 }),
      ),
    );
    const user = userEvent.setup();
    await toServerStep(user, 'noe@perso.test');
    await connect(user, 'secret');
    await screen.findByRole('list', { name: 'Dossiers à synchroniser' });
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByText(/tous sont synchronisés/)).toBeTruthy();
  });

  it('shows an account error during the first sync with a way back, never silently', async () => {
    const user = userEvent.setup();
    const queryClient = await toServerStep(user, 'noe@perso.test');
    await connect(user, 'secret');
    await screen.findByRole('list', { name: 'Dossiers à synchroniser' });
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    await screen.findByRole('progressbar');
    const id = listAccounts()[0]?.id as string;
    act(() => {
      queryClient.setQueryData(
        ['accounts.list'],
        [
          {
            ...(listAccounts()[0] as object),
            id,
            sync_error: 'AUTHENTICATIONFAILED',
            sync_error_code: 'auth_failed',
          },
        ],
      );
    });
    expect((await screen.findByRole('alert')).textContent).toContain('Mot de passe refusé');
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeTruthy();
  });
});
