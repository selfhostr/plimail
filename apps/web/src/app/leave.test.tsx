// Whoever leaves, however they leave, leaves nothing here: storage, the offline copy, the page's memory (a real load),
// the other tabs. What the server does not have is never lost unsaid, and a network that fails erases nothing.
import { route } from '@plimail/client';
import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetMockSession } from '../mocks/authHandlers.ts';
import { composeState, resetComposeMock } from '../mocks/compose.ts';
import * as fx from '../mocks/fixtures.ts';
import { mock } from '../mocks/handlers.ts';
import { server } from '../mocks/server.ts';
import { type KV, memoryStore, setOfflineStore } from '../offline/store.ts';
import { LOCAL_MS } from '../screens/compose/ComposePane.tsx';
import { useCompose } from '../screens/compose/store.ts';
import { findFromPicker } from '../test/fromPicker.ts';
import { renderApp } from '../test/renderApp.tsx';
import { page, resetPage } from './leave.ts';
import { registerUnsaved } from './unsaved.ts';

const USER = 'plimail-offline-user';
const SAVE = `*${route('mailSend.saveDraft').path}`;

let kv: KV;
let loads: string[];

beforeAll(() => {
  const empty = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  Range.prototype.getClientRects = empty;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  document.elementFromPoint = () => null;
});

beforeEach(async () => {
  resetMockSession();
  resetComposeMock();
  (globalThis as { __mockNoChat?: boolean }).__mockNoChat = true;
  kv = memoryStore();
  setOfflineStore(kv);
  loads = [];
  page.reload = () => {
    loads.push('reload');
    resetPage();
  };
  page.open = (url) => {
    loads.push(url);
    resetPage();
  };
});

/** Things a user leaves here by using the app, and two choices about the device. */
async function useIt(user = fx.me.id) {
  await waitFor(() => expect(localStorage.getItem(USER)).toBe(user));
  await kv.put('queries', 'k', {
    userId: user,
    queryKey: ['mail.getBody', { id: 'm' }],
    updatedAt: Date.now(),
  });
  await kv.put('renders', 'm:dark', { userId: user, html: 'privé' });
  localStorage.setItem(`plimail.recipients.${user}`, '[{"email":"a@x.test"}]');
  localStorage.setItem(`plimail.searches.${user}`, '["salaire"]');
  localStorage.setItem(`plimail.notices.${user}`, '{}');
  localStorage.setItem('plimail.folders.collapsed', '["acc:Banque"]');
  localStorage.setItem('plimail.exportJob', 'job');
  localStorage.setItem('plimail.theme', 'light');
  localStorage.setItem('plimail.mail.listWidth', '400');
}

const DEVICE = [
  'plimail-left',
  'plimail.language',
  'plimail.mail.listWidth',
  'plimail.seenVersion',
  'plimail.theme',
  'plimail-list-choice',
];
const personal = () => Object.keys(localStorage).filter((k) => !DEVICE.includes(k));

async function expectNothingLeft(except: string[] = []) {
  await waitFor(() => expect(localStorage.getItem(USER)).toBeNull());
  expect(personal()).toEqual(except);
  expect(localStorage.getItem('plimail.theme')).toBe('light');
  expect(localStorage.getItem('plimail.mail.listWidth')).toBe('400');
  for (const store of ['queries', 'renders', 'queue'] as const) expect(await kv.keys(store)).toEqual([]);
}

async function signOut() {
  await userEvent.click(await screen.findByRole('button', { name: /Profil et réglages/ }));
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Se déconnecter' }));
}

async function writeDraft(subject: string) {
  await userEvent.click(await screen.findByRole('button', { name: 'Écrire' }));
  await findFromPicker(document.body);
  const pane = screen.getByRole('region', { name: 'Nouveau message' });
  await userEvent.type(within(pane).getByRole('textbox', { name: 'Objet' }), subject);
}

