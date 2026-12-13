// The Google and Microsoft sign-in page. The server is the mock (msw): no provider is ever contacted.
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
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
  await renderApp('/settings/admin/oauth');
  await screen.findByRole('heading', { level: 1, name: 'Google et Microsoft' });
  await screen.findByRole('form', { name: 'Google' });
  // Read again at each use: a save or a removal remounts the form with what the server now holds.
  const form = (name: string) => within(screen.getByRole('form', { name }));
  return {
    user,
    get google() {
      return form('Google');
    },
    get microsoft() {
      return form('Microsoft');
    },
  };
}

describe('admin: Google and Microsoft sign-in', () => {
  it('shows both providers as not configured, with the redirect URI to register', async () => {
    const ui = await open();
    expect(screen.getAllByText('Non configuré')).toHaveLength(2);
    expect(ui.google.getByText('https://mail.example.org/oauth/google/callback')).toBeTruthy();
    expect(ui.microsoft.getByText('https://mail.example.org/oauth/microsoft/callback')).toBeTruthy();
    expect(ui.microsoft.getByLabelText('Tenant')).toHaveProperty('value', 'common');
  });

  it('asks Google for its secret before saving', async () => {
    const ui = await open();
    const { user } = ui;
    await user.type(ui.google.getByLabelText('ID client'), 'g.apps.googleusercontent.com');
    await user.click(ui.google.getByRole('button', { name: 'Enregistrer' }));
    expect(await ui.google.findByText('Google demande le code secret du client.')).toBeTruthy();
    expect(adminMock.oauthBodies).toHaveLength(0);
  });

  it('saves a client, then never shows the secret again and keeps it unless replaced', async () => {
    const ui = await open();
    const { user } = ui;
    await user.type(ui.google.getByLabelText('ID client'), 'g.apps.googleusercontent.com');
    await user.type(ui.google.getByLabelText('Code secret du client'), 'GOCSPX-secret');
    await user.click(ui.google.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('Code secret enregistré')).toBeTruthy();
    expect(adminMock.oauthBodies).toEqual([
      {
        provider: 'google',
        body: { clientId: 'g.apps.googleusercontent.com', clientSecret: 'GOCSPX-secret' },
      },
    ]);
    expect(ui.google.queryByLabelText('Code secret du client')).toBeNull();
    expect(document.body.textContent).not.toContain('GOCSPX-secret');
    expect(await screen.findByText('Configuré')).toBeTruthy();
    expect(await screen.findByText(/sans redémarrage/)).toBeTruthy();

    // Saved again without replacing: no secret leaves the browser, the stored one is kept.
    await user.click(ui.google.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(adminMock.oauthBodies).toHaveLength(2));
    expect(adminMock.oauthBodies[1]?.body).toEqual({ clientId: 'g.apps.googleusercontent.com' });

    await user.click(ui.google.getByRole('button', { name: 'Remplacer' }));
    await user.type(ui.google.getByLabelText('Code secret du client'), 'GOCSPX-new');
    await user.click(ui.google.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(adminMock.oauthBodies).toHaveLength(3));
    expect(adminMock.oauthBodies[2]?.body).toMatchObject({ clientSecret: 'GOCSPX-new' });
  });

  it('saves Microsoft with its tenant, and refuses one that is not a name', async () => {
    const ui = await open();
    const { user } = ui;
    await user.type(ui.microsoft.getByLabelText('ID client'), '0d3c1a2b-ms');
    await user.clear(ui.microsoft.getByLabelText('Tenant'));
    await user.type(ui.microsoft.getByLabelText('Tenant'), 'not a tenant');
    await user.click(ui.microsoft.getByRole('button', { name: 'Enregistrer' }));
    expect(
      await ui.microsoft.findByText("Un ID d'annuaire, un domaine, common ou organizations."),
    ).toBeTruthy();
    expect(adminMock.oauthBodies).toHaveLength(0);
    await user.clear(ui.microsoft.getByLabelText('Tenant'));
    await user.type(ui.microsoft.getByLabelText('Tenant'), 'contoso.onmicrosoft.com');
    await user.click(ui.microsoft.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(adminMock.oauthBodies).toHaveLength(1));
    expect(adminMock.oauthBodies[0]).toEqual({
      provider: 'microsoft',
      body: { clientId: '0d3c1a2b-ms', tenantId: 'contoso.onmicrosoft.com' },
    });
  });

  it('removes a saved client after a confirmation', async () => {
    adminMock.oauth.google = { clientId: 'saved', secret: 's', tenantId: 'common' };
    const ui = await open();
    const { user } = ui;
    await user.click(ui.google.getByRole('button', { name: 'Supprimer' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Supprimer le client Google ?' });
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(adminMock.oauth.google).toBeNull());
    expect(await screen.findByText('Client supprimé.')).toBeTruthy();
  });

  it('lists the scopes the sign-in asks for in the guide', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: /Créer l'app chez Microsoft/ }));
    expect(screen.getByText(/IMAP\.AccessAsUser\.All .*SMTP\.Send offline_access/)).toBeTruthy();
    expect(screen.getByText(/Microsoft Graph › Autorisations déléguées/)).toBeTruthy();
  });
});
