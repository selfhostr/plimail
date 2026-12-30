import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { Dialog, Modal, ModalOverlay } from 'react-aria-components';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { unfinishedLock } from '../../app/unfinished.ts';
import { resetMockSession } from '../../mocks/authHandlers.ts';
import * as fx from '../../mocks/fixtures.ts';
import { mock } from '../../mocks/handlers.ts';
import { server } from '../../mocks/server.ts';
import { INLINE_CACHE } from '../../offline/inlineImages.ts';
import { memoryStore, setOfflineStore } from '../../offline/store.ts';
import { renderApp } from '../../test/renderApp.tsx';

beforeEach(() => resetMockSession());

const user = () => userEvent.setup();
const heading = (name: string | RegExp) => screen.findByRole('heading', { level: 1, name });

async function signIn(username: string, password = 'correct horse') {
  const u = user();
  await u.type(await screen.findByLabelText("Nom d'utilisateur"), username);
  await u.type(screen.getByLabelText('Mot de passe'), password);
  await u.click(screen.getByRole('button', { name: 'Se connecter' }));
  return u;
}

/** The account's folder toggle: the sync-status dot sits beside it with a name that starts the same. */
/** A way out of the lock screen: its link, then the question it asks. */
async function signOutFromLock(link = 'Se déconnecter') {
  await user().click(await screen.findByRole('button', { name: link }));
  const question = await screen.findByRole('alertdialog');
  await user().click(within(question).getByRole('button', { name: 'Se déconnecter' }));
}

async function findAccountRow() {
  const rows = await screen.findAllByRole('button', { name: /^Gmail/ });
  const row = rows.find((b) => b.hasAttribute('aria-expanded'));
  if (!row) throw new Error('no account row');
  return row;
}

/** The error of the form. Its region is on the page before the words are: an empty one is not an answer yet. */
async function alertText() {
  return waitFor(() => {
    const text = screen.getByRole('alert').textContent;
    if (!text) throw new Error('the alert is still empty');
    return text;
  });
}

