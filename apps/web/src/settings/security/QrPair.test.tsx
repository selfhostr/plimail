// Réglages > Sécurité > Appareils: connect a phone with a QR code (flow A of specs/api/auth.md#qr-sign-in).
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { qrMock } from '../../mocks/qrHandlers.ts';
import { PASSWORD } from '../../mocks/settings/security.ts';
import { nestedDialog } from '../../test/dialogs.ts';
import { renderApp } from '../../test/renderApp.tsx';

beforeEach(() => qrMock.reset());
afterEach(() => localStorage.removeItem('plimail.mock.qr'));

async function open() {
  const user = userEvent.setup();
  await renderApp('/settings/security');
  await user.click(await screen.findByRole('button', { name: 'Connecter un téléphone' }));
  const ask = await screen.findByRole('dialog', { name: 'Confirmez votre mot de passe' });
  await user.type(within(ask).getByLabelText('Mot de passe'), PASSWORD);
  await user.click(within(ask).getByRole('button', { name: 'Afficher le code' }));
  const dialog = await screen.findByRole('dialog', { name: /Connecter un téléphone/ });
  return { user, dialog };
}

// The status comes back by long-poll (the mock holds it 1.5 s at most) when no /ws event says it first.
const SLOW = { timeout: 4000 };

const payload = () => document.querySelector('[data-payload]')?.getAttribute('data-payload') ?? null;

describe('connect a phone: the code', () => {
  it('shows the server code as a QR with a countdown', async () => {
    const { dialog } = await open();
    expect(
      await within(dialog).findByRole('img', { name: 'Code QR pour connecter un téléphone' }),
    ).toBeTruthy();
    expect(within(dialog).getByText(/^Expire dans \d+ s$/)).toBeTruthy();
    expect(payload()).toBe(`https://mail.example.test/qr#pair=${qrMock.pairing?.code}`);
  });

  it('makes a new code by itself when the first runs out, and cancels the old one', async () => {
    qrMock.pairTtl = 1;
    await open();
    const first = qrMock.pairing?.id;
    await waitFor(() => expect(qrMock.created).toBe(2), { timeout: 5000 });
    expect(qrMock.pairing?.id).not.toBe(first);
    await waitFor(() => expect(payload()).toBe(`https://mail.example.test/qr#pair=${qrMock.pairing?.code}`));
  });

  it('stops renewing after a few codes and offers a new one', async () => {
    qrMock.pairTtl = 1;
    const { user, dialog } = await open();
    expect(
      await within(dialog).findByText('Ce code n’est plus valable.', {}, { timeout: 12_000 }),
    ).toBeTruthy();
    // 1 + 4 renewals, not one more: the server allows 10 a quarter hour.
    expect(qrMock.created).toBe(5);
    qrMock.pairTtl = 60;
    await user.click(within(dialog).getByRole('button', { name: 'Nouveau code' }));
    expect(await within(dialog).findByRole('img', { name: /Code QR/ })).toBeTruthy();
    expect(qrMock.created).toBe(6);
  }, 20_000);

  it('cancels the open code when the dialog is closed', async () => {
    const { user, dialog } = await open();
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(qrMock.pairing?.status).toBe('denied'));
    expect(nestedDialog()).toBeNull();
  });
});

