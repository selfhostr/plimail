// Whoever leaves, however they leave, leaves nothing here: storage, the offline copy, the page's memory (a real load),
// the other tabs. What the server does not have is never lost unsaid, and a network that fails erases nothing.
import { route } from '@plimail/client';
import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { resetMockSession } from '../mocks/authHandlers.ts';
import { composeState, resetComposeMock } from '../mocks/compose.ts';
import * as fx from '../mocks/fixtures.ts';
import { mock } from '../mocks/handlers.ts';
import { server } from '../mocks/server.ts';
import { type KV, memoryStore, setOfflineStore } from '../offline/store.ts';
import { browserNotifyEnv } from '../screens/calendar/reminderNotify.ts';
import { drafts as chat, holdFiles, takeKept, titleDrafts } from '../screens/chat/drafts.ts';
import { LOCAL_MS } from '../screens/compose/ComposePane.tsx';
import { emptyDraft } from '../screens/compose/draft.ts';
import { useCompose } from '../screens/compose/store.ts';
import { findFromPicker } from '../test/fromPicker.ts';
import { renderApp } from '../test/renderApp.tsx';
import { browserDesktopEnv } from './desktopPush.ts';
import { page, resetPage } from './leave.ts';
import { chatDraftsKey, unsentKey } from './storedKeys.ts';
import { atRiskHere, registerUnsaved, TAB, watchAway } from './unsaved.ts';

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
  // An earlier test's page went; this one is here.
  window.dispatchEvent(new Event('pageshow'));
  resetMockSession();
  resetComposeMock();
  // A page load would have emptied these: they outlive the test before, all the more one that failed half way.
  chat.clear();
  titleDrafts.clear();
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

/** Something the page holds, let go when the test ends, however it ends. */
function hold(off: () => void): () => void {
  onTestFinished(off);
  return off;
}

/**
 * Leaves the field that was typed in. userEvent answers its blur with a `change` inside `act`, and when the blur comes
 * from the page that takes over (the sign-in page and the lock screen focus their first field as React draws them),
 * React is interrupted at work: « Should not already be working ». On a slow machine only, where the page comes late.
 */
const letGo = () =>
  act(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });

/** Things a user leaves here by using the app, and two choices about the device. */
async function leaveTraces(user = fx.me.id) {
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
  'plimail-left-at',
  'plimail-left-by',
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
  letGo();
}

const signIn = async () => {
  await userEvent.type(await screen.findByLabelText("Nom d'utilisateur"), 'noe');
  await userEvent.type(screen.getByLabelText('Mot de passe'), 'correct horse');
  await userEvent.click(screen.getByRole('button', { name: 'Se connecter' }));
};
const refuseDrafts = () => server.use(http.post(SAVE, () => HttpResponse.json({}, { status: 500 })));
/** The session is over: every call says so, `auth.me` too. */
const dead = () => {
  letGo();
  resetMockSession('signedOut');
  server.use(mock('accounts.list', () => ({ error: 'Not authenticated' }), 401));
};
const drafts = () => Object.keys(localStorage).filter((k) => k.startsWith(`plimail.compose.${fx.me.id}.`));