describe('sign-in page', () => {
  it('opens on any page of the app without a session, and comes back to that page after signing in', async () => {
    resetMockSession('signedOut');
    const { router } = await renderApp('/tasks?list=today');
    await heading('Connexion');
    expect(router.state.location.pathname).toBe('/login');
    expect(router.state.location.search).toEqual({ redirect: '/tasks?list=today' });
    // Opening the app signed out is not an expiry: no notice.
    expect(screen.queryByRole('status')).toBeNull();

    await signIn('noe');
    await waitFor(() => expect(router.state.location.href).toBe('/tasks?list=today'));
  });

  it('says a wrong password plainly, empties the password, keeps the name and stays on the page', async () => {
    const { router } = await renderApp('/login');
    await signIn('noe', 'wrong');
    expect(await alertText()).toBe("Nom d'utilisateur ou mot de passe incorrect.");
    expect((screen.getByLabelText('Mot de passe') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText("Nom d'utilisateur") as HTMLInputElement).value).toBe('noe');
    expect(screen.getByLabelText('Mot de passe').getAttribute('aria-invalid')).toBe('true');
    expect(router.state.location.pathname).toBe('/login');
  });

  it('says when the server blocks sign-in after too many attempts', async () => {
    await renderApp('/login');
    await signIn('lent');
    expect(await alertText()).toMatch(/^Trop d'essais/);
  });

  it('never puts what was typed in the address bar', async () => {
    const { router, container } = await renderApp('/login');
    expect(container.querySelector('form')?.getAttribute('method')).toBe('post');
    await signIn('noe', 'wrong');
    await screen.findByRole('alert');
    expect(router.state.location.href).not.toMatch(/noe|wrong/);
  });

  it('asks for the authenticator code, refuses a wrong one, then signs in', async () => {
    const { router } = await renderApp('/login?redirect=%2Fcalendar');
    const u = await signIn('totp');
    await heading('Vérification en deux étapes');
    expect(screen.getByLabelText('Code').getAttribute('autocomplete')).toBe('one-time-code');
    expect(screen.getByRole('checkbox', { name: 'Se souvenir de cet appareil' })).toBeTruthy();

    await u.type(screen.getByLabelText('Code'), '000000');
    await u.click(screen.getByRole('button', { name: 'Vérifier' }));
    expect(await alertText()).toMatch(/^Code incorrect/);

    await u.type(screen.getByLabelText('Code'), '123 456');
    await u.click(screen.getByRole('button', { name: 'Vérifier' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/calendar'));
  });

  it('goes back to the password when the pending sign-in has timed out', async () => {
    server.use(
      mock('auth.totpChallenge', () => ({ error: 'Authentication timed out. Please log in again.' }), 400),
    );
    await renderApp('/login');
    const u = await signIn('totp');
    await heading('Vérification en deux étapes');
    await u.type(screen.getByLabelText('Code'), '123456');
    await u.click(screen.getByRole('button', { name: 'Vérifier' }));
    await heading('Connexion');
    expect(screen.getByRole('alert').textContent).toBe('Le délai est dépassé. Reconnectez-vous.');
  });

  it('takes an e-mailed code and can send a new one', async () => {
    const { router } = await renderApp('/login');
    const u = await signIn('email');
    expect(
      await screen.findByText("Un code à 6 chiffres vient d'être envoyé à n**e@example.com."),
    ).toBeTruthy();
    await u.click(screen.getByRole('button', { name: 'Renvoyer le code' }));
    expect(await screen.findByText('Nouveau code envoyé à n**e@example.com.')).toBeTruthy();
    await u.type(screen.getByLabelText('Code'), '123456');
    await u.click(screen.getByRole('button', { name: 'Vérifier' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/mail'));
  });

  it('sets up the authenticator when the server requires one', async () => {
    const { router } = await renderApp('/login');
    const u = await signIn('enroll');
    await heading('Activez la vérification en deux étapes');
    expect(await screen.findByRole('img', { name: /Code QR/ })).toBeTruthy();
    expect(screen.getByText('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP')).toBeTruthy();
    await u.type(screen.getByLabelText('Code'), '123456');
    await u.click(screen.getByRole('button', { name: 'Activer et se connecter' }));
    // Forced enrollment: the recovery codes are shown once before the app opens.
    await heading('Vos codes de secours');
    expect(
      within(screen.getByRole('list', { name: 'Codes de secours' })).getAllByRole('listitem'),
    ).toHaveLength(2);
    expect(router.state.location.pathname).toBe('/login');
    await u.click(screen.getByRole('button', { name: "J'ai noté mes codes" }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/mail'));
  });

  it('never sends the user to another site after sign-in', async () => {
    const { router } = await renderApp('/login?redirect=%2F%2Fevil.example%2Fmail');
    await signIn('noe');
    await waitFor(() => expect(router.state.location.href).toBe('/mail'));
  });

  it('shows the register link only while registration is open', async () => {
    await renderApp('/login');
    expect(await screen.findByRole('link', { name: 'Créer un compte' })).toBeTruthy();
  });

  it('shows no register link when the server takes no new account', async () => {
    server.use(mock('auth.registrationStatus', () => ({ open: false, internalAuthDisabled: false })));
    await renderApp('/login');
    expect(await screen.findByRole('link', { name: 'Mot de passe oublié ?' })).toBeTruthy();
    // Time for the server's answer to be drawn.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.queryByRole('link', { name: 'Créer un compte' })).toBeNull();
  });

  it('shows the password and hides it again, without losing it', async () => {
    await renderApp('/login');
    const u = user();
    const field = (await screen.findByLabelText('Mot de passe')) as HTMLInputElement;
    await u.type(field, 'secret');
    expect(field.type).toBe('password');
    await u.click(screen.getByRole('button', { name: 'Afficher le mot de passe' }));
    expect(field.type).toBe('text');
    expect(field.value).toBe('secret');
    await u.click(screen.getByRole('button', { name: 'Masquer le mot de passe' }));
    expect(field.type).toBe('password');
  });

  it('has no field when passwords are off, and still says why the phone sign-in failed', async () => {
    server.use(
      mock('auth.registrationStatus', () => ({ open: true, internalAuthDisabled: true })),
      mock('auth.qrLoginCreate', () => ({ error: 'nope' }), 500),
    );
    await renderApp('/login');
    expect(
      await screen.findByText('La connexion par mot de passe est désactivée sur ce serveur.'),
    ).toBeTruthy();
    expect(screen.queryByLabelText('Mot de passe')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Mot de passe oublié ?' })).toBeNull();
    await user().click(screen.getByRole('button', { name: 'Connexion par téléphone' }));
    expect(await alertText()).toBeTruthy();
  });

  it('follows the computer while signed out, and opens in the theme of whoever signs in', async () => {
    resetMockSession('signedOut');
    localStorage.setItem('plimail.theme', 'light');
    server.use(mock('auth.getPreferences', () => ({ ...fx.preferences, theme: 'selfhostr' })));
    const { router } = await renderApp('/mail');
    await heading('Connexion');
    const root = document.documentElement;
    expect(root.dataset.theme).toBe('system');
    const seen: (string | undefined)[] = [];
    const watch = new MutationObserver(() => seen.push(root.dataset.theme));
    watch.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    await signIn('noe');
    await waitFor(() => expect(router.state.location.pathname).toBe('/mail'));
    await waitFor(() => expect(root.dataset.theme).toBe('dark'));
    await screen.findByRole('navigation', { name: 'Boîtes aux lettres' });
    watch.disconnect();
    // Never the light one left by the person before.
    expect(seen).not.toContain('light');
  });
});

describe('a session that expires or locks while the app is open', () => {
  it('a 401 from any call goes to sign-in with a notice, then back to the same page', async () => {
    server.use(
      mock(
        'accounts.list',
        () => {
          resetMockSession('signedOut');
          return { error: 'Not authenticated' };
        },
        401,
      ),
    );
    const page = `/mail/${fx.accounts[0]?.id}/INBOX`;
    const { router } = await renderApp(page);
    await heading('Connexion');
    expect(screen.getByRole('status').textContent).toMatch(/Votre session a expiré/);
    expect(router.state.location.search).toEqual({ redirect: page, notice: 'expired' });

    server.resetHandlers();
    await signIn('noe');
    await waitFor(() => expect(router.state.location.pathname).toBe(page));
  });

  it('a 423 from any call shows the lock screen; a wrong PIN is said, the right one gives the app back', async () => {
    const { router } = await renderApp('/mail');
    const gmail = await findAccountRow();
    // The server locks the session (another tab, the auto-lock): from then on `auth.me` says so too, but
    // nothing here asks it again. Only the 423 of the next call can show the lock.
    server.use(
      mock(
        'mail.listFolders',
        () => {
          resetMockSession('locked');
          return { error: 'Locked', locked: true };
        },
        423,
      ),
    );
    await user().click(gmail);
    await heading('Session verrouillée');
    expect(screen.getByText('Session verrouillée')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/mail');

    server.resetHandlers();
    const u = user();
    // A wrong PIN of six digits is sent by itself: no button. The boxes empty and say how many tries remain.
    await u.type(screen.getByLabelText('Code PIN'), '000000');
    expect(await alertText()).toBe('Code incorrect. Encore 4 essais, puis la session se ferme.');
    expect(screen.queryByRole('button', { name: 'Déverrouiller' })).toBeNull();
    expect((screen.getByLabelText('Code PIN') as HTMLInputElement).value).toBe('');

    await u.type(screen.getByLabelText('Code PIN'), '1234');
    await u.type(screen.getByLabelText('Code PIN'), '56');
    await screen.findByText(/Encore 3 essais/);
    await u.type(screen.getByLabelText('Code PIN'), '999999');
    await screen.findByText(/Encore 2 essais/);
    await u.type(screen.getByLabelText('Code PIN'), '999999');
    expect(await alertText()).toMatch(/Encore 1 essai, puis/);

    // A PIN shorter than six digits is sent with Enter.
    await u.type(screen.getByLabelText('Code PIN'), '1234{Enter}');
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Session verrouillée' })).toBeNull());
    // The app comes back as it was: the account opened behind the lock is still open.
    const nav = await screen.findByRole('navigation', { name: 'Boîtes aux lettres' });
    expect(nav.closest('[hidden]')).toBeNull();
    expect((await findAccountRow()).getAttribute('aria-expanded')).toBe('true');
  });

  it('a session locked at start shows only the lock screen; signing out goes to sign-in', async () => {
    resetMockSession('locked');
    const { router } = await renderApp('/mail');
    await heading('Session verrouillée');
    expect(screen.queryByRole('navigation', { name: 'Boîtes aux lettres' })).toBeNull();
    await signOutFromLock();
    await heading('Connexion');
    expect(router.state.location.search).toEqual({ notice: 'signedOut' });
  });

  it('signing out leaves no private data in the browser: stored mail, the queue, the user and the saved images', async () => {
    resetMockSession('locked');
    const kv = memoryStore();
    setOfflineStore(kv);
    await kv.put('queries', 'k', { userId: 'u' });
    await kv.put('renders', 'm:dark', { html: '<img src="/api/mail/inline/ab12?s=x">' });
    await kv.put('queue', 'q', { messageId: 'm' });
    localStorage.setItem('plimail-offline-user', 'u');
    const entries = new Map([['https://x/api/mail/inline/ab12', new Response('x')]]);
    const names = new Set([INLINE_CACHE]);
    vi.stubGlobal('caches', {
      open: async () => ({ keys: async () => [...entries.keys()].map((url) => ({ url })) }),
      delete: async (n: string) => names.delete(n),
    });
    await renderApp('/mail');
    await heading('Session verrouillée');
    await signOutFromLock();
    await heading('Connexion');
    await waitFor(() => expect(names.has(INLINE_CACHE)).toBe(false));
    for (const store of ['queries', 'renders', 'queue'] as const) expect(await kv.keys(store)).toEqual([]);
    expect(localStorage.getItem('plimail-offline-user')).toBeNull();
    vi.unstubAllGlobals();
  });

  it('a sign-out the server did not hear says so, shows nothing else, even after a reload, and is finished later', async () => {
    resetMockSession('locked');
    let reached = 0;
    let network = false;
    server.use(
      http.post('*/api/auth/logout', () => {
        if (!network) return HttpResponse.error();
        reached += 1;
        resetMockSession('signedOut');
        return HttpResponse.json({ ok: true, endSessionUrl: null });
      }),
    );
    const first = await renderApp('/mail');
    await signOutFromLock();
    await heading('Déconnexion en attente');
    expect(screen.queryByText('Vous êtes déconnecté.')).toBeNull();
    first.unmount();
    // The server would still open the app: the session is alive.
    resetMockSession('signedIn');
    for (const path of ['/mail', '/login']) {
      const again = await renderApp(path);
      await heading('Déconnexion en attente');
      expect(screen.queryByRole('navigation', { name: 'Boîtes aux lettres' })).toBeNull();
      expect(screen.queryByLabelText('Mot de passe')).toBeNull();
      again.unmount();
    }
    const { router } = await renderApp('/mail');
    await heading('Déconnexion en attente');
    network = true;
    window.dispatchEvent(new Event('online'));
    await heading('Connexion');
    expect(reached).toBe(1);
    expect(router.state.location.search).toEqual({ notice: 'signedOut' });
  });

  it('a lock the server did not hear holds at once and after a reload, and is sent when the network is back', async () => {
    let locked = 0;
    let network = false;
    server.use(
      http.post('*/api/auth/lock', () => {
        if (!network) return HttpResponse.error();
        locked += 1;
        resetMockSession('locked');
        return HttpResponse.json({ ok: true });
      }),
    );
    const first = await renderApp('/mail');
    const nav = await screen.findByRole('navigation', { name: 'Boîtes aux lettres' });
    act(() => unfinishedLock.set('1'));
    await heading('Session verrouillée');
    expect(nav.closest('[hidden]')).not.toBeNull();
    first.unmount();
    await renderApp('/mail');
    await heading('Session verrouillée');
    expect(screen.queryByRole('navigation', { name: 'Boîtes aux lettres' })).toBeNull();
    network = true;
    window.dispatchEvent(new Event('online'));
    await waitFor(() => expect(locked).toBe(1));
    await waitFor(() => expect(unfinishedLock.get()).toBeNull());
    expect(screen.getByRole('heading', { name: 'Session verrouillée' })).toBeTruthy();
    await user().type(screen.getByLabelText('Code PIN'), '1234{Enter}');
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Session verrouillée' })).toBeNull());
  });

  it('the fifth wrong PIN signs out and says why', async () => {
    resetMockSession('locked');
    server.use(mock('auth.unlock', () => ({ error: 'Too many attempts', signedOut: true }), 401));
    const { router } = await renderApp('/mail');
    const u = user();
    await u.type(await screen.findByLabelText('Code PIN'), '999999');
    await heading('Connexion');
    expect(screen.getByRole('status').textContent).toMatch(/Trop de codes PIN faux/);
    expect(router.state.location.search).toEqual({ notice: 'lockedOut', redirect: '/mail' });
  });
});

describe('the lock screen', () => {
  it('asks for six boxes in one password field and unlocks on the sixth digit', async () => {
    resetMockSession('locked');
    await renderApp('/mail');
    const input = (await screen.findByLabelText('Code PIN')) as HTMLInputElement;
    expect(input.type).toBe('password');
    expect(input.inputMode).toBe('numeric');
    expect(input.maxLength).toBe(6);
    const u = user();
    await u.type(input, '12345');
    // Five digits are not sent: the screen is still there and says nothing is wrong.
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Session verrouillée' })).toBeTruthy();
    // Only the lock and the boxes: no name, no visible PIN label, no help line.
    expect(screen.queryByText('Noé')).toBeNull();
    expect(screen.queryByText('Code PIN')).toBeNull();
    expect(screen.queryByText(/chiffre/)).toBeNull();
    await u.type(input, '6');
    // 123456 is not the PIN of the mock (1234): the sixth digit was sent and refused.
    expect(await alertText()).toMatch(/Code incorrect\. Encore 4 essais/);
  });

  it('draws as many boxes as the PIN has digits and unlocks on the last one, without Enter', async () => {
    resetMockSession('locked');
    const sent: unknown[] = [];
    server.use(
      mock('auth.me', () => ({ user: { ...fx.me, hasLockPin: true, lockPinLength: 4, locked: true } })),
    );
    server.events.on('request:start', async ({ request }) => {
      if (request.url.endsWith('/api/auth/unlock')) sent.push(await request.clone().json());
    });
    await renderApp('/mail');
    const input = (await screen.findByLabelText('Code PIN')) as HTMLInputElement;
    expect(input.maxLength).toBe(4);
    expect(input.closest('label')?.querySelectorAll('[aria-hidden="true"] > span').length).toBe(4);
    const u = user();
    await u.type(input, '123');
    expect(sent).toEqual([]);
    await u.type(input, '4');
    await waitFor(() => expect(sent).toEqual([{ pin: '1234' }]));
  });

  it('comes over an open window, which is not drawn any more and does not keep the keyboard', async () => {
    const { queryClient } = await renderApp('/mail');
    const u = user();
    const box = document.createElement('div');
    document.body.append(box);
    const win = render(
      <ModalOverlay isOpen>
        <Modal>
          <Dialog aria-label="Pièce jointe">
            <button type="button">Télécharger</button>
          </Dialog>
        </Modal>
      </ModalOverlay>,
      { container: box },
    );
    const opened = await screen.findByRole('dialog', { name: 'Pièce jointe' });
    const button = within(opened).getByRole('button', { name: 'Télécharger' });
    act(() => button.focus());
    act(() => {
      queryClient.setQueryData(['auth.me'], {
        user: { ...fx.me, hasLockPin: true, lockPinLength: 4, locked: true },
      });
    });
    const input = (await screen.findByLabelText('Code PIN')) as HTMLInputElement;
    // Gate.module.css draws nothing of <body> but the element the lock is in.
    expect(document.documentElement.hasAttribute('data-locked')).toBe(true);
    const top = (e: Element) => [...document.body.children].find((c) => c.contains(e));
    expect(top(input)).not.toBe(top(opened));
    expect(top(input)?.closest('[inert], [aria-hidden="true"]')).toBeNull();
    await u.click(input);
    await u.type(input, '12');
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('12');
    // The window takes the keyboard for itself as soon as the lock goes, before it is given back.
    let took = false;
    const unlocked = new MutationObserver(() => {
      if (document.documentElement.hasAttribute('data-locked')) return;
      unlocked.disconnect();
      opened.focus();
      took = document.activeElement === opened;
    });
    unlocked.observe(document.documentElement, { attributeFilter: ['data-locked'] });
    act(() => {
      queryClient.setQueryData(['auth.me'], { user: { ...fx.me, hasLockPin: true, locked: false } });
    });
    await waitFor(() => expect(took).toBe(true));
    // The keyboard is back where it was.
    await waitFor(() => expect(document.activeElement).toBe(button));
    win.unmount();
    box.remove();
  });

  it('says only that the code is wrong when the server gives no count', async () => {
    resetMockSession('locked');
    server.use(mock('auth.unlock', () => ({ error: 'Incorrect PIN' }), 401));
    await renderApp('/mail');
    await user().type(await screen.findByLabelText('Code PIN'), '123456');
    expect(await alertText()).toBe('Code incorrect.');
  });

  it.each([
    ['Se déconnecter', 'Se déconnecter ?'],
    ['Code oublié ?', 'Se déconnecter pour changer de code ?'],
  ])('"%s" asks first; « Annuler » and Escape give the PIN field back', async (link, title) => {
    resetMockSession('locked');
    let signedOut = 0;
    server.use(
      http.post('*/api/auth/logout', () => {
        signedOut += 1;
        return HttpResponse.json({ ok: true, endSessionUrl: null });
      }),
    );
    await renderApp('/mail');
    const u = user();
    const field = () => screen.getByLabelText('Code PIN');
    await u.click(await screen.findByRole('button', { name: link }));
    const question = screen.getByRole('alertdialog', { name: title });
    const cancel = within(question).getByRole('button', { name: 'Annuler' });
    expect(document.activeElement).toBe(cancel);
    await u.click(cancel);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.activeElement).toBe(field());

    // From the keyboard alone.
    screen.getByRole('button', { name: link }).focus();
    await u.keyboard('{Enter}');
    expect(screen.getByRole('alertdialog', { name: title })).toBeTruthy();
    await u.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.activeElement).toBe(field());
    expect(signedOut).toBe(0);
  });

  it('"Code oublié ?" signs out to the sign-in page with a notice', async () => {
    resetMockSession('locked');
    const { router } = await renderApp('/mail');
    await signOutFromLock('Code oublié ?');
    await heading('Connexion');
    expect(router.state.location.search).toEqual({ notice: 'pinForgotten' });
    expect(screen.getByRole('status').textContent).toBe(
      'Reconnectez-vous, puis choisissez un nouveau code PIN.',
    );
  });

  it('after "Code oublié ?" and a sign-in, a new PIN is chosen without the old one, then the app opens unlocked', async () => {
    resetMockSession('locked');
    const sent: unknown[] = [];
    server.events.on('request:start', async ({ request }) => {
      if (request.url.endsWith('/api/auth/lock-pin')) sent.push(await request.clone().json());
    });
    const { router } = await renderApp('/mail');
    await signOutFromLock('Code oublié ?');
    await heading('Connexion');
    const u = await signIn('noe');
    await heading('Nouveau code PIN');
    await u.type(screen.getByLabelText('Nouveau code PIN'), '2468');
    await u.type(screen.getByLabelText('Confirmez le code'), '2460');
    await u.click(screen.getByRole('button', { name: 'Enregistrer le code' }));
    expect(await alertText()).toBe('Les deux codes ne sont pas identiques.');
    await u.clear(screen.getByLabelText('Confirmez le code'));
    await u.type(screen.getByLabelText('Confirmez le code'), '2468');
    await u.click(screen.getByRole('button', { name: 'Enregistrer le code' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/mail'));
    server.events.removeAllListeners();
    // No old PIN sent: the fresh sign-in is what allows it.
    expect(sent).toEqual([{ pin: '2468' }]);
    expect(screen.queryByRole('button', { name: 'Code oublié ?' })).toBeNull();
    expect(await findAccountRow()).toBeTruthy();
  });

  it('"Plus tard" skips the new PIN and opens the app', async () => {
    resetMockSession('signedOut');
    const { router } = await renderApp('/login?notice=pinForgotten');
    const u = await signIn('noe');
    await heading('Nouveau code PIN');
    await u.click(screen.getByRole('button', { name: 'Plus tard' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/mail'));
  });

  it('a sign-in without "Code oublié ?" goes straight to the app', async () => {
    resetMockSession('signedOut');
    const { router } = await renderApp('/login');
    await signIn('noe');
    await waitFor(() => expect(router.state.location.pathname).toBe('/mail'));
    expect(screen.queryByRole('heading', { level: 1, name: 'Nouveau code PIN' })).toBeNull();
  });

  it('shows no PIN field when the account has none, only the way out', async () => {
    resetMockSession('locked');
    server.use(
      mock('auth.me', () => ({
        user: { ...fx.me, hasLockPin: false, locked: true },
      })),
    );
    await renderApp('/mail');
    await heading('Session verrouillée');
    expect(screen.getByText(/Aucun code PIN n'est défini/)).toBeTruthy();
    expect(screen.queryByLabelText('Code PIN')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Code oublié ?' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Se déconnecter' })).toBeTruthy();
  });
});

describe('account recovery', () => {
  it('asks for a link and says the same thing whether or not the address has an account', async () => {
    await renderApp('/forgot');
    const u = user();
    await u.type(screen.getByLabelText('Adresse de récupération'), 'pas-une-adresse');
    await u.click(screen.getByRole('button', { name: 'Envoyer le lien' }));
    expect(await alertText()).toBe("Cette adresse n'est pas valable.");
    await u.clear(screen.getByLabelText('Adresse de récupération'));
    await u.type(screen.getByLabelText('Adresse de récupération'), 'noe@example.com');
    await u.click(screen.getByRole('button', { name: 'Envoyer le lien' }));
    expect((await screen.findByRole('status')).textContent).toMatch(/^Si un compte utilise cette adresse/);
  });

  it('takes the reset token out of the address bar and sets the new password', async () => {
    let sent: unknown;
    server.use(
      http.post('*/api/auth/reset-password', async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({ ok: true });
      }),
    );
    const { router } = await renderApp('/?reset_token=s3cr3t-token');
    await heading('Nouveau mot de passe');
    expect(router.state.location.href).toBe('/reset');
    expect(window.location.href).not.toContain('s3cr3t');

    const u = user();
    await u.type(screen.getByLabelText('Nouveau mot de passe'), 'long enough');
    await u.type(screen.getByLabelText('Confirmez le mot de passe'), 'long enougH');
    await u.click(screen.getByRole('button', { name: 'Changer le mot de passe' }));
    expect(await alertText()).toBe('Les deux mots de passe ne sont pas identiques.');

    await u.clear(screen.getByLabelText('Confirmez le mot de passe'));
    await u.type(screen.getByLabelText('Confirmez le mot de passe'), 'long enough');
    await u.click(screen.getByRole('button', { name: 'Changer le mot de passe' }));
    await heading('Connexion');
    expect(sent).toEqual({ token: 's3cr3t-token', password: 'long enough' });
    expect(screen.getByRole('status').textContent).toMatch(/^Mot de passe changé\..*clés d'accès/s);
  });

  it('says when the reset link is dead', async () => {
    await renderApp('/?reset_token=expired');
    const u = user();
    await u.type(await screen.findByLabelText('Nouveau mot de passe'), 'long enough');
    await u.type(screen.getByLabelText('Confirmez le mot de passe'), 'long enough');
    await u.click(screen.getByRole('button', { name: 'Changer le mot de passe' }));
    expect(await screen.findByText('Ce lien a expiré ou a déjà servi.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Demander un nouveau lien' })).toBeTruthy();
  });

  it('without a token, says the link is incomplete', async () => {
    await renderApp('/reset');
    expect(await screen.findByText(/Ce lien n'est pas complet/)).toBeTruthy();
  });
});

describe('registration', () => {
  it('is closed without an invitation when the server says so', async () => {
    server.use(mock('auth.registrationStatus', () => ({ open: false, internalAuthDisabled: false })));
    await renderApp('/register');
    await heading('Inscriptions fermées');
  });

  it('takes an invitation from the link, keeps it out of the address bar, and sends it with the account', async () => {
    let sent: unknown;
    server.use(
      mock('auth.registrationStatus', () => ({ open: false, internalAuthDisabled: false })),
      http.post('*/api/auth/register', async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({
          user: {
            id: '00000000-0000-4000-8000-000000000009',
            username: 'marc',
            displayName: null,
            avatar: null,
            isAdmin: false,
            totpEnabled: false,
          },
        });
      }),
    );
    const { router } = await renderApp('/register?invite=invitation');
    await heading('Créer un compte');
    expect(await screen.findByText('Invitation pour marc@example.com.')).toBeTruthy();
    expect(router.state.location.href).toBe('/register');

    const u = user();
    await u.type(screen.getByLabelText("Nom d'utilisateur"), 'marc');
    await u.type(screen.getByLabelText('Mot de passe'), 'long enough');
    await u.type(screen.getByLabelText('Confirmez le mot de passe'), 'long enough');
    await u.click(screen.getByRole('button', { name: 'Créer le compte' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/mail'));
    expect(sent).toEqual({ username: 'marc', password: 'long enough', inviteToken: 'invitation' });
  });

  it('asks for the setup code on a server without a user, and says where to find it', async () => {
    const sent: unknown[] = [];
    server.use(
      mock('auth.registrationStatus', () => ({ open: true, internalAuthDisabled: false, setup: true })),
      http.post('*/api/auth/register', async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json({ error: 'no', code: 'setup_code_wrong' }, { status: 403 });
      }),
    );
    await renderApp('/register');
    expect(await screen.findByText(/n’a pas encore d’administrateur/)).toBeTruthy();
    expect(screen.getByText(/docker compose logs plimail/)).toBeTruthy();
    const u = user();
    await u.type(screen.getByLabelText("Nom d'utilisateur"), 'root');
    await u.type(screen.getByLabelText('Mot de passe'), 'long enough');
    await u.type(screen.getByLabelText('Confirmez le mot de passe'), 'long enough');
    await u.click(screen.getByRole('button', { name: 'Créer le compte' }));
    expect(await screen.findByText('Saisissez le code d’installation.')).toBeTruthy();
    expect(sent).toEqual([]);
    await u.type(screen.getByLabelText('Code d’installation'), 'ABCD-EFGH-JKMN');
    await u.click(screen.getByRole('button', { name: 'Créer le compte' }));
    expect(await screen.findByText(/Ce code n’est pas le bon/)).toBeTruthy();
    expect(sent).toEqual([{ username: 'root', password: 'long enough', setupCode: 'ABCD-EFGH-JKMN' }]);
  });

  it('asks for no setup code once the server has a user', async () => {
    await renderApp('/register');
    expect(await screen.findByLabelText("Nom d'utilisateur")).toBeTruthy();
    expect(screen.queryByLabelText('Code d’installation')).toBeNull();
  });

  it('says a dead invitation link plainly', async () => {
    await renderApp('/register?invite=nope');
    await heading('Inscriptions fermées');
    expect(screen.getByText(/Ce lien d'invitation a expiré/)).toBeTruthy();
  });

  it('checks the password before sending and says a taken name', async () => {
    await renderApp('/register');
    const u = user();
    await u.type(await screen.findByLabelText("Nom d'utilisateur"), 'pris');
    await u.type(screen.getByLabelText('Mot de passe'), 'court');
    await u.type(screen.getByLabelText('Confirmez le mot de passe'), 'court');
    await u.click(screen.getByRole('button', { name: 'Créer le compte' }));
    expect(await alertText()).toBe('Le mot de passe doit faire 8 caractères au moins.');
    await u.clear(screen.getByLabelText('Mot de passe'));
    await u.clear(screen.getByLabelText('Confirmez le mot de passe'));
    await u.type(screen.getByLabelText('Mot de passe'), 'long enough');
    await u.type(screen.getByLabelText('Confirmez le mot de passe'), 'long enough');
    await u.click(screen.getByRole('button', { name: 'Créer le compte' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe("Ce nom d'utilisateur est déjà pris."),
    );
  });
});
