import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { syncStoreFor } from '../app/sync.ts';
import { listAccounts, syncedFolderCalls } from '../mocks/onboardingMock.ts';
import { server } from '../mocks/server.ts';
import { accountCalls, oauthOffered } from '../mocks/settings/accounts.ts';
import { navigation } from '../settings/accounts/oauthParams.ts';
import { settingsPage } from '../test/dialogs.ts';
import { renderApp } from '../test/renderApp.tsx';

beforeEach(() => {
  (globalThis as { __mockNoAccounts?: boolean }).__mockNoAccounts = true;
});

const calls = (name: string) => accountCalls.filter((c) => c.route === name);

/** The welcome screen to the address step. */
async function startFlow(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Ajouter un compte mail' }));
}

const choose = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) =>
  user.click(
    within(await screen.findByRole('list', { name: 'Type de compte' })).getByRole('button', { name }),
  );

async function toServerStep(user: ReturnType<typeof userEvent.setup>, email: string) {
  const { queryClient } = await renderApp('/mail');
  await startFlow(user);
  await choose(user, /^Autre/);
  await user.type(await screen.findByRole('textbox', { name: 'Adresse e-mail' }), email);
  await user.click(screen.getByRole('button', { name: 'Continuer' }));
  await screen.findByLabelText(/^Mot de passe/);
  return queryClient;
}

async function connect(user: ReturnType<typeof userEvent.setup>, password: string) {
  await user.type(screen.getByLabelText(/^Mot de passe/), password);
  await user.click(screen.getByRole('button', { name: 'Se connecter' }));
}

async function setHost(user: ReturnType<typeof userEvent.setup>, host: string) {
  await user.click(screen.getByText('Réglages du serveur (avancé)'));
  const field = screen.getByLabelText('Serveur IMAP');
  await user.clear(field);
  await user.type(field, host);
  return field;
}

