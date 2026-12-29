// A person's page in the administration: their accounts on the screens they have themselves, on the mock server.
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminHandlers, adminMock, resetAdminMocks } from '../../mocks/admin.ts';
import * as fx from '../../mocks/fixtures.ts';
import { personHandlers, personMock, resetPersonMock } from '../../mocks/personAccounts.ts';
import { server } from '../../mocks/server.ts';
import { accountCalls, oauthOffered, resetAccountsMocks } from '../../mocks/settings/accounts.ts';
import { renderApp } from '../../test/renderApp.tsx';

const CLAIRE = fx.id(902);
const JULIEN = fx.id(903);

beforeEach(() => {
  resetAdminMocks();
  resetPersonMock();
  resetAccountsMocks();
  server.use(...adminHandlers, ...personHandlers);
});

async function open(id: string, name: string) {
  const user = userEvent.setup();
  await renderApp(`/settings/admin/users#${id}`);
  await screen.findByRole('heading', { level: 2, name: new RegExp(`^${name}`) });
  return user;
}
const group = (name: string) => screen.findByRole('region', { name });
/** The link above the page: the menu's, on the left, has the same name. */
const back = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getAllByRole('link', { name: 'Utilisateurs' }).at(-1) as HTMLElement);
const confirmed = () => {
  adminMock.confirmedUntil = new Date(Date.now() + 300_000).toISOString();
};

