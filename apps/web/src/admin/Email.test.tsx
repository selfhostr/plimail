// The system email page. The server is the mock (msw): no SMTP server is ever contacted, so nothing is sent.

import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminHandlers, adminMock, resetAdminMocks } from '../mocks/admin.ts';
import { server } from '../mocks/server.ts';
import { renderApp } from '../test/renderApp.tsx';

beforeEach(() => {
  resetAdminMocks();
  server.use(...adminHandlers);
});

async function open() {
  const user = userEvent.setup();
  await renderApp('/settings/admin/email');
  await screen.findByRole('heading', { level: 1, name: 'Mails automatiques' });
  await screen.findByRole('form', { name: 'Compte d’envoi' });
  return user;
}

const stored = {
  host: 'smtp.example.org',
  port: 587,
  tls: 'STARTTLS',
  user: 'plimail@example.org',
  pass: '••••••••',
  fromName: 'Plimail',
  fromEmail: 'plimail@example.org',
};

describe('admin: system email', () => {
  it('says nothing is configured and offers no test until it is', async () => {
    await open();
    expect(screen.getByText(/réinitialisations de mot de passe ne partent pas/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Tester' })).toBeNull();
  });

  it('asks for the server and the user before saving', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findAllByText('Obligatoire.')).toHaveLength(2);
    expect(adminMock.systemEmailBodies).toHaveLength(0);
  });

  it('saves the settings, and a port that is not a number is refused', async () => {
    const user = await open();
    await user.type(screen.getByLabelText('Serveur SMTP', { selector: 'input' }), 'smtp.example.org');
    await user.type(screen.getByLabelText("Nom d'utilisateur"), 'plimail@example.org');
    await user.type(screen.getByLabelText('Mot de passe'), 's3cret-pass');
    await user.clear(screen.getByLabelText('Port'));
    await user.type(screen.getByLabelText('Port'), 'abc');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('Un port de 1 à 65535.')).toBeTruthy();
    expect(adminMock.systemEmailBodies).toHaveLength(0);
    await user.clear(screen.getByLabelText('Port'));
    await user.type(screen.getByLabelText('Port'), '465');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('Réglages enregistrés.')).toBeTruthy();
    expect(adminMock.systemEmailBodies[0]).toMatchObject({
      host: 'smtp.example.org',
      port: 465,
      user: 'plimail@example.org',
      pass: 's3cret-pass',
    });
    expect(await screen.findByRole('button', { name: 'Tester' })).toBeTruthy();
  });

  it('keeps the stored password when the field is left empty', async () => {
    adminMock.systemEmail = { ...stored };
    const user = await open();
    expect(screen.getByLabelText('Mot de passe', { selector: 'input' })).toHaveProperty('value', '');
    expect(screen.getByText('Enregistré')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await screen.findByText('Réglages enregistrés.');
    expect('pass' in (adminMock.systemEmailBodies[0] ?? {})).toBe(false);
  });

  it('asks for the password again when the server changes', async () => {
    adminMock.systemEmail = { ...stored };
    const user = await open();
    const host = screen.getByLabelText('Serveur SMTP', { selector: 'input' });
    await user.clear(host);
    await user.type(host, 'smtp.elsewhere.example');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText(/^Saisissez de nouveau le mot de passe/)).toBeTruthy();
    expect(adminMock.systemEmail?.host).toBe(stored.host);
  });

  it('tests the connection and says no mail was sent, or why it failed', async () => {
    adminMock.systemEmail = { ...stored };
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Tester' }));
    expect(await screen.findByText(/Connexion au serveur SMTP réussie/)).toBeTruthy();
    expect(adminMock.systemEmailTests).toBe(1);
    adminMock.systemEmailTestError = 'Invalid login: 535 Authentication failed';
    await user.click(screen.getByRole('button', { name: 'Tester' }));
    expect(
      await screen.findByText(
        /Le test a échoué : Le serveur a refusé le nom d’utilisateur ou le mot de passe\./,
      ),
    ).toBeTruthy();
  });

  const NO_TLS = 'Error upgrading connection with STARTTLS: 502 5.5.1 not implemented';

  it('says in plain words that a server without encryption sends nothing, and the two ways out', async () => {
    adminMock.systemEmail = { ...stored };
    adminMock.systemEmailTestError = NO_TLS;
    const user = await open();
    expect(screen.getByText('Actif')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Tester' }));
    const said = await screen.findByText(/Le test a échoué : ce serveur n’offre pas la connexion chiffrée/);
    expect(said.textContent).toContain('donc rien n’est envoyé.');
    expect(said.textContent).toContain('Choisissez un serveur qui chiffre (port 587 ou 465)');
    expect(said.textContent).toContain('« Accepter les serveurs de mail sans chiffrement »');
    expect(said.textContent).not.toContain('502');
    // The state follows: not « Actif » while the last try failed.
    expect(screen.queryByText('Actif')).toBeNull();
    expect(screen.getByText('En échec')).toBeTruthy();
    // It works again: the state does too.
    adminMock.systemEmailTestError = null;
    await user.click(screen.getByRole('button', { name: 'Tester' }));
    expect(await screen.findByText(/Connexion au serveur SMTP réussie/)).toBeTruthy();
    expect(screen.getByText('Actif')).toBeTruthy();
  });

  it('does not say Actif on opening when the server remembers a send that failed', async () => {
    adminMock.systemEmail = { ...stored };
    adminMock.systemEmailFailure = { at: '2026-12-24T13:00:00.000Z', message: NO_TLS };
    await open();
    expect(await screen.findByText('En échec')).toBeTruthy();
    expect(screen.queryByText('Actif')).toBeNull();
    expect(
      (await screen.findByText(/Le dernier envoi a échoué : ce serveur n’offre pas/)).textContent,
    ).toContain('Accepter les serveurs de mail sans chiffrement');
  });

  it('names the switch when the server is on the local network, and asks who is there before turning it on', async () => {
    server.use(
      http.post('*/api/admin/system-email', () =>
        HttpResponse.json({ error: 'Host cannot be a private or reserved IP address' }, { status: 400 }),
      ),
    );
    adminMock.askIdentity = true;
    const user = await open();
    await user.type(screen.getByLabelText('Serveur SMTP', { selector: 'input' }), '192.168.1.20');
    await user.type(screen.getByLabelText("Nom d'utilisateur"), 'plimail');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText(/^Ce serveur est sur un réseau local/)).toBeTruthy();
    await user.click(screen.getByRole('switch', { name: 'Autoriser les serveurs du réseau local' }));
    const d = await screen.findByRole('dialog', { name: 'Confirmer votre identité' });
    expect(adminMock.settings.allow_private_hosts).toBeUndefined();
    await user.type(await within(d).findByLabelText('Mot de passe'), adminMock.reauthSecret);
    await user.click(within(d).getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(adminMock.settings.allow_private_hosts).toBe('true'));
  });

  it('accepts mail servers without encryption, or not', async () => {
    const user = await open();
    await user.click(
      await screen.findByRole('switch', { name: 'Accepter les serveurs de mail sans chiffrement' }),
    );
    await waitFor(() => expect(adminMock.settings.allow_insecure_tls).toBe('true'));
    expect(screen.getByText(/chaque compte doit aussi l’accepter/)).toBeTruthy();
  });

  it('deletes the configuration only after a confirmation', async () => {
    adminMock.systemEmail = { ...stored };
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Supprimer la configuration' }));
    const d = await screen.findByRole('alertdialog');
    await user.click(within(d).getByRole('button', { name: 'Annuler' }));
    expect(adminMock.systemEmail).not.toBeNull();
    await user.click(screen.getByRole('button', { name: 'Supprimer la configuration' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Supprimer' }),
    );
    await waitFor(() => expect(adminMock.systemEmail).toBeNull());
    expect(await screen.findByText(/réinitialisations de mot de passe ne partent pas/)).toBeTruthy();
  });
});