const signIn = async () => {
  await userEvent.type(await screen.findByLabelText("Nom d'utilisateur"), 'noe');
  await userEvent.type(screen.getByLabelText('Mot de passe'), 'correct horse');
  await userEvent.click(screen.getByRole('button', { name: 'Se connecter' }));
};
const refuseDrafts = () => server.use(http.post(SAVE, () => HttpResponse.json({}, { status: 500 })));
const dead = () => server.use(mock('accounts.list', () => ({ error: 'Not authenticated' }), 401));
const drafts = () => Object.keys(localStorage).filter((k) => k.startsWith(`plimail.compose.${fx.me.id}.`));

describe('nothing stays', () => {
  it('after a sign-out, and the page is loaded again', async () => {
    const { router } = await renderApp('/mail');
    await useIt();
    await signOut();
    await waitFor(() => expect(loads).toEqual(['reload']));
    expect(router.state.location.search).toEqual({ notice: 'signedOut' });
    await expectNothingLeft();
  });

  it('after a 401 from any call: a session revoked elsewhere, or expired', async () => {
    const { router, queryClient } = await renderApp('/mail');
    await useIt();
    dead();
    await act(() => queryClient.invalidateQueries({ queryKey: ['accounts.list'] }));
    await waitFor(() => expect(loads).toEqual(['reload']));
    expect(router.state.location.search).toEqual({ notice: 'expired', redirect: '/mail' });
    await expectNothingLeft();
  });

  it('after five wrong PINs', async () => {
    const { router, queryClient } = await renderApp('/mail');
    await useIt();
    resetMockSession('locked');
    await act(() => queryClient.invalidateQueries({ queryKey: ['auth.me'] }));
    server.use(mock('auth.unlock', () => ({ error: 'Too many attempts', signedOut: true }), 401));
    await userEvent.type(await screen.findByLabelText('Code PIN'), '999999');
    await waitFor(() => expect(loads).toEqual(['reload']));
    expect(router.state.location.search).toEqual({ notice: 'lockedOut', redirect: '/mail' });
    await expectNothingLeft();
  });

  it('after the sign-in page finds the session of the remembered user dead', async () => {
    localStorage.setItem(USER, fx.me.id);
    await useIt();
    resetMockSession('signedOut');
    await renderApp('/login');
    await expectNothingLeft();
  });

  it('of the one before, when someone else signs in over them in the same page', async () => {
    const { router } = await renderApp('/mail');
    await useIt();
    await act(() => router.navigate({ to: '/login' }));
    const other = fx.id(2);
    server.use(mock('auth.me', () => ({ user: { ...fx.me, id: other } })));
    await signIn();
    // A real load, straight to the page: this one still holds what the first user opened.
    await waitFor(() => expect(loads).toEqual(['/mail']));
    expect(localStorage.getItem(USER)).toBeNull();
    expect(personal()).toEqual([]);
    for (const store of ['queries', 'renders', 'queue'] as const) expect(await kv.keys(store)).toEqual([]);
  });

  it('nor is anything written again while the next page loads', async () => {
    const { queryClient } = await renderApp('/mail');
    await useIt();
    page.reload = () => {
      // What still runs until the page is gone.
      localStorage.setItem(`plimail.searches.${fx.me.id}`, '["encore"]');
      queryClient.setQueryData(['accounts.list'], []);
      window.dispatchEvent(new Event('pagehide'));
      loads.push('reload');
    };
    await signOut();
    await waitFor(() => expect(loads).toEqual(['reload']));
    await new Promise((resolve) => setTimeout(resolve, 600));
    await expectNothingLeft();
  });
});

describe('the other tabs', () => {
  const event = (newValue: string | null) =>
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: USER, newValue }));
    });

  it('start again when the user leaves in one of them', async () => {
    await renderApp('/mail');
    await useIt();
    localStorage.removeItem(USER);
    event(null);
    await waitFor(() => expect(loads).toEqual(['/mail']));
    await expectNothingLeft();
  });

  it('forget only the one who left when someone else is already signed in', async () => {
    await renderApp('/mail');
    await useIt();
    const other = fx.id(2);
    localStorage.setItem(USER, other);
    localStorage.setItem(`plimail.searches.${other}`, '["à moi"]');
    await kv.put('queries', 'theirs', { userId: other });
    await kv.put('queue', 'theirs', { userId: other });
    event(other);
    await waitFor(() => expect(loads).toEqual(['/mail']));
    expect(localStorage.getItem(USER)).toBe(other);
    expect(localStorage.getItem(`plimail.searches.${other}`)).toBe('["à moi"]');
    expect(personal().filter((k) => k.endsWith(fx.me.id))).toEqual([]);
    expect(await kv.keys('queries')).toEqual(['theirs']);
    expect(await kv.keys('queue')).toEqual(['theirs']);
    expect(await kv.keys('renders')).toEqual([]);
  });

  it('stay as they are for any other change', async () => {
    await renderApp('/mail');
    await useIt();
    event(fx.me.id);
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'plimail.theme', newValue: 'dark' }));
    });
    expect(loads).toEqual([]);
  });
});