describe('first run', () => {
  it('opens on a plain welcome with the way in and the way out, and no account form yet', async () => {
    await renderApp('/mail');
    expect(await screen.findByRole('heading', { name: 'Bienvenue sur Plimail' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ajouter un compte mail' })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Adresse e-mail' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Boîtes aux lettres' })).toBeNull();
  });

  it('lets the user skip everything from the welcome and reach the mail', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/mail');
    await user.click(await screen.findByRole('button', { name: 'Passer' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Bienvenue sur Plimail' })).toBeNull());
    expect(router.state.location.pathname).toBe('/mail');
  });

  it('leaves a person on the page they asked for', async () => {
    await renderApp('/settings/admin/backup');
    expect(await screen.findByRole('heading', { level: 1, name: 'Sauvegarde' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Bienvenue sur Plimail' })).toBeNull();
  });

  it('is not back at the next load once put aside', async () => {
    const user = userEvent.setup();
    const first = await renderApp('/mail');
    await user.click(await screen.findByRole('button', { name: 'Passer' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Bienvenue sur Plimail' })).toBeNull());
    first.unmount();
    await renderApp('/mail');
    expect(await screen.findByRole('navigation', { name: 'Boîtes aux lettres' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Bienvenue sur Plimail' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Ajouter un compte mail' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Comptes' })).toBeTruthy();
  });

  it('lets the user skip the account, then asks for the theme, applies it at once, and opens the mail', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/mail');
    await startFlow(user);
    await user.click(await screen.findByRole('button', { name: 'Passer' }));
    const group = await screen.findByRole('group', { name: 'Choisissez l’apparence' });
    await user.click(within(group).getByRole('radio', { name: 'Clair' }));
    expect(document.documentElement.dataset.theme).toBe('light');
    await user.click(screen.getByRole('button', { name: 'Ouvrir mon courrier' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Choisissez l’apparence' })).toBeNull());
    expect(router.state.location.pathname).toBe('/mail');
  });

  it('goes from the first sync to the theme before the mail', async () => {
    const user = userEvent.setup();
    await toServerStep(user, 'noe@exemple.ch');
    await connect(user, 'secret');
    await screen.findByRole('list', { name: 'Dossiers à synchroniser' });
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    await screen.findByRole('progressbar', { name: 'Progression de la synchronisation' });
    await user.click(screen.getByRole('button', { name: 'Continuer pendant la synchronisation' }));
    expect(await screen.findByRole('group', { name: 'Choisissez l’apparence' })).toBeTruthy();
  });

  it('shows the flow instead of the app when the user has no account, and fills the servers from the lookup', async () => {
    const user = userEvent.setup();
    await toServerStep(user, 'noe@exemple.ch');
    expect(screen.queryByRole('navigation', { name: 'Boîtes aux lettres' })).toBeNull();
    expect(screen.getByText(/Réglages trouvés/)).toBeTruthy();
    await user.click(screen.getByText('Réglages du serveur (avancé)'));
    expect((screen.getByLabelText('Serveur IMAP') as HTMLInputElement).value).toBe('imap.exemple.ch');
    expect((screen.getByLabelText('Port SMTP') as HTMLInputElement).value).toBe('587');
  });

  describe('a Google or Microsoft address', () => {
    const go = vi.spyOn(navigation, 'go');
    beforeEach(() => go.mockReset().mockImplementation(() => {}));
    afterEach(() => go.mockReset());

    it('goes straight to Google when this server has its own app, with no address asked', async () => {
      oauthOffered.google = true;
      const user = userEvent.setup();
      await renderApp('/mail');
      await startFlow(user);
      await choose(user, /^Google/);
      await waitFor(() => expect(go).toHaveBeenCalledWith('/oauth/google?from=app'));
      expect(screen.queryByLabelText(/Mot de passe/)).toBeNull();
    });

    const withAddress = async (user: ReturnType<typeof userEvent.setup>, email: string) => {
      await renderApp('/mail');
      await startFlow(user);
      await choose(user, /^Autre/);
      await user.type(await screen.findByRole('textbox', { name: 'Adresse e-mail' }), email);
      await user.click(screen.getByRole('button', { name: 'Continuer' }));
    };

    it('« Microsoft » gives the code at once, then the folders, with no address typed', async () => {
      const user = userEvent.setup();
      await renderApp('/mail');
      await startFlow(user);
      await choose(user, /^Microsoft/);
      expect((await screen.findByLabelText('Code à saisir chez Microsoft')).textContent).toBe('KX7PQ2MD');
      expect(screen.getByText(/connectez-vous à votre compte\./)).toBeTruthy();
      expect(
        await screen.findByRole('list', { name: 'Dossiers à synchroniser' }, { timeout: 5_000 }),
      ).toBeTruthy();
      expect(listAccounts()).toHaveLength(1);
    });

    it('« Google » asks for the address and the app password on one page, and adds the account', async () => {
      const user = userEvent.setup();
      await renderApp('/mail');
      await startFlow(user);
      await choose(user, /^Google/);
      const email = await screen.findByRole('textbox', { name: 'Adresse e-mail' });
      expect(document.activeElement).toBe(email);
      await user.type(email, 'noe@gmail.com');
      await user.type(screen.getByLabelText('Mot de passe d’application'), 'secret{Enter}');
      expect(await screen.findByRole('list', { name: 'Dossiers à synchroniser' })).toBeTruthy();
      expect(calls('accounts.autodiscover')).toHaveLength(0);
      expect(listAccounts().map((x) => [x.email_address, x.imap_host])).toEqual([
        ['noe@gmail.com', 'imap.gmail.com'],
      ]);
    });

    it('goes one step back each time, down to the welcome', async () => {
      const user = userEvent.setup();
      await withAddress(user, 'noe@exemple.ch');
      await screen.findByLabelText('Mot de passe');
      const back = () => user.click(screen.getByRole('button', { name: 'Retour' }));
      await back();
      expect((screen.getByRole('textbox', { name: 'Adresse e-mail' }) as HTMLInputElement).value).toBe(
        'noe@exemple.ch',
      );
      await back();
      expect(await screen.findByRole('list', { name: 'Type de compte' })).toBeTruthy();
      // The button is gone: the reading goes on from the title.
      expect(document.activeElement?.tagName).toBe('H1');
      await back();
      expect(await screen.findByRole('heading', { name: 'Bienvenue sur Plimail' })).toBeTruthy();
    });

    it('signs an Outlook.com account in with a code, then goes on by itself', async () => {
      const user = userEvent.setup();
      await withAddress(user, 'marie@outlook.com');
      expect((await screen.findByLabelText('Code à saisir chez Microsoft')).textContent).toBe('KX7PQ2MD');
      expect(screen.queryByLabelText(/Mot de passe/)).toBeNull();
      expect(
        await screen.findByRole('list', { name: 'Dossiers à synchroniser' }, { timeout: 5_000 }),
      ).toBeTruthy();
      expect(listAccounts().map((x) => x.email_address)).toEqual(['marie@outlook.com']);
      expect(calls('oauth.deviceCancel')).toHaveLength(0);
      expect(go).not.toHaveBeenCalled();
    });

    it('gives the code up when the person goes back', async () => {
      const user = userEvent.setup();
      await withAddress(user, 'marie@outlook.com');
      await screen.findByLabelText('Code à saisir chez Microsoft');
      await user.click(screen.getByRole('button', { name: 'Retour' }));
      expect(screen.getByRole('textbox', { name: 'Adresse e-mail' })).toBeTruthy();
      await waitFor(() => expect(calls('oauth.deviceCancel')).toHaveLength(1));
    });

    it('sends an administrator with a work account to the settings of Microsoft 365', async () => {
      const user = userEvent.setup();
      await withAddress(user, 'marie@entreprise.test');
      expect(await screen.findByText(/est un compte professionnel Microsoft 365/)).toBeTruthy();
      expect(screen.queryByLabelText(/Mot de passe/)).toBeNull();
      // The mailbox may be elsewhere: its servers are typed, with nothing said to have failed.
      await user.click(screen.getByRole('button', { name: 'Saisir un autre serveur' }));
      expect((screen.getByLabelText('Serveur IMAP') as HTMLInputElement).value).toBe('');
      expect(screen.queryByText(/La recherche a échoué/)).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Retour' }));
      await user.click(await screen.findByRole('button', { name: 'Continuer' }));
      await user.click(await screen.findByRole('button', { name: 'Activer Microsoft 365' }));
      expect(await settingsPage('Services et clés')).toBeTruthy();
    });
  });

  it('does not show the flow to a user who has accounts', async () => {
    (globalThis as { __mockNoAccounts?: boolean }).__mockNoAccounts = false;
    await renderApp('/mail');
    expect(await screen.findByRole('navigation', { name: 'Boîtes aux lettres' })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Adresse e-mail' })).toBeNull();
  });

  it('lets the user type the servers when the lookup finds nothing', async () => {
    const user = userEvent.setup();
    await toServerStep(user, 'noe@panne.test');
    expect(screen.getByText(/Saisissez les réglages du serveur à la main/)).toBeTruthy();
    expect((screen.getByLabelText('Serveur IMAP') as HTMLInputElement).value).toBe('');
  });

  it('says what is wrong with the address, or that the lookups are rate limited, and stays on the step', async () => {
    const user = userEvent.setup();
    await renderApp('/mail');
    await startFlow(user);
    await choose(user, /^Autre/);
    await user.type(await screen.findByRole('textbox', { name: 'Adresse e-mail' }), 'noe@limite.test');
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Trop de recherches/);
    expect(screen.queryByLabelText('Mot de passe')).toBeNull();
  });

  it('tests the servers without saving, says the password was refused and keeps the form', async () => {
    const user = userEvent.setup();
    await toServerStep(user, 'noe@exemple.ch');
    await connect(user, 'wrong');
    expect((await screen.findByRole('alert')).textContent).toContain('Mot de passe refusé');
    expect(calls('accounts.test')).toHaveLength(1);
    expect(calls('accounts.create')).toHaveLength(0);
    expect(listAccounts()).toHaveLength(0);
    expect((screen.getByLabelText('Mot de passe') as HTMLInputElement).value).toBe('wrong');
  });

  it('asks for an app password, with the link, when Gmail refuses', async () => {
    const user = userEvent.setup();
    await toServerStep(user, 'noe@gmail.com');
    await user.type(screen.getByLabelText('Mot de passe d’application'), 'wrong{Enter}');
    expect((await screen.findByRole('alert')).textContent).toContain('Google a refusé la connexion');
    expect(
      within(screen.getByRole('region', { name: 'Aide pour Gmail' })).getByRole('link', {
        name: 'Créer un mot de passe d’application',
      }),
    ).toBeTruthy();
  });

  it('says the server does not exist and opens the server settings', async () => {
    const user = userEvent.setup();
    await toServerStep(user, 'noe@exemple.ch');
    const host = await setHost(user, 'introuvable.test');
    await connect(user, 'secret');
    expect((await screen.findByRole('alert')).textContent).toContain('Serveur introuvable');
    expect(host.closest('details')?.open).toBe(true);
  });

  it('retests after the password is fixed: nothing was created in between', async () => {
    const user = userEvent.setup();
    await toServerStep(user, 'noe@exemple.ch');
    await connect(user, 'wrong');
    await screen.findByRole('alert');
    const field = screen.getByLabelText('Mot de passe');
    await user.clear(field);
    await user.type(field, 'bon');
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByRole('list', { name: 'Dossiers à synchroniser' })).toBeTruthy();
    expect(calls('accounts.test')).toHaveLength(2);
    expect(calls('accounts.create')).toHaveLength(1);
  });

  it('offers to trust an invalid certificate and connects once it is accepted', async () => {
    const user = userEvent.setup();
    await toServerStep(user, 'noe@exemple.ch');
    await setHost(user, 'cert.test');
    await connect(user, 'secret');
    expect((await screen.findByRole('alert')).textContent).toContain('Certificat invalide');
    await user.click(screen.getByRole('button', { name: 'Accepter ce certificat' }));
    expect(await screen.findByRole('list', { name: 'Dossiers à synchroniser' })).toBeTruthy();
    expect(calls('accounts.create')[0]?.body).toMatchObject({ imap_skip_tls_verify: true });
  });

  it('goes from the connection to the chosen folders and then shows the real progress of the first sync', async () => {
    const user = userEvent.setup();
    const queryClient = await toServerStep(user, 'noe@exemple.ch');
    await connect(user, 'secret');
    const list = await screen.findByRole('list', { name: 'Dossiers à synchroniser' });
    await user.click(within(list).getByRole('checkbox', { name: /Archive/ }));
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    await waitFor(() => expect(syncedFolderCalls).toEqual([['INBOX', 'Sent']]));

    const bar = await screen.findByRole('progressbar', { name: 'Progression de la synchronisation' });
    expect(screen.getByText(/Connexion à la boîte/)).toBeTruthy();
    const id = listAccounts()[0]?.id as string;
    act(() => {
      syncStoreFor(queryClient).dispatch({
        type: 'backfill_progress',
        accountId: id,
        synced: 150,
        total: 600,
      });
    });
    await waitFor(() => expect(bar.getAttribute('aria-valuenow')).toBe('25'));
    expect(screen.getByText('150 sur 600 mails')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Continuer pendant la synchronisation' })).toBeTruthy();
  });

  it('offers the calendar and the contacts of the new account above the folders, unticked', async () => {
    const user = userEvent.setup();
    await toServerStep(user, 'noe@cloud.test');
    await connect(user, 'secret');
    const section = await screen.findByRole('region', { name: 'Agenda et contacts' });
    const cards = await within(section).findByRole('checkbox', { name: /Activer les contacts/ });
    expect(cards).toHaveProperty('checked', false);
    expect(within(section).getByRole('checkbox', { name: /Activer l'agenda/ })).toHaveProperty(
      'checked',
      false,
    );
    expect(within(section).queryByRole('button', { name: 'Activer' })).toBeNull();
    await user.click(cards);
    await user.click(within(section).getByRole('button', { name: 'Activer' }));
    expect(await within(section).findByText(/Activé/)).toBeTruthy();
    expect(calls('addressBooks.addAccount')[0]?.body).toMatchObject({
      serverUrl: 'https://cloud.test/remote.php/dav/',
      mailAccountId: expect.any(String),
    });
    expect(calls('addressBooks.addAccount')[0]?.body).not.toHaveProperty('password');
    expect(calls('calendar.addAccountFromMail')).toHaveLength(0);
  });

  it('says the choice could not be saved and lets the user go on without it', async () => {
    server.use(
      http.put('*/api/accounts/:id/synced-folders', () =>
        HttpResponse.json({ error: 'Unknown folder: X' }, { status: 400 }),
      ),
    );
    const user = userEvent.setup();
    await toServerStep(user, 'noe@exemple.ch');
    await connect(user, 'secret');
    await screen.findByRole('list', { name: 'Dossiers à synchroniser' });
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Impossible d’enregistrer ce choix');
    await user.click(screen.getByRole('button', { name: 'Continuer sans choisir' }));
    expect(await screen.findByRole('progressbar')).toBeTruthy();
  });

  it('shows an account error during the first sync with a way back, never silently', async () => {
    const user = userEvent.setup();
    const queryClient = await toServerStep(user, 'noe@exemple.ch');
    await connect(user, 'secret');
    await screen.findByRole('list', { name: 'Dossiers à synchroniser' });
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    await screen.findByRole('progressbar');
    act(() => {
      queryClient.setQueryData(
        ['accounts.list'],
        listAccounts().map((a) => ({
          ...a,
          sync_error: 'AUTHENTICATIONFAILED',
          sync_error_code: 'auth_failed',
        })),
      );
    });
    expect((await screen.findByRole('alert')).textContent).toContain('Mot de passe refusé');
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeTruthy();
  });

  it('gives the steps to the app password of Gmail, one per line, right above its field', async () => {
    const user = userEvent.setup();
    await toServerStep(user, 'noe@gmail.com');
    const help = screen.getByRole('region', { name: 'Aide pour Gmail' });
    expect(
      within(help)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Activer la validation en deux étapes', 'Créer un mot de passe d’application']);
    // IMAP is always on at Gmail since January 2025: nothing to turn on.
    expect(help.textContent).not.toContain('IMAP');
    expect(screen.getByLabelText('Mot de passe d’application')).toBeTruthy();
    expect(screen.queryByText(/Réglages trouvés/)).toBeNull();
    expect(screen.queryByText(/pas disponible sur ce serveur/)).toBeNull();
  });

  it('tells a Proton user to run Bridge and which settings to type', async () => {
    const user = userEvent.setup();
    await toServerStep(user, 'noe@proton.me');
    const help = screen.getByRole('region', { name: 'Aide pour Proton Mail' });
    expect(help.textContent).toMatch(/Proton Bridge.*127\.0\.0\.1.*1143/);
    expect(within(help).getByRole('link', { name: 'Installer Proton Mail Bridge' })).toBeTruthy();
  });

  it('shows no help block for an address of a provider that needs none', async () => {
    const user = userEvent.setup();
    await toServerStep(user, 'noe@exemple.ch');
    expect(screen.queryByRole('region', { name: /Aide pour/ })).toBeNull();
  });

  it('warns when the IMAP port and its security do not go together', async () => {
    const user = userEvent.setup();
    await toServerStep(user, 'noe@exemple.ch');
    await user.click(screen.getByText('Réglages du serveur (avancé)'));
    await user.selectOptions(screen.getByLabelText('Sécurité IMAP'), 'STARTTLS');
    expect(screen.getByText('Le port 993 s’utilise avec SSL, pas avec STARTTLS.')).toBeTruthy();
  });
});