describe('nothing stays', () => {
  it('after a sign-out, and the page is loaded again', async () => {
    const { router } = await renderApp('/mail');
    await leaveTraces();
    await signOut();
    await waitFor(() => expect(loads).toEqual(['reload']));
    expect(router.state.location.search).toEqual({ notice: 'signedOut' });
    await expectNothingLeft();
  });

  it('after a 401 from any call: a session revoked elsewhere, or expired', async () => {
    const { router, queryClient } = await renderApp('/mail');
    await leaveTraces();
    dead();
    await act(() => queryClient.invalidateQueries({ queryKey: ['accounts.list'] }));
    await waitFor(() => expect(loads).toEqual(['reload']));
    expect(router.state.location.search).toEqual({ notice: 'expired', redirect: '/mail' });
    await expectNothingLeft();
  });

  it('after five wrong PINs', async () => {
    const { router, queryClient } = await renderApp('/mail');
    await leaveTraces();
    resetMockSession('locked');
    await act(() => queryClient.invalidateQueries({ queryKey: ['auth.me'] }));
    server.use(mock('auth.unlock', () => ({ error: 'Too many attempts', signedOut: true }), 401));
    await userEvent.type(await screen.findByLabelText('Code PIN'), '999999');
    letGo();
    await waitFor(() => expect(loads).toEqual(['reload']));
    expect(router.state.location.search).toEqual({ notice: 'lockedOut', redirect: '/mail' });
    await expectNothingLeft();
  });

  it('after the sign-in page finds the session of the remembered user dead', async () => {
    localStorage.setItem(USER, fx.me.id);
    await leaveTraces();
    resetMockSession('signedOut');
    await renderApp('/login');
    await expectNothingLeft();
  });

  it('of the one before, when someone else signs in over them in the same page', async () => {
    const { router } = await renderApp('/mail');
    await leaveTraces();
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

  it('drawn while the app is going: not its windows either, which stand beside it', async () => {
    const root = document.documentElement;
    const { queryClient } = await renderApp('/mail');
    await leaveTraces();
    const seen: string[] = [];
    const watch = new MutationObserver(() =>
      seen.push(root.hasAttribute('data-leaving') ? 'hidden' : 'drawn'),
    );
    watch.observe(root, { attributes: true, attributeFilter: ['data-leaving'] });
    dead();
    await act(() => queryClient.invalidateQueries({ queryKey: ['auth.me'] }));
    await waitFor(() => expect(loads).toEqual(['reload']));
    watch.disconnect();
    // Hidden before the app goes, drawn again with the sign-in page.
    expect(seen).toEqual(['hidden', 'drawn']);
  });

  it('nor the notifications on the screen, nor the count on the icon', async () => {
    const close = vi.fn();
    const clearAppBadge = vi.fn(async () => undefined);
    const own = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
    Object.defineProperty(navigator, 'serviceWorker', {
      value: {
        getRegistration: async () => ({ getNotifications: async () => [{ close }, { close }] }),
        addEventListener: () => {},
        removeEventListener: () => {},
      },
      configurable: true,
    });
    Object.defineProperty(navigator, 'clearAppBadge', { value: clearAppBadge, configurable: true });
    try {
      await renderApp('/mail');
      await leaveTraces();
      clearAppBadge.mockClear();
      await signOut();
      await waitFor(() => expect(loads).toEqual(['reload']));
      expect(close).toHaveBeenCalledTimes(2);
      expect(clearAppBadge).toHaveBeenCalled();
    } finally {
      if (own) Object.defineProperty(navigator, 'serviceWorker', own);
      else delete (navigator as { serviceWorker?: unknown }).serviceWorker;
      delete (navigator as { clearAppBadge?: unknown }).clearAppBadge;
    }
  });

  it('nor is anything written again while the next page loads', async () => {
    const { queryClient } = await renderApp('/mail');
    await leaveTraces();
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

describe('the notifications the page made itself', () => {
  type Card = { close: ReturnType<typeof vi.fn>; onclose: (() => void) | null };

  async function withCards() {
    const cards: Card[] = [];
    vi.stubGlobal(
      'Notification',
      class {
        static permission = 'granted';
        onclose: (() => void) | null = null;
        close = vi.fn(() => this.onclose?.());
        constructor() {
          cards.push(this);
        }
      },
    );
    hold(() => vi.unstubAllGlobals());
    const app = await renderApp('/mail');
    await leaveTraces();
    browserNotifyEnv.show('Rappel', { data: { path: '/calendar' } }, () => {});
    browserDesktopEnv.show('Message', {}, () => {});
    return { ...app, cards };
  }

  it('are closed at a sign-out, one that comes up on the way too', async () => {
    const { cards } = await withCards();
    page.reload = () => {
      browserNotifyEnv.show('En retard', { data: { path: '/calendar' } }, () => {});
      window.dispatchEvent(new Event('pagehide'));
      loads.push('reload');
    };
    await signOut();
    await waitFor(() => expect(loads).toEqual(['reload']));
    expect(cards.map((c) => c.close.mock.calls.length)).toEqual([1, 1, 1]);
  });

  it('are closed when the session has ended', async () => {
    const { cards, queryClient } = await withCards();
    dead();
    await act(() => queryClient.invalidateQueries({ queryKey: ['accounts.list'] }));
    await waitFor(() => expect(loads).toEqual(['reload']));
    expect(cards.map((c) => c.close.mock.calls.length)).toEqual([1, 1]);
  });
});

describe('the page to come back to', () => {
  const other = fx.id(2);
  const WORDS = '/mail?q=devis';

  async function expireOn(path: string) {
    const app = await renderApp(path);
    await waitFor(() => expect(localStorage.getItem(USER)).toBe(fx.me.id));
    dead();
    await act(() => app.queryClient.invalidateQueries({ queryKey: ['accounts.list'] }));
    await waitFor(() => expect(loads).toEqual(['reload']));
    expect(app.router.state.location.search).toEqual({ notice: 'expired', redirect: path });
    return app;
  }

  it('is given back in full to the same person', async () => {
    const { router } = await expireOn(WORDS);
    await signIn();
    await waitFor(() => expect(router.state.location.href).toBe(WORDS));
  });

  it('is only its section for anybody else', async () => {
    const { router } = await expireOn(WORDS);
    const seen: string[] = [];
    router.subscribe('onBeforeNavigate', (e) => void seen.push(e.toLocation.href));
    server.use(mock('auth.me', () => ({ user: { ...fx.me, id: other } })));
    await signIn();
    await waitFor(() => expect(router.state.location.pathname).toBe('/mail'));
    expect(seen.filter((href) => href.includes('devis'))).toEqual([]);
    expect(router.state.location.search).not.toHaveProperty('q');
  });

  it('is only its section when nobody can say who signed in', async () => {
    localStorage.setItem('plimail-left-by', fx.me.id);
    resetMockSession('signedOut');
    const { router } = await renderApp(`/login?redirect=${encodeURIComponent(WORDS)}`);
    const seen: string[] = [];
    router.subscribe('onBeforeNavigate', (e) => void seen.push(e.toLocation.href));
    server.use(mock('auth.me', () => ({ error: 'x' }), 500));
    await signIn();
    await waitFor(() => expect(seen).toContain('/mail'));
    expect(seen.filter((href) => href.includes('devis'))).toEqual([]);
  });

  it('is opened in full in a browser nobody has left', async () => {
    resetMockSession('signedOut');
    const { router } = await renderApp(`/login?redirect=${encodeURIComponent(WORDS)}`);
    await signIn();
    await waitFor(() => expect(router.state.location.href).toBe(WORDS));
  });

  it('remembers who left by their id alone', async () => {
    await expireOn(WORDS);
    expect(localStorage.getItem('plimail-left-by')).toBe(fx.me.id);
    const kept = Object.values(localStorage).join(' ');
    expect(kept).not.toContain(fx.me.username);
    expect(kept).not.toContain('devis');
  });
});

describe('the other tabs', () => {
  const event = (newValue: string | null) =>
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: USER, newValue }));
    });

  it('start again when the user leaves in one of them', async () => {
    await renderApp('/mail');
    await leaveTraces();
    localStorage.setItem('plimail-left', 'drop');
    localStorage.removeItem(USER);
    event(null);
    await waitFor(() => expect(loads).toEqual(['/mail']));
    await expectNothingLeft();
  });

  it('forget only the one who left when someone else is already signed in', async () => {
    await renderApp('/mail');
    await leaveTraces();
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

  it('keep what they hold when the session died, whatever the last sign-out left behind', async () => {
    localStorage.setItem('plimail-left', 'drop'); // yesterday's
    const off = hold(
      registerUnsaved({
        atRisk: () => true,
        keep: (user) => {
          localStorage.setItem(chatDraftsKey(user, 'b'), JSON.stringify({ at: Date.now(), left: true }));
          return true;
        },
      }),
    );
    await renderApp('/mail');
    await leaveTraces();
    expect(localStorage.getItem('plimail-left')).toBeNull();
    localStorage.removeItem(USER);
    event(null);
    await waitFor(() => expect(loads).toEqual(['/login?notice=expiredDraft']));
    off();
    await expectNothingLeft([chatDraftsKey(fx.me.id, 'b')]);
  });

  it('write their texts while this one is leaving: its last sweep keeps them', async () => {
    const late = chatDraftsKey(fx.me.id, 'b');
    const { queryClient } = await renderApp('/mail');
    await leaveTraces();
    page.reload = () => {
      localStorage.setItem(late, JSON.stringify({ at: Date.now(), left: true }));
      window.dispatchEvent(new Event('pagehide'));
      loads.push('reload');
    };
    dead();
    await act(() => queryClient.invalidateQueries({ queryKey: ['accounts.list'] }));
    await waitFor(() => expect(loads).toEqual(['reload']));
    await expectNothingLeft([late]);
  });

  it('hear of a sign-out late, when the same person is already back: nothing changes', async () => {
    await renderApp('/mail');
    await leaveTraces();
    event(null); // what it says is past: the user is remembered again
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(loads).toEqual([]);
  });

  it('stay as they are for any other change', async () => {
    await renderApp('/mail');
    await leaveTraces();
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
    await leaveTraces();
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

  it('nor a 401 that is not the server’s word on the session', async () => {
    const { queryClient, router } = await renderApp('/mail');
    await leaveTraces();
    const before = personal();
    const portal = () =>
      new HttpResponse('<html>Wi-Fi</html>', { status: 401, headers: { 'content-type': 'text/html' } });
    // A portal in front of everything, then one call refused while `auth.me` still answers.
    server.use(http.all('*/api/*', portal));
    await act(() => queryClient.invalidateQueries());
    server.resetHandlers();
    server.use(mock('accounts.list', () => ({ error: 'Not authenticated' }), 401));
    await act(() => queryClient.invalidateQueries({ queryKey: ['accounts.list'] }));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(loads).toEqual([]);
    expect(router.state.location.pathname).toBe('/mail');
    expect(personal()).toEqual(before);
    expect(await kv.keys('renders')).toEqual(['m:dark']);
  });

  it('but a sign-out was asked for: the user is forgotten at once, and the page stays to finish it', async () => {
    const { router } = await renderApp('/mail');
    await leaveTraces();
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
    await leaveTraces();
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
    await leaveTraces();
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
    await leaveTraces();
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
    resetMockSession();
    await renderApp('/mail');
    await findFromPicker(document.body);
    const pane = screen.getByRole('region', { name: 'Nouveau message' });
    expect((within(pane).getByRole('textbox', { name: 'Objet' }) as HTMLInputElement).value).toBe('Devis');
  });

  it('in the chat is asked about too, and kept when the session dies', async () => {
    (globalThis as { __mockNoChat?: boolean }).__mockNoChat = false;
    const key = chatDraftsKey(fx.me.id, TAB);
    const chat = `/chat?c=${fx.id(7102)}`;
    const box = () => screen.findByRole('textbox', { name: /Écrire à/ });
    const { queryClient, unmount } = await renderApp(chat);
    await leaveTraces();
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
    resetMockSession();
    await renderApp(chat);
    await waitFor(async () => expect(((await box()) as HTMLTextAreaElement).value).toBe('Je passe à 14 h'));
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('that can be neither saved nor kept (to be encrypted) is said to be lost', async () => {
    const off = hold(registerUnsaved({ atRisk: () => true, keep: () => false }));
    const { queryClient, router } = await renderApp('/mail');
    await leaveTraces();
    dead();
    await act(() => queryClient.invalidateQueries({ queryKey: ['accounts.list'] }));
    await waitFor(() => expect(loads).toEqual(['reload']));
    off();
    expect(router.state.location.search).toEqual({ notice: 'expiredLost', redirect: '/mail' });
    await expectNothingLeft();
  });

  it('is still there to be asked when it is auth.me that says the session is over', async () => {
    const { queryClient, router } = await renderApp('/mail');
    await leaveTraces();
    const base = { ...emptyDraft('account:'), text: 'x', html: '<p>x</p>' };
    act(() => useCompose.getState().reopen({ ...base, subject: 'Envoi annulé' }));
    await findFromPicker(document.body);
    resetMockSession('signedOut');
    await act(() => queryClient.invalidateQueries({ queryKey: ['auth.me'] }));
    await waitFor(() => expect(loads).toEqual(['reload']));
    expect(router.state.location.search).toMatchObject({ notice: 'expiredDraft' });
    expect(drafts()).toHaveLength(1);
    expect(localStorage.getItem(drafts()[0] ?? '')).toContain('Envoi annulé');
  });

  it('to be encrypted is said to be lost then, and never written in the clear', async () => {
    const { queryClient, router } = await renderApp('/mail');
    await leaveTraces();
    const base = { ...emptyDraft('account:'), text: 'x', html: '<p>x</p>' };
    act(() => useCompose.getState().reopen({ ...base, subject: 'Secret', encrypt: true }));
    await findFromPicker(document.body);
    resetMockSession('signedOut');
    await act(() => queryClient.invalidateQueries({ queryKey: ['auth.me'] }));
    await waitFor(() => expect(loads).toEqual(['reload']));
    expect(router.state.location.search).toMatchObject({ notice: 'expiredLost' });
    expect(JSON.stringify(Object.entries(localStorage))).not.toContain('Secret');
  });

  it('that was saved after the user left the tab asks nothing: its word goes with it', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let risk = true;
    const off = hold(registerUnsaved({ atRisk: () => risk, keep: () => true }));
    const stop = watchAway('u');
    const word = () => localStorage.getItem(unsentKey('u', TAB));
    try {
      window.dispatchEvent(new Event('blur'));
      expect(word()).not.toBeNull();
      vi.advanceTimersByTime(3_000);
      expect(word()).not.toBeNull();
      risk = false;
      vi.advanceTimersByTime(1_000);
      expect(word()).toBeNull();
    } finally {
      stop();
      off();
      vi.useRealTimers();
    }
  });

  it('said to be held by a tab that is gone asks nothing', async () => {
    const word = (tab: string, at = Date.now()) =>
      localStorage.setItem(unsentKey('u', tab), JSON.stringify({ at }));
    word('gone');
    // Without locks (http) a recent word is believed, not an old one.
    expect(await atRiskHere('u')).toBe(true);
    word('gone', Date.now() - 2 * 3_600_000);
    expect(await atRiskHere('u')).toBe(false);
    word('gone');
    const held: { name: string }[] = [];
    vi.stubGlobal(
      'navigator',
      Object.create(navigator, { locks: { value: { query: async () => ({ held }) } } }),
    );
    try {
      expect(await atRiskHere('u')).toBe(false);
      held.push({ name: 'plimail.tab.gone' });
      expect(await atRiskHere('u')).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('held by a tab too slow to answer is asked about all the same', async () => {
    await renderApp('/mail');
    await leaveTraces();
    localStorage.setItem(unsentKey(fx.me.id, 'slow'), JSON.stringify({ at: Date.now() }));
    await signOut();
    await screen.findByRole('alertdialog', { name: "Un message n'est pas enregistré" });
    expect(loads).toEqual([]);
  });

  it('in the chat is written down while the user looks elsewhere, and only then', async () => {
    await renderApp('/mail');
    await waitFor(() => expect(localStorage.getItem(USER)).toBe(fx.me.id));
    takeKept(fx.me.id);
    chat.set('c', 'À suivre');
    const key = chatDraftsKey(fx.me.id, TAB);
    act(() => void window.dispatchEvent(new Event('blur')));
    expect(localStorage.getItem(key)).toContain('À suivre');
    expect(localStorage.getItem(unsentKey(fx.me.id, TAB))).not.toBeNull();
    act(() => void window.dispatchEvent(new Event('focus')));
    expect(localStorage.getItem(key)).toBeNull();
    expect(localStorage.getItem(unsentKey(fx.me.id, TAB))).toBeNull();
  });

  it('with files not sent in the chat is asked about, and said to be lost when the session dies', async () => {
    const off = hold(holdFiles(() => 1));
    const { queryClient, router } = await renderApp('/mail');
    await leaveTraces();
    await signOut();
    const dialog = await screen.findByRole('alertdialog', { name: "Un message n'est pas enregistré" });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    dead();
    await act(() => queryClient.invalidateQueries({ queryKey: ['accounts.list'] }));
    await waitFor(() => expect(loads).toEqual(['reload']));
    off();
    expect(router.state.location.search).toMatchObject({ notice: 'expiredLost' });
    await expectNothingLeft();
  });

  it('in another tab is asked about too', async () => {
    const tab = new BroadcastChannel('plimail-unsaved');
    hold(() => tab.close());
    tab.addEventListener('message', ({ data }) => {
      if (data.ask) tab.postMessage({ user: data.user, risk: true });
    });
    await renderApp('/mail');
    await leaveTraces();
    await signOut();
    await screen.findByRole('alertdialog', { name: "Un message n'est pas enregistré" });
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
    await leaveTraces();
    await writeDraft('Devis');
    resetMockSession('locked');
    await act(() => queryClient.invalidateQueries({ queryKey: ['auth.me'] }));
    server.use(mock('auth.unlock', () => ({ error: 'Too many attempts', signedOut: true }), 401));
    await userEvent.type(await screen.findByLabelText('Code PIN'), '999999');
    letGo();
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
