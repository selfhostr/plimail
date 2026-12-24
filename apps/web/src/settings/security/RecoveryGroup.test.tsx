// The recovery address confirmed with a passkey, whose confirmation lasts five minutes: once it has run out, the
// password is asked again instead of leaving a window that can no longer be sent.
import { screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { server } from '../../mocks/server.ts';
import { PASSWORD, resetSecurityMocks, security, securityHandlers } from '../../mocks/settings/security.ts';
import { renderApp } from '../../test/renderApp.tsx';

vi.mock('../../screens/auth/passkey.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../screens/auth/passkey.ts')>()),
  passkeysSupported: () => true,
  getAssertion: async () => ({ id: 'mine' }),
}));

beforeEach(() => {
  resetSecurityMocks();
  security.recoveryEmail = 'ancienne@exemple.org';
  server.use(...securityHandlers);
});

it.each([
  ['Changer l’adresse', 'dialog', 'Envoyer le lien'],
  ['Retirer l’adresse', 'alertdialog', /^Retirer/],
] as const)('« %s » asks for the password once the passkey no longer counts', async (open, role, send) => {
  const user = userEvent.setup();
  await renderApp('/settings/security');
  await user.click(await screen.findByRole('button', { name: open }));
  const d = await screen.findByRole(role);
  if (role === 'dialog') await user.type(within(d).getByLabelText('Adresse e-mail'), 'nouvelle@exemple.org');
  await user.click(await within(d).findByRole('button', { name: 'Utiliser une clé d’accès' }));
  await vi.waitFor(() => expect(within(d).queryByLabelText('Mot de passe')).toBeNull());
  security.confirmed = false;
  await user.click(within(d).getByRole('button', { name: send }));
  await user.type(await within(d).findByLabelText('Mot de passe'), PASSWORD);
  await user.click(within(d).getByRole('button', { name: send }));
  await vi.waitFor(() =>
    expect(role === 'dialog' ? security.pendingEmail : security.recoveryEmail).toBe(
      role === 'dialog' ? 'nouvelle@exemple.org' : null,
    ),
  );
});
