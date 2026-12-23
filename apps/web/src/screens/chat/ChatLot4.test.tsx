// The chat's last server batch on the screen, against the mock server (mocks/chat.ts): the « Activer » bar and
// the state of the browser's push, the profile dialog (custom status, job title, name), what the chat shows of
// them, and who may manage a team.
import { route } from '@plimail/client';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setMyChatRole } from '../../mocks/chat.ts';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import {
  notificationsHandlers,
  notificationsMock,
  resetNotificationsMocks,
} from '../../mocks/settings/notifications.ts';
import { pushChoice, setPushChoice } from '../../settings/notifications/browserPush.ts';
import {
  browserPushEnv,
  type PushEnv,
  type PushSub,
  pushEnv,
  setPushEnv,
} from '../../settings/notifications/pushEnv.ts';
import { resetPushStore } from '../../settings/notifications/pushStore.ts';
import { chatProfileReady } from '../../test/chatProfile.ts';
import { renderApp } from '../../test/renderApp.tsx';

const SUPPORT = '00000000-0000-4000-8000-000000007101';
const GENERAL = '00000000-0000-4000-8000-000000007102';
const DM_CLAIRE = '00000000-0000-4000-8000-000000007201';
const PROFILE = /^Noé ?Profil et réglages$/;

const sub: PushSub = { endpoint: 'https://push.example.test/abc', keys: { p256dh: 'p-key', auth: 'a-key' } };

function fakePush(permission: NotificationPermission, subscribed = false) {
  const state = { permission, sub: subscribed ? sub : null };
  const env: PushEnv = {
    supported: () => true,
    notifications: () => true,
    brave: async () => false,
    permission: () => state.permission,
    requestPermission: async () => {
      state.permission = 'granted';
      return 'granted';
    },
    current: async () => state.sub,
    subscribe: async () => {
      state.sub = sub;
      return sub;
    },
    unsubscribe: async () => {
      state.sub = null;
    },
  };
  setPushEnv(env);
  return state;
}

beforeEach(() => {
  server.use(...notificationsHandlers);
  resetNotificationsMocks();
  resetPushStore();
  window.localStorage.clear();
});
afterEach(() => {
  server.events.removeAllListeners();
  setPushEnv(browserPushEnv);
  window.localStorage.clear();
});

const BAR = 'Recevoir les notifications de la messagerie sur cet ordinateur';