describe('connect a phone: the password', () => {
  it('asks for the current password first and sends it with the pairing request', async () => {
    await open();
    const sent = qrMock.sent.find((x) => x.id === 'auth.qrPairCreate');
    expect(sent?.body).toEqual({ currentPassword: PASSWORD });
  });

  it('says the password is wrong, keeps the box open and shows no code', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/security');
    await user.click(await screen.findByRole('button', { name: 'Connecter un téléphone' }));
    const ask = await screen.findByRole('dialog', { name: 'Confirmez votre mot de passe' });
    await user.type(within(ask).getByLabelText('Mot de passe'), 'faux');
    await user.click(within(ask).getByRole('button', { name: 'Afficher le code' }));
    expect(await within(ask).findByText('Le mot de passe est faux.')).toBeTruthy();
    expect(qrMock.pairing).toBeNull();
    expect(screen.queryByRole('img', { name: /Code QR/ })).toBeNull();
    // A right one then goes through from the same box.
    await user.clear(within(ask).getByLabelText('Mot de passe'));
    await user.type(within(ask).getByLabelText('Mot de passe'), PASSWORD);
    await user.click(within(ask).getByRole('button', { name: 'Afficher le code' }));
    expect(await screen.findByRole('img', { name: /Code QR/ })).toBeTruthy();
  });

  it('does not ask for the password again when a code is renewed', async () => {
    qrMock.pairTtl = 1;
    await open();
    await waitFor(() => expect(qrMock.created).toBe(2), { timeout: 5000 });
    const creates = qrMock.sent.filter((x) => x.id === 'auth.qrPairCreate');
    expect(creates[1]?.body).toEqual({});
  });
});

describe('connect a phone: the approval', () => {
  it('asks to approve the phone that scanned, then says it is connected', async () => {
    const { user, dialog } = await open();
    await within(dialog).findByRole('img', { name: /Code QR/ });
    qrMock.claim();
    expect(
      await within(dialog).findByRole('heading', { name: 'Approuver la connexion de iPhone de Noé ?' }, SLOW),
    ).toBeTruthy();
    expect(within(dialog).getByText('203.0.113.7')).toBeTruthy();
    expect(within(dialog).getByText('Lausanne, Suisse')).toBeTruthy();

    await user.click(within(dialog).getByRole('button', { name: 'Approuver' }));
    await waitFor(() => expect(qrMock.pairing?.status).toBe('approved'));
    expect(await within(dialog).findByText('Connexion en cours, un instant…', {}, SLOW)).toBeTruthy();

    qrMock.complete();
    expect(
      await within(dialog).findByRole('heading', { name: 'iPhone de Noé est connecté.' }, SLOW),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Terminé' }));
    expect(nestedDialog()).toBeNull();
  });

  it('refuses the phone when asked to, and offers a new code', async () => {
    const { user, dialog } = await open();
    await within(dialog).findByRole('img', { name: /Code QR/ });
    qrMock.claim({ name: 'Pixel', platform: 'android' });
    await user.click(await within(dialog).findByRole('button', { name: 'Refuser' }, SLOW));
    expect(await within(dialog).findByRole('heading', { name: 'Connexion refusée' }, SLOW)).toBeTruthy();
    expect(qrMock.pairing?.reason).toBe('denied');
    expect(within(dialog).getByRole('button', { name: 'Nouveau code' })).toBeTruthy();
  });

  it('warns that the code may have been seen when two phones scanned it', async () => {
    const { dialog } = await open();
    await within(dialog).findByRole('img', { name: /Code QR/ });
    if (qrMock.pairing) Object.assign(qrMock.pairing, { status: 'denied', reason: 'contested' });
    expect(await within(dialog).findByText(/scanné deux fois/, {}, SLOW)).toBeTruthy();
  });
});

describe('connect a phone: a server without the routes', () => {
  it('says "Bientôt disponible" on the button and opens nothing', async () => {
    localStorage.setItem('plimail.mock.qr', 'off');
    const user = userEvent.setup();
    await renderApp('/settings/security');
    await user.click(await screen.findByRole('button', { name: 'Connecter un téléphone' }));
    const ask = await screen.findByRole('dialog', { name: 'Confirmez votre mot de passe' });
    await user.type(within(ask).getByLabelText('Mot de passe'), PASSWORD);
    await user.click(within(ask).getByRole('button', { name: 'Afficher le code' }));
    const button = await screen.findByRole('button', { name: 'Bientôt disponible' });
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(nestedDialog()).toBeNull();
  });
});
