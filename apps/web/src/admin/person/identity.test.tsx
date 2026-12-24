// The confirmation asked by a sensitive write of the administration: the dialog comes over the one that asked, by
// password or by passkey, and the write then goes on. Cancelled, nothing is written.
import { screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { adminHandlers, adminMock, resetAdminMocks } from '../../mocks/admin.ts';
import { server } from '../../mocks/server.ts';
import { securityHandlers } from '../../mocks/settings/security.ts';
import { renderApp } from '../../test/renderApp.tsx';

vi.mock('../../screens/auth/passkey.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../screens/auth/passkey.ts')>()),
  passkeysSupported: () => true,
  getAssertion: async () => ({ id: 'mine' }),
}));

beforeEach(() => {
  resetAdminMocks();
  adminMock.askIdentity = true;
  adminMock.reauthSecret = 'motdepasse';
  server.use(...securityHandlers, ...adminHandlers);
});

const claire = () => adminMock.users.find((u) => u.username === 'claire');

async function promote() {
  const user = userEvent.setup();
  await renderApp('/settings/admin/users');
  await user.click(await screen.findByRole('button', { name: 'Actions pour claire' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Rendre administrateur' }));
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Rendre administrateur' }),
  );
  const d = await screen.findByRole('dialog', { name: 'Confirmer votre identité' });
  expect(claire()?.isAdmin).toBe(false);
  return { user, d };
}

it('goes on with the password', async () => {
  const { user, d } = await promote();
  await user.type(await within(d).findByLabelText('Mot de passe'), 'motdepasse');
  await user.click(within(d).getByRole('button', { name: 'Confirmer' }));
  expect(await screen.findByText('claire est administrateur.')).toBeTruthy();
  expect(claire()?.isAdmin).toBe(true);
});

it('goes on with a passkey', async () => {
  const { user, d } = await promote();
  await user.click(await within(d).findByRole('button', { name: 'Utiliser une clé d’accès' }));
  expect(await screen.findByText('claire est administrateur.')).toBeTruthy();
});

it('writes nothing when it is cancelled', async () => {
  const { user, d } = await promote();
  await user.click(within(d).getByRole('button', { name: 'Annuler' }));
  expect(await screen.findByText("Confirmez d'abord votre identité.")).toBeTruthy();
  expect(claire()?.isAdmin).toBe(false);
});

it('says before asking that a password changed an hour ago confirms nothing yet, with the hour, and offers the passkey', async () => {
  adminMock.newUntil = new Date(Date.now() + 40 * 60_000).toISOString();
  const { user, d } = await promote();
  expect(await within(d).findByText(/Votre mot de passe a été changé il y a moins d’une heure/)).toBeTruthy();
  expect(d.textContent).toMatch(/Possible à partir de \d{2}[:h ]\d{2}/);
  expect(d.textContent).toContain('Une clé d’accès enregistrée plus tôt le peut dès maintenant.');
  // No code is asked for, only to be refused.
  expect(within(d).queryByLabelText('Mot de passe')).toBeNull();
  expect((within(d).getByRole('button', { name: 'Confirmer' }) as HTMLButtonElement).disabled).toBe(true);
  await user.click(await within(d).findByRole('button', { name: 'Utiliser une clé d’accès' }));
  expect(await screen.findByText('claire est administrateur.')).toBeTruthy();
});

it('says the same for an authenticator added an hour ago', async () => {
  adminMock.reauth = 'totp';
  adminMock.newUntil = new Date(Date.now() + 20 * 60_000).toISOString();
  const { d } = await promote();
  expect(await within(d).findByText(/Votre application d’authentification a été ajoutée/)).toBeTruthy();
  expect(within(d).queryByLabelText('Code de double authentification')).toBeNull();
});