describe('the « Activer » bar of the chat', () => {
  it('offers the notifications while the browser is not subscribed, asks the permission and subscribes it', async () => {
    const state = fakePush('default');
    const user = userEvent.setup();
    await renderApp(`/chat?c=${GENERAL}`);
    const bar = await screen.findByRole('region', { name: 'Notifications de la messagerie' });
    expect(within(bar).getByText(BAR)).toBeTruthy();
    await user.click(within(bar).getByRole('button', { name: 'Activer' }));
    await waitFor(() => expect(screen.queryByText(BAR)).toBeNull());
    expect(state.permission).toBe('granted');
    expect(notificationsMock.subscribes).toEqual([sub]);
  });

  it('is offered to a browser that allowed notifications but holds no subscription', async () => {
    fakePush('granted', false);
    await renderApp(`/chat?c=${GENERAL}`);
    expect(await screen.findByText(BAR)).toBeTruthy();
  });

  it('is not shown once subscribed, when the browser blocks the notifications, or when it has no push', async () => {
    for (const setup of [() => fakePush('granted', true), () => fakePush('denied'), () => undefined]) {
      setup();
      setPushChoice(fx.me.id, 'on');
      const { unmount } = await renderApp(`/chat?c=${GENERAL}`);
      await screen.findByRole('heading', { level: 1, name: 'général' });
      await chatProfileReady();
      expect(screen.queryByText(BAR)).toBeNull();
      unmount();
      cleanup();
    }
  });

  it('goes away for good on « Pas maintenant », and the avatar menu still offers it', async () => {
    const state = fakePush('default');
    const user = userEvent.setup();
    const first = await renderApp(`/chat?c=${GENERAL}`);
    await user.click(await screen.findByRole('button', { name: 'Pas maintenant' }));
    expect(screen.queryByText(BAR)).toBeNull();
    first.unmount();
    await renderApp(`/chat?c=${GENERAL}`);
    await chatProfileReady();
    expect(screen.queryByText(BAR)).toBeNull();
    await user.click(await screen.findByRole('button', { name: PROFILE }));
    await user.click(
      await screen.findByRole('menuitemcheckbox', { name: 'Notifications sur cet ordinateur' }),
    );
    await waitFor(() => expect(notificationsMock.subscribes).toEqual([sub]));
    expect(state.permission).toBe('granted');
  });

  it('says so when the server has no push keys', async () => {
    fakePush('default');
    notificationsMock.vapidMissing = true;
    const user = userEvent.setup();
    await renderApp(`/chat?c=${GENERAL}`);
    await user.click(await screen.findByRole('button', { name: 'Activer' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/pas configuré sur ce serveur/);
    expect(notificationsMock.subscribes).toEqual([]);
  });
});

describe('a browser whose push service does not work', () => {
  const failing = (brave: boolean) => {
    fakePush('default');
    const calls = { subscribe: 0 };
    setPushEnv({
      ...pushEnv(),
      brave: async () => brave,
      subscribe: async () => {
        calls.subscribe++;
        throw new DOMException('Registration failed - push service error', 'AbortError');
      },
    });
    return calls;
  };

  it('Brave: names the setting to turn on, copies its address, and says Plimail notifies meanwhile', async () => {
    failing(true);
    const user = userEvent.setup();
    await renderApp(`/chat?c=${GENERAL}`);
    await user.click(await screen.findByRole('button', { name: 'Activer' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Brave coupe son service de notifications par défaut/);
    expect(alert.textContent).toMatch(/tant qu’il est ouvert dans un onglet/);
    expect(alert.textContent).toMatch(/AbortError/);
    await user.click(screen.getByRole('button', { name: 'Copier l’adresse' }));
    expect(await screen.findByText('Adresse copiée')).toBeTruthy();
    expect(await navigator.clipboard.readText()).toBe('brave://settings/privacy');
    expect(pushChoice(fx.me.id)).toBe('open');
    expect(notificationsMock.subscribes).toEqual([]);
  });

  it('is said once: neither the bar nor the failure is back at the next visit, which tries again without a word', async () => {
    const calls = failing(false);
    const user = userEvent.setup();
    const first = await renderApp(`/chat?c=${GENERAL}`);
    await user.click(await screen.findByRole('button', { name: 'Activer' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/ne répond pas/);
    first.unmount();
    cleanup();
    resetPushStore();
    const before = calls.subscribe;
    await renderApp(`/chat?c=${GENERAL}`);
    await chatProfileReady();
    await waitFor(() => expect(calls.subscribe).toBe(before + 1));
    expect(screen.queryByText(BAR)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('turns the push on by itself once the browser works again', async () => {
    fakePush('granted');
    setPushChoice(fx.me.id, 'open');
    await renderApp(`/chat?c=${GENERAL}`);
    await waitFor(() => expect(notificationsMock.subscribes).toEqual([sub]));
    await waitFor(() => expect(pushChoice(fx.me.id)).toBe('on'));
  });
});

describe('one push state for the whole page', () => {
  const MENU = { name: 'Notifications sur cet ordinateur' };
  const openMenu = async (user: ReturnType<typeof userEvent.setup>) => {
    await chatProfileReady();
    await user.click(await screen.findByRole('button', { name: PROFILE }));
    return screen.findByRole('menuitemcheckbox', MENU);
  };

  it('registers a subscription the user turned on with the server again when the chat opens, once', async () => {
    fakePush('granted', true);
    setPushChoice(fx.me.id, 'on');
    await renderApp(`/chat?c=${GENERAL}`);
    await waitFor(() => expect(notificationsMock.subscribes).toEqual([sub]));
    await chatProfileReady();
    // The menu and the bar mount their own readers: still one registration for the page.
    await waitFor(() => expect(screen.queryByText(BAR)).toBeNull());
    expect(notificationsMock.subscribes).toHaveLength(1);
  });

  it('does not register what the user turned off here, nor a subscription another user left in this browser', async () => {
    fakePush('granted', true);
    setPushChoice(fx.me.id, 'off');
    const first = await renderApp(`/chat?c=${GENERAL}`);
    await chatProfileReady();
    first.unmount();
    cleanup();
    resetPushStore();
    window.localStorage.setItem('plimail.push.choices', JSON.stringify({ 'someone-else': 'on' }));
    await renderApp(`/chat?c=${GENERAL}`);
    await chatProfileReady();
    expect(await screen.findByText(BAR)).toBeTruthy();
    expect(notificationsMock.subscribes).toEqual([]);
  });

  it('enabling in the bar shows the switch of the menu on, and turning it off there forgets the server and the browser', async () => {
    const state = fakePush('default');
    const user = userEvent.setup();
    await renderApp(`/chat?c=${GENERAL}`);
    await user.click(await screen.findByRole('button', { name: 'Activer' }));
    await waitFor(() => expect(screen.queryByText(BAR)).toBeNull());
    const item = await openMenu(user);
    expect(item.getAttribute('aria-checked')).toBe('true');
    await user.click(item);
    await waitFor(() => expect(notificationsMock.unsubscribes).toEqual([{ endpoint: sub.endpoint }]));
    expect(state.sub).toBeNull();
    expect(pushChoice(fx.me.id)).toBe('off');
    await waitFor(() =>
      expect(screen.getByRole('menuitemcheckbox', MENU).getAttribute('aria-checked')).toBe('false'),
    );
  });

  it('says where to allow the notifications when the browser blocks them, and the message outlives the menu', async () => {
    const state = fakePush('denied');
    setPushEnv({ ...pushEnv(), requestPermission: async () => state.permission });
    const user = userEvent.setup();
    await renderApp(`/chat?c=${GENERAL}`);
    await user.click(await openMenu(user));
    expect((await screen.findByRole('alert')).textContent).toMatch(/autorisez-les dans les réglages du site/);
    expect(notificationsMock.subscribes).toEqual([]);
  });

  it('says so too when the permission prompt is dismissed', async () => {
    const state = fakePush('default');
    setPushEnv({ ...pushEnv(), requestPermission: async () => state.permission });
    const user = userEvent.setup();
    await renderApp(`/chat?c=${GENERAL}`);
    await user.click(await screen.findByRole('button', { name: 'Activer' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/sans réponse/);
  });

  it('signing out hands the endpoint to the server and leaves nothing for the next user of this browser', async () => {
    fakePush('granted', true);
    setPushChoice(fx.me.id, 'on');
    const logouts: unknown[] = [];
    server.use(
      http.post('*/api/auth/logout', async ({ request }) => {
        logouts.push(await request.clone().json());
        return HttpResponse.json({ ok: true, endSessionUrl: null });
      }),
    );
    const user = userEvent.setup();
    await renderApp(`/chat?c=${GENERAL}`);
    await chatProfileReady();
    await user.click(await screen.findByRole('button', { name: PROFILE }));
    await user.click(await screen.findByRole('menuitem', { name: /Se déconnecter/ }));
    await waitFor(() => expect(logouts).toEqual([{ pushEndpoint: sub.endpoint }]));
    expect(pushChoice(fx.me.id)).toBeUndefined();
  });
});

/** The (i) tips open on hover: hover them one by one until the text shows. */
async function tipShows(user: ReturnType<typeof userEvent.setup>, text: RegExp) {
  for (const b of screen.getAllByRole('button', { name: 'Plus d’informations' })) {
    await user.hover(b);
    if (screen.queryByText(text)) return true;
  }
  return false;
}

describe('Réglages > Notifications, the state of this browser', () => {
  it('says not turned on, then on after « Activer »', async () => {
    fakePush('default');
    const user = userEvent.setup();
    await renderApp('/settings/notifications');
    expect(await screen.findByText('Non activées')).toBeTruthy();
    expect(await tipShows(user, /messages de la messagerie, même onglet fermé/)).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Activer' }));
    expect(await screen.findByText('Activées')).toBeTruthy();
    expect(await tipShows(user, /Ce navigateur est prévenu des nouveaux mails/)).toBe(true);
  });

  it('says blocked by the browser, and why nothing arrives', async () => {
    fakePush('denied');
    const user = userEvent.setup();
    await renderApp('/settings/notifications');
    expect(await screen.findByText('Bloquées par le navigateur')).toBeTruthy();
    expect(await tipShows(user, /rien n'arrivera tant qu'elles sont bloquées/)).toBe(true);
  });
});

describe('what the chat shows of a profile', () => {
  it('never shows the job title nor the status the server still sends', async () => {
    const { unmount } = await renderApp(`/chat?c=${DM_CLAIRE}`);
    const title = await screen.findByRole('heading', { level: 1, name: 'Claire Dubois' });
    const head = title.closest('header') as HTMLElement;
    await waitFor(() => expect(head.textContent).toMatch(/Absent/));
    expect(head.textContent).not.toMatch(/Comptable|En vacances/);
    unmount();
    await renderApp(`/chat?c=${SUPPORT}`);
    const aside = await screen.findByRole('complementary', { name: 'Détails de la discussion' });
    expect(await within(aside).findByText('Claire Dubois')).toBeTruthy();
    expect(aside.textContent).not.toMatch(/Comptable|Gérant|En vacances/);
  });

  it('opens a card from the name of an author, with what they show', async () => {
    const user = userEvent.setup();
    await renderApp(`/chat?c=${GENERAL}`);
    await screen.findByText('Voici les photos du nouvel atelier.');
    const main = await screen.findByRole('main');
    const author = (await within(main).findAllByRole('button', { name: 'Théo Rossier' }))[0] as HTMLElement;
    await user.click(author);
    const card = await screen.findByRole('dialog', { name: 'Théo Rossier' });
    expect(within(card).queryByText('Gérant')).toBeNull();
    expect(within(card).getByText('En ligne')).toBeTruthy();
  });
});

describe('who manages a team', () => {
  it('lets any member create a team, and puts them in it', async () => {
    setMyChatRole('member');
    const user = userEvent.setup();
    await renderApp(`/chat?c=${GENERAL}`);
    await user.click(await screen.findByRole('button', { name: 'Nouveau message' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Nouvelle équipe' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Nom de l’équipe'), 'achats');
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const nav = screen.getByRole('navigation', { name: 'Discussions de l’organisation' });
    expect(await within(nav).findByRole('link', { name: /achats/ })).toBeTruthy();
  });

  it('offers rename, members and delete to the creator and to an admin only', async () => {
    const user = userEvent.setup();
    const gear = async (id: string, heading: string) => {
      const { unmount } = await renderApp(`/chat?c=${id}`);
      await screen.findByRole('heading', { level: 1, name: heading });
      await screen.findByText(/\(vous\)/);
      await user.click(await screen.findByRole('button', { name: 'Réglages de l’équipe' }));
      const dialog = await screen.findByRole('dialog');
      const offered = within(dialog).queryByRole('button', { name: 'Modifier l’équipe' }) !== null;
      // The webhooks stay open to every member of the team.
      expect(within(dialog).getByText('Webhooks entrants')).toBeTruthy();
      unmount();
      cleanup();
      return offered;
    };
    // An admin manages every team.
    expect(await gear(GENERAL, 'général')).toBe(true);
    // A member manages the one they created (support) and not another's (général).
    setMyChatRole('member');
    expect(await gear(SUPPORT, 'support')).toBe(true);
    expect(await gear(GENERAL, 'général')).toBe(false);
  });

  it('keeps the members of the team when a creator who is not an admin renames it', async () => {
    setMyChatRole('member');
    const writes: unknown[] = [];
    server.events.on('request:start', async ({ request }) => {
      if (request.method === 'PATCH' && request.url.endsWith(`/api/chat/teams/${SUPPORT}`))
        writes.push(await request.clone().json());
    });
    const user = userEvent.setup();
    await renderApp(`/chat?c=${SUPPORT}`);
    await screen.findByRole('heading', { level: 1, name: 'support' });
    await user.click(await screen.findByRole('button', { name: 'Réglages de l’équipe' }));
    await user.click(await screen.findByRole('button', { name: 'Modifier l’équipe' }));
    const name = await screen.findByLabelText('Nom de l’équipe');
    await user.clear(name);
    await user.type(name, 'assistance');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect((writes[0] as { name: string; memberIds: string[] }).name).toBe('assistance');
    expect((writes[0] as { memberIds: string[] }).memberIds).toHaveLength(5);
  });

  it('says so when the server answers 403 chat_team_manager_required, on a change and on a deletion', async () => {
    server.use(
      http.patch(`*${route('chat.updateTeam').path}`, () =>
        HttpResponse.json({ error: 'no', code: 'chat_team_manager_required' }, { status: 403 }),
      ),
      http.delete(`*${route('chat.deleteTeam').path}`, () =>
        HttpResponse.json({ error: 'no', code: 'chat_team_manager_required' }, { status: 403 }),
      ),
    );
    const user = userEvent.setup();
    await renderApp(`/chat?c=${SUPPORT}`);
    await screen.findByRole('heading', { level: 1, name: 'support' });
    await user.click(await screen.findByRole('button', { name: 'Réglages de l’équipe' }));
    await user.click(await screen.findByRole('button', { name: 'Modifier l’équipe' }));
    await user.click(await screen.findByRole('button', { name: 'Enregistrer' }));
    const refused = /Seul le créateur de l’équipe ou un administrateur de l’organisation/;
    expect((await screen.findByText(refused)).textContent).toMatch(refused);
    await user.click(screen.getByRole('button', { name: 'Supprimer l’équipe' }));
    await user.click(
      await within(await screen.findByRole('alertdialog')).findByRole('button', { name: 'Supprimer' }),
    );
    expect(await within(screen.getByRole('alertdialog')).findByText(refused)).toBeTruthy();
  });
});