describe('admin: the page of a person', () => {
  it('opens from the list and comes back to the same line', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/admin/users');
    await user.click(await screen.findByRole('link', { name: 'claire' }));
    const title = await screen.findByRole('heading', { level: 2, name: /^claire/ });
    await waitFor(() => expect(document.activeElement).toBe(title));
    await back(user);
    const line = await screen.findByRole('link', { name: 'claire' });
    await waitFor(() => expect(document.activeElement).toBe(line));
  });

  it('shows their mail, calendar and contact accounts, with what is wrong in plain words', async () => {
    await open(CLAIRE, 'claire');
    const mail = await group('Comptes mail');
    expect(await within(mail).findByText(/claire@asso-riviere\.example/)).toBeTruthy();
    expect(within(await group('Agendas')).getByText(/Agenda de l’atelier/)).toBeTruthy();
    const contacts = await group('Contacts');
    expect(await within(contacts).findByText(/Le serveur ne répond pas\./)).toBeTruthy();
  });

  it('says a person who no longer exists no longer exists', async () => {
    const user = userEvent.setup();
    await renderApp(`/settings/admin/users#${fx.id(999)}`);
    expect(await screen.findByText('Cette personne n’existe plus.')).toBeTruthy();
    await back(user);
    expect(await screen.findByRole('link', { name: 'claire' })).toBeTruthy();
  });

  it('sees a person deleted while the page is open', async () => {
    confirmed();
    const user = await open(CLAIRE, 'claire');
    adminMock.users = adminMock.users.filter((u) => u.id !== CLAIRE);
    await user.click(screen.getByRole('button', { name: 'Ajouter un agenda' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^Adresse du serveur/), 'https://dav.test/');
    await user.type(within(dialog).getByLabelText(/^Nom d'utilisateur/), 'claire');
    await user.type(within(dialog).getByLabelText(/^Mot de passe/), 'secret');
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    expect(await screen.findByText('Cette personne n’existe plus.')).toBeTruthy();
  });

  it('asks who is there before a change, then goes on with it, for that person only', async () => {
    const user = await open(JULIEN, 'julien');
    await user.click(screen.getByRole('button', { name: 'Ajouter un carnet' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^Adresse du serveur/), 'https://dav.test/');
    await user.type(within(dialog).getByLabelText(/^Nom d'utilisateur/), 'julien');
    await user.type(within(dialog).getByLabelText(/^Mot de passe/), 'secret');
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    const who = await screen.findByRole('dialog', { name: 'Confirmer votre identité' });
    expect(personMock.calls).toEqual([]);
    await user.type(within(who).getByLabelText('Mot de passe'), adminMock.reauthSecret);
    await user.click(within(who).getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(personMock.calls).toHaveLength(1));
    expect(personMock.calls[0]).toMatchObject({ route: 'addCarddav', user: JULIEN });
    expect(within(await group('Contacts')).getByText(/https:\/\/dav\.test\//)).toBeTruthy();
    // Nothing went through the administrator's own account routes.
    expect(accountCalls).toEqual([]);
  });

  it('changes nothing when the administrator does not confirm', async () => {
    const user = await open(JULIEN, 'julien');
    await user.selectOptions(
      await screen.findByRole('combobox', { name: 'Exiger la double authentification' }),
      'general',
    );
    const who = await screen.findByRole('dialog', { name: 'Confirmer votre identité' });
    await user.click(within(who).getByRole('button', { name: 'Annuler' }));
    expect(await screen.findByText(/rien n’a été changé/)).toBeTruthy();
    expect(personMock.exempt.has(JULIEN)).toBe(true);
  });
});

describe('admin: two-factor of a person', () => {
  it('is a choice while theirs is off, and a fact once it is on', async () => {
    confirmed();
    const user = await open(JULIEN, 'julien');
    const choice = await screen.findByRole('combobox', { name: 'Exiger la double authentification' });
    expect(within(choice).getByRole<HTMLOptionElement>('option', { selected: true }).text).toBe(
      'Pas pour cette personne',
    );
    await user.selectOptions(choice, 'Réglage général (exigée)');
    await waitFor(() => expect(personMock.exempt.has(JULIEN)).toBe(false));
  });

  it('offers no exception to someone who has turned theirs on', async () => {
    await open(CLAIRE, 'claire');
    expect(within(await group('Connexion')).getByText('Activée')).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Exiger la double authentification' })).toBeNull();
  });
});

describe('admin: the mail account of a person', () => {
  async function edit(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
    const mail = await group('Comptes mail');
    await user.click(await within(mail).findByRole('button', { name }));
    await user.click(await screen.findByRole('menuitem', { name: 'Modifier' }));
    return screen.findByRole('dialog');
  }

  it('never signs in at Google or Microsoft for the person: a password for the one, who can for the other', async () => {
    // The apps of this server are for people's own accounts.
    oauthOffered.google = true;
    oauthOffered.microsoft = true;
    confirmed();
    const user = await open(CLAIRE, 'claire');
    const mail = await group('Comptes mail');
    await user.click(within(mail).getByRole('button', { name: 'Ajouter un compte' }));
    await user.click(await screen.findByRole('button', { name: /^Microsoft/ }));
    expect(
      await screen.findByText(
        'Seule la personne peut connecter un compte Microsoft, depuis ses propres réglages.',
      ),
    ).toBeTruthy();
    expect(screen.queryByLabelText('Code à saisir chez Microsoft')).toBeNull();
    expect(screen.queryByRole('button', { name: /Activer|Se connecter avec/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Retour' }));

    await user.click(await screen.findByRole('button', { name: /^Google/ }));
    await user.type(await screen.findByRole('textbox', { name: 'Adresse e-mail' }), 'claire@gmail.com');
    await user.type(screen.getByLabelText('Mot de passe d’application'), 'secret{Enter}');
    await waitFor(() =>
      expect(personMock.calls.find((c) => c.route === 'createMail')?.body).toMatchObject({
        email_address: 'claire@gmail.com',
        imap_host: 'imap.gmail.com',
      }),
    );
    // Nothing went through the administrator's own routes.
    expect(accountCalls).toEqual([]);
  });

  it('has the address verified for the person, and leaves the code to them', async () => {
    const account = personMock.accounts[CLAIRE]?.mail[0];
    if (!account) throw new Error('fixture');
    account.verified = false;
    const user = await open(CLAIRE, 'claire');
    const mail = await group('Comptes mail');
    await user.click(await within(mail).findByRole('button', { name: /Atelier/ }));
    await user.click(await screen.findByRole('menuitem', { name: "Vérifier l'adresse" }));
    expect(await within(mail).findByText('Vérification…')).toBeTruthy();
    expect(personMock.calls).toEqual([{ route: 'verifyMail', user: CLAIRE }]);
    expect(accountCalls).toEqual([]);
    // Read again on its own: nothing is pushed about someone else's account.
    account.verification = 'code';
    expect(await within(mail).findByText(/la personne le saisit/, {}, { timeout: 8_000 })).toBeTruthy();
    expect(within(mail).queryByRole('button', { name: 'Saisir le code' })).toBeNull();
    account.verified = true;
    account.verification = null;
    expect(await within(mail).findByText('Vérifié', {}, { timeout: 40_000 })).toBeTruthy();
  }, 60_000);

  it('never shows a stored password, and wants it again to change the server', async () => {
    confirmed();
    const user = await open(CLAIRE, 'claire');
    const dialog = await edit(user, /Atelier/);
    const password = within(dialog).getByLabelText<HTMLInputElement>(/^Mot de passe/);
    expect(password.value).toBe('');
    const host = within(dialog).getByLabelText(/^Serveur IMAP/);
    await user.clear(host);
    await user.type(host, 'imap.ailleurs.test');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(
      await within(dialog).findByText('Ressaisissez le mot de passe pour changer la connexion.'),
    ).toBeTruthy();
    expect(personMock.calls.filter((c) => c.route === 'updateMail')).toEqual([]);
  });
});