describe('a server or a network that fails erases nothing', () => {
  it('on any call', async () => {
    const { queryClient, router } = await renderApp('/mail');
    await useIt();
    const before = personal();
    for (const answer of [HttpResponse.error(), HttpResponse.json({}, { status: 502 })]) {
      server.use(http.all('*/api/*', () => answer.clone() as never));
      await act(() => queryClient.invalidateQueries());
    }
    expect(loads).toEqual([]);
    expect(router.state.location.pathname).toBe('/mail');
    expect(personal()).toEqual(before);
    expect(await kv.keys('renders')).toEqual(['m:dark']);
  });

  it('but a sign-out was asked for: the user is forgotten at once, and the page stays to finish it', async () => {
    const { router } = await renderApp('/mail');
    await useIt();
    server.use(http.post(`*${route('auth.logout').path}`, () => HttpResponse.error()));
    await signOut();
    await screen.findByRole('heading', { level: 1, name: 'Déconnexion en attente' });
    await waitFor(() => expect(localStorage.getItem(USER)).toBeNull());
    expect(personal()).toEqual(['plimail-signout-unfinished']);
    expect(await kv.keys('renders')).toEqual([]);
    // A load without a network could lose the page that sends it again.
    expect(loads).toEqual([]);
    server.resetHandlers();
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() => expect(loads).toEqual(['reload']));
    expect(router.state.location.search).toEqual({ notice: 'signedOut' });
    await expectNothingLeft();
  });
});

