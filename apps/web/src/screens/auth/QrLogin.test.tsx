// The sign-in page: sign in with a phone that is already signed in (flow B of specs/api/auth.md#qr-sign-in).
import { screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetMockSession } from '../../mocks/authHandlers.ts';
import { qrMock } from '../../mocks/qrHandlers.ts';
import { renderApp } from '../../test/renderApp.tsx';

beforeEach(() => {
  resetMockSession('signedOut');
  qrMock.reset();
});
afterEach(() => localStorage.removeItem('plimail.mock.qr'));

async function openQr() {
  const user = userEvent.setup();
  const view = await renderApp('/login');
  await user.click(await screen.findByRole('button', { name: 'Se connecter avec le téléphone' }));
  await screen.findByRole('img', { name: 'Code QR de connexion' });
  return { user, ...view };
}

const payload = () => document.querySelector('[data-payload]')?.getAttribute('data-payload') ?? '';
const polls = () =>
  qrMock.sent.filter((s) => s.id === 'auth.qrLoginPoll').map((s) => s.body as { codeVerifier: string });

async function s256(verifier: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

describe('sign in with the phone: the code', () => {
  it('sends only the S256 challenge, polls with the verifier in the body, and never puts the verifier in the QR', async () => {
    await openQr();
    const create = qrMock.sent.find((s) => s.id === 'auth.qrLoginCreate')?.body as Record<string, string>;
    expect(Object.keys(create).sort()).toEqual(['codeChallenge', 'codeChallengeMethod']);
    expect(create.codeChallengeMethod).toBe('S256');

    await waitFor(() => expect(polls().length).toBeGreaterThan(0));
    const verifier = polls()[0]?.codeVerifier ?? '';
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await s256(verifier)).toBe(create.codeChallenge);

    // The QR is the server's payload: the request id, neither the verifier nor its challenge.
    expect(payload()).toBe(`https://mail.example.test/qr#login=${qrMock.login?.id}`);
    expect(payload()).not.toContain(verifier);
    expect(payload()).not.toContain(create.codeChallenge ?? '');
    expect(document.body.innerHTML).not.toContain(verifier);
  });

  it('asks to confirm on the phone once it scanned, then signs in when it approves', async () => {
    const { router } = await openQr();
    qrMock.scan();
    expect(
      await screen.findByRole('heading', { name: 'Confirmez sur votre téléphone' }, { timeout: 4000 }),
    ).toBeTruthy();
    expect(screen.queryByRole('img', { name: /Code QR/ })).toBeNull();
    qrMock.approveLogin();
    await waitFor(() => expect(router.state.location.pathname).toBe('/mail'), { timeout: 5000 });
  });

  it('says the sign-in was refused and makes a new code with a new verifier', async () => {
    const { user } = await openQr();
    await waitFor(() => expect(polls().length).toBeGreaterThan(0));
    const first = polls()[0]?.codeVerifier;
    qrMock.scan();
    qrMock.denyLogin();
    expect(await screen.findByRole('heading', { name: 'Connexion refusée' }, { timeout: 4000 })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Nouveau code' }));
    await screen.findByRole('img', { name: 'Code QR de connexion' });
    expect(qrMock.created).toBe(2);
    await waitFor(() => expect(polls().some((p) => p.codeVerifier !== first)).toBe(true));
    const latest = polls().at(-1)?.codeVerifier ?? '';
    expect(payload()).not.toContain(latest);
  });

  it('offers a new code when this one expires', async () => {
    // The clock stands still until the test moves it past the code's lifetime: a slow run cannot let the
    // code expire before the page shows it.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { user } = await openQr();
      await waitFor(() => expect(polls().length).toBeGreaterThan(0));
      vi.setSystemTime(Date.now() + (qrMock.loginTtl + 1) * 1000);
      expect(await screen.findByRole('heading', { name: 'Code expiré' }, { timeout: 4000 })).toBeTruthy();
      await user.click(screen.getByRole('button', { name: 'Nouveau code' }));
      expect(await screen.findByRole('img', { name: 'Code QR de connexion' })).toBeTruthy();
      expect(qrMock.created).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('goes back to the password form', async () => {
    const { user } = await openQr();
    await user.click(screen.getByRole('button', { name: 'Utiliser un mot de passe' }));
    expect(await screen.findByLabelText('Mot de passe')).toBeTruthy();
  });
});

describe('sign in with the phone: a server without the routes', () => {
  it('says "Bientôt disponible" in place of the link', async () => {
    localStorage.setItem('plimail.mock.qr', 'off');
    const user = userEvent.setup();
    await renderApp('/login');
    await user.click(await screen.findByRole('button', { name: 'Se connecter avec le téléphone' }));
    expect(await screen.findByText(/Bientôt disponible/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Se connecter avec le téléphone' })).toBeNull();
    expect(screen.getByLabelText('Mot de passe')).toBeTruthy();
  });
});