describe('a message being written', () => {
  it('is saved on the server before a sign-out', async () => {
    await renderApp('/mail');
    await useIt();
    await writeDraft('Devis');
    await signOut();
    await waitFor(() => expect(loads).toEqual(['reload']));
    expect(composeState.drafts.at(-1)).toMatchObject({ subject: 'Devis' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await expectNothingLeft();
  });

  it('that the server refuses is asked about: staying keeps it, going on loses it', async () => {
    refuseDrafts();
    const { router } = await renderApp('/mail');
    await useIt();
    await writeDraft('Devis');
    await signOut();
    const first = await screen.findByRole('alertdialog', { name: "Un message n'est pas enregistré" });
    await userEvent.click(within(first).getByRole('button', { name: 'Annuler' }));
    expect(router.state.location.pathname).toBe('/mail');
    expect(useCompose.getState().sessions).toHaveLength(1);

    await signOut();
    const second = await screen.findByRole('alertdialog', { name: "Un message n'est pas enregistré" });
    await userEvent.click(within(second).getByRole('button', { name: 'Se déconnecter quand même' }));
    await waitFor(() => expect(loads).toEqual(['reload']));
    await expectNothingLeft();
  });

  it('when the session dies is kept for its author, and that is said', async () => {
    refuseDrafts();
    const first = await renderApp('/mail');
    await useIt();
    await writeDraft('Devis');
    dead();
    await act(() => first.queryClient.invalidateQueries({ queryKey: ['accounts.list'] }));
    await waitFor(() => expect(loads).toEqual(['reload']));
    expect(first.router.state.location.search).toEqual({ notice: 'expiredDraft', redirect: '/mail' });
    expect(screen.getByRole('status').textContent).toMatch(/est gardé dans ce navigateur/);
    expect(drafts()).toHaveLength(1);
    await expectNothingLeft(drafts());

    // The page is loaded again, the author comes back.
    first.unmount();
    useCompose.setState({ sessions: [], toast: null });
    server.resetHandlers();
    await renderApp('/mail');
    await findFromPicker(document.body);
    const pane = screen.getByRole('region', { name: 'Nouveau message' });
    expect((within(pane).getByRole('textbox', { name: 'Objet' }) as HTMLInputElement).value).toBe('Devis');
  });

  it('in the chat is asked about too, and kept when the session dies', async () => {
    (globalThis as { __mockNoChat?: boolean }).__mockNoChat = false;
    const key = `plimail.chat.drafts.${fx.me.id}`;
    const chat = `/chat?c=${fx.id(7102)}`;
    const box = () => screen.findByRole('textbox', { name: /Écrire à/ });
    const { queryClient, unmount } = await renderApp(chat);
    await useIt();
    await userEvent.type(await box(), 'Je passe à 14 h');
    await signOut();
    const dialog = await screen.findByRole('alertdialog', { name: "Un message n'est pas enregistré" });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(loads).toEqual([]);

    dead();
    await act(() => queryClient.invalidateQueries({ queryKey: ['accounts.list'] }));
    await waitFor(() => expect(loads).toEqual(['reload']));
    await expectNothingLeft([key]);
    expect(localStorage.getItem(key)).toContain('Je passe à 14 h');

    // Taken back once, by the same user.
    unmount();
    server.resetHandlers();
    await renderApp(chat);
    expect(((await box()) as HTMLTextAreaElement).value).toBe('Je passe à 14 h');
    expect(localStorage.getItem(key)).toBeNull();
    // The module outlives the test, not a page load.
    await userEvent.clear(await box());
  });

  it('that can be neither saved nor kept (to be encrypted) is said to be lost', async () => {
    const off = registerUnsaved({ atRisk: () => true, keep: () => false });
    const { queryClient, router } = await renderApp('/mail');
    await useIt();
    dead();
    await act(() => queryClient.invalidateQueries({ queryKey: ['accounts.list'] }));
    await waitFor(() => expect(loads).toEqual(['reload']));
    off();
    expect(router.state.location.search).toEqual({ notice: 'expiredLost', redirect: '/mail' });
    await expectNothingLeft();
  });

  it('in another tab is asked about too', async () => {
    const tab = new BroadcastChannel('plimail-unsaved');
    tab.addEventListener('message', ({ data }) => {
      if (data.ask) tab.postMessage({ user: data.user, risk: true });
    });
    await renderApp('/mail');
    await useIt();
    await signOut();
    await screen.findByRole('alertdialog', { name: "Un message n'est pas enregistré" });
    tab.close();
    expect(loads).toEqual([]);
  });

  it('kept for its author goes when someone else signs in', async () => {
    localStorage.setItem(
      `plimail.compose.${fx.id(2)}.d1`,
      JSON.stringify({ draft: { to: [] }, at: Date.now() }),
    );
    await renderApp('/mail');
    await waitFor(() => expect(localStorage.getItem(USER)).toBe(fx.me.id));
    expect(personal()).toEqual([USER]);
  });

  it('is not left to whoever typed five wrong PINs, and that is said', async () => {
    refuseDrafts();
    const { router, queryClient } = await renderApp('/mail');
    await useIt();
    await writeDraft('Devis');
    resetMockSession('locked');
    await act(() => queryClient.invalidateQueries({ queryKey: ['auth.me'] }));
    server.use(mock('auth.unlock', () => ({ error: 'Too many attempts', signedOut: true }), 401));
    await userEvent.type(await screen.findByLabelText('Code PIN'), '999999');
    await waitFor(() => expect(loads).toEqual(['reload']));
    expect(router.state.location.search).toEqual({ notice: 'lockedOutDraft', redirect: '/mail' });
    await expectNothingLeft();
  });

  it('says in its copy here whether the server has it', async () => {
    await renderApp('/mail');
    await writeDraft('Devis');
    await waitFor(() => expect(drafts()).toHaveLength(1), { timeout: LOCAL_MS + 1000 });
    const copy = () => JSON.parse(localStorage.getItem(drafts()[0] ?? '') ?? '{}') as { saved?: boolean };
    expect(copy().saved).toBeUndefined();
    await waitFor(() => expect(copy().saved).toBe(true), { timeout: 4000 });
  });
});
