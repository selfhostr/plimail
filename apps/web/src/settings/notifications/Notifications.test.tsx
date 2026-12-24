import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { watchPush } from '../../app/desktopPush.ts';
import * as fx from '../../mocks/fixtures.ts';
import { preferencePatches, resetPreferences } from '../../mocks/handlers.ts';
import { server } from '../../mocks/server.ts';
import {
  notificationsHandlers,
  notificationsMock,
  resetNotificationsMocks,
} from '../../mocks/settings/notifications.ts';
import { openManaged } from '../../test/dialogs.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { pushChoice, setPushChoice } from './browserPush.ts';
import { browserPushEnv, type PushEnv, type PushSub, setPushEnv } from './pushEnv.ts';
import { resetPushStore } from './pushStore.ts';

// This section's mock server answers before the app-wide one (which other screens share).
beforeEach(() => server.use(...notificationsHandlers));

const sub: PushSub = { endpoint: 'https://push.example.test/abc', keys: { p256dh: 'p-key', auth: 'a-key' } };

function fakeEnv(
  over: Partial<{
    supported: boolean;
    notifications: boolean;
    brave: boolean;
    /** The name of the error `subscribe` throws. */
    fails: string;
    permission: NotificationPermission;
    granted: NotificationPermission;
    sub: PushSub | null;
  }> = {},
) {
  const state = {
    permission: over.permission ?? 'default',
    sub: over.sub ?? null,
    keys: [] as string[],
    unsubscribed: 0,
  };
  const env: PushEnv = {
    supported: () => over.supported ?? true,
    notifications: () => over.notifications ?? over.supported ?? true,
    brave: async () => over.brave ?? false,
    permission: () => state.permission,
    requestPermission: async () => {
      state.permission = over.granted ?? 'granted';
      return state.permission;
    },
    current: async () => state.sub,
    subscribe: async (key) => {
      state.keys.push(key);
      if (over.fails) throw new DOMException('no', over.fails);
      state.sub = sub;
      return sub;
    },
    unsubscribe: async () => {
      state.unsubscribed++;
      state.sub = null;
    },
  };
  setPushEnv(env);
  return state;
}

beforeEach(() => {
  resetNotificationsMocks();
  resetPushStore();
  window.localStorage.clear();
});
afterEach(() => setPushEnv(browserPushEnv));

describe('settings notifications, this browser', () => {
  it('explains how to unblock when the permission is denied', async () => {
    fakeEnv({ permission: 'denied' });
    await renderApp('/settings/notifications');
    expect(await screen.findByText('Bloquées par le navigateur')).toBeTruthy();
    expect(screen.getByText(/^Autorisez-les dans les réglages du site/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Activer' })).toBeNull();
  });

  it('says so when the browser has no push', async () => {
    fakeEnv({ supported: false });
    await renderApp('/settings/notifications');
    expect(await screen.findByText('Indisponibles')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Activer' })).toBeNull();
  });

  it('asks the permission, subscribes and sends the subscription to the server', async () => {
    const state = fakeEnv();
    const user = userEvent.setup();
    await renderApp('/settings/notifications');
    expect(await screen.findByText('Non activées')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Activer' }));
    expect(await screen.findByText('Autorisées')).toBeTruthy();
    expect(state.keys).toEqual(['BHVhcGlkLXRlc3Qta2V5']);
    expect(notificationsMock.subscribes).toEqual([sub]);
    expect(screen.getByRole('button', { name: 'Désactiver' })).toBeTruthy();
  });

  it('says push is not configured when the server answers 503', async () => {
    fakeEnv();
    notificationsMock.vapidMissing = true;
    const user = userEvent.setup();
    await renderApp('/settings/notifications');
    await user.click(await screen.findByRole('button', { name: 'Activer' }));
    expect(await screen.findByText(/pas configuré sur ce serveur/)).toBeTruthy();
    expect(notificationsMock.subscribes).toEqual([]);
  });

  it.each([
    ['AbortError', false, /ne répond pas/, true],
    ['AbortError', true, /Brave coupe son service/, true],
    ['NotSupportedError', false, /ou pas dans une fenêtre privée/, true],
    ['InvalidAccessError', false, /a refusé de s’abonner/, true],
    ['NotAllowedError', false, /Notifications bloquées/, false],
  ])(
    '%s (Brave: %s) has its own words, and the page notifies by itself: %s',
    async (fails, brave, words, own) => {
      fakeEnv({ fails, brave });
      const user = userEvent.setup();
      await renderApp('/settings/notifications');
      await user.click(await screen.findByRole('button', { name: 'Activer' }));
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toMatch(words);
      expect(alert.textContent).toContain(fails);
      expect(screen.queryByText('Tant que Plimail est ouvert') !== null).toBe(own);
      expect(screen.queryByRole('button', { name: 'Copier l’adresse' }) !== null).toBe(brave);
    },
  );

  it.each([
    [401, /session a expiré/],
    [400, /refusé d’enregistrer/],
    [500, /n’a pas pu enregistrer/],
  ])('a %i of the server is not the fault of the browser', async (status, words) => {
    fakeEnv();
    server.use(http.post('*/api/auth/push/subscribe', () => HttpResponse.json({ error: 'x' }, { status })));
    const user = userEvent.setup();
    await renderApp('/settings/notifications');
    await user.click(await screen.findByRole('button', { name: 'Activer' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(words);
    // Nothing to replace: the push works here, the server will take it next time.
    expect(pushChoice(fx.me.id)).toBeUndefined();
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeTruthy();
  });

  it('keeps the last failure readable, with « Réessayer », and turns the page’s own notifications off', async () => {
    fakeEnv({ permission: 'granted', fails: 'AbortError' });
    setPushChoice(fx.me.id, 'open');
    const user = userEvent.setup();
    await renderApp('/settings/notifications');
    expect(await screen.findByText('Tant que Plimail est ouvert')).toBeTruthy();
    expect(await screen.findByText(/ne répond pas/)).toBeTruthy();
    // Known, not news: no alert.
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Désactiver' }));
    expect(await screen.findByText('Désactivées')).toBeTruthy();
    expect(screen.queryByText(/ne répond pas/)).toBeNull();
    expect(pushChoice(fx.me.id)).toBe('off');
  });

  it('takes over a subscription from before the choices were kept, when the server knows it as this user’s', async () => {
    fakeEnv({ permission: 'granted', sub });
    notificationsMock.known.push(sub.endpoint);
    await renderApp('/settings/notifications');
    expect(await screen.findByText('Autorisées')).toBeTruthy();
    // Then registered as any other one: waited for, or it would end in the next test.
    await waitFor(() => expect(notificationsMock.subscribes).toContainEqual(sub));
    expect(notificationsMock.subscribes[0]).toEqual({ ...sub, renew: true });
    expect(pushChoice(fx.me.id)).toBe('on');
  });

  it('leaves someone else’s subscription of this browser alone', async () => {
    fakeEnv({ permission: 'granted', sub });
    await renderApp('/settings/notifications');
    expect(await screen.findByText('Désactivées')).toBeTruthy();
    expect(notificationsMock.subscribes).toEqual([]);
    expect(pushChoice(fx.me.id)).toBeUndefined();
  });

  it('registers again after another sign-in on the same page', async () => {
    fakeEnv({ permission: 'granted', sub });
    setPushChoice(fx.me.id, 'on');
    const stop = watchPush(fx.me.id, () => {});
    await waitFor(() => expect(notificationsMock.subscribes).toHaveLength(1));
    stop(); // the session expired: the page went to the sign-in
    watchPush(fx.me.id, () => {})();
    await waitFor(() => expect(notificationsMock.subscribes).toHaveLength(2));
  });

  it('unsubscribes the browser and the server', async () => {
    const state = fakeEnv({ permission: 'granted', sub });
    setPushChoice(fx.me.id, 'on');
    const user = userEvent.setup();
    await renderApp('/settings/notifications');
    await user.click(await screen.findByRole('button', { name: 'Désactiver' }));
    expect(await screen.findByText('Désactivées')).toBeTruthy();
    expect(state.unsubscribed).toBe(1);
    expect(notificationsMock.unsubscribes).toEqual([{ endpoint: sub.endpoint }]);
  });
});

describe('settings notifications, sound', () => {
  it('writes the chosen sound and the volume, with the keys the previous app knew', async () => {
    fakeEnv({ supported: false });
    resetPreferences();
    const user = userEvent.setup();
    await renderApp('/settings/notifications');
    const select = await screen.findByRole('combobox', { name: 'Son d’un nouveau mail' });
    expect(select).toHaveProperty('value', 'tritone');
    await user.selectOptions(select, 'marimba');
    await waitFor(() => expect(preferencePatches).toContainEqual({ notificationSound: 'marimba' }));
    await openManaged(user, 'Sons', 'Régler');
    const slider = screen.getByRole('slider', { name: 'Volume' });
    fireEvent.change(slider, { target: { value: '40' } });
    fireEvent.keyUp(slider);
    await waitFor(() => expect(preferencePatches).toContainEqual({ notificationVolume: '40' }));
  });

  it('the Sons switch is on by default, turns every sound off and offers five soft sounds to hear', async () => {
    fakeEnv({ supported: false });
    resetPreferences();
    const user = userEvent.setup();
    await renderApp('/settings/notifications');
    const toggle = await screen.findByRole('switch', { name: 'Sons' });
    expect((toggle as HTMLInputElement).checked).toBe(true);
    const select = screen.getByRole('combobox', { name: 'Son d’un nouveau mail' });
    // None, then the five.
    expect(within(select).getAllByRole('option')).toHaveLength(6);
    const tune = await openManaged(user, 'Sons', 'Régler');
    expect(within(tune).getByRole('button', { name: /Écouter/ })).toHaveProperty('disabled', false);
    await user.click(within(tune).getByRole('button', { name: 'Fermer' }));
    await user.click(toggle);
    await waitFor(() => expect(preferencePatches).toContainEqual({ soundsEnabled: false }));
    await openManaged(user, 'Sons', 'Régler');
    expect((screen.getByRole('button', { name: /Écouter/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('settings notifications, per account', () => {
  it('silences one account on the computer, then on the phone too: that is the mute, kept after a reload', async () => {
    fakeEnv({ supported: false });
    const user = userEvent.setup();
    await renderApp('/settings/notifications');
    const on = (name: string) => (screen.getByRole('switch', { name }) as HTMLInputElement).checked;
    const [computer, phone] = ['Notifications de Perso : Ordinateur', 'Notifications de Perso : Téléphone'];
    await user.click(await screen.findByRole('switch', { name: computer }));
    await waitFor(() => expect([...notificationsMock.places.values()]).toEqual(['phone']));
    await user.click(screen.getByRole('switch', { name: phone }));
    await waitFor(() => expect([...notificationsMock.places.values()]).toEqual(['none']));
    await waitFor(() => expect([on(computer), on(phone)]).toEqual([false, false]));
    expect(on('Notifications de Gmail : Ordinateur')).toBe(true);
    await user.click(screen.getByRole('switch', { name: phone }));
    await waitFor(() => expect([...notificationsMock.places.values()]).toEqual(['phone']));
  });
});

describe('settings notifications, rules', () => {
  beforeEach(() => {
    resetPreferences();
    fakeEnv({ supported: false });
  });

  const patches = () => preferencePatches.map((p) => Object.keys(p).join(','));

  it('chooses the folders that notify, per account, the inbox by default', async () => {
    const user = userEvent.setup();
    const puts: unknown[] = [];
    server.events.on('request:start', async ({ request }) => {
      if (request.method === 'PUT' && request.url.endsWith('/notification-folders'))
        puts.push(await request.clone().json());
    });
    await renderApp('/settings/notifications');
    const open = await screen.findByRole('button', { name: 'Dossiers qui notifient pour Perso : Réception' });
    await user.click(open);
    const box = await screen.findByRole('group', { name: 'Dossiers de Perso' });
    expect(within(box).getByRole('checkbox', { name: 'Réception' })).toHaveProperty('checked', true);
    await user.click(within(box).getByRole('checkbox', { name: 'Archives' }));
    await waitFor(() => expect(puts).toEqual([{ folders: ['INBOX', 'Archive'] }]));
    await user.click(within(box).getByRole('checkbox', { name: 'Réception' }));
    await waitFor(() => expect(puts.at(-1)).toEqual({ folders: ['Archive'] }));
    expect(
      await screen.findByRole('button', { name: 'Dossiers qui notifient pour Perso : Archives' }),
    ).toBeTruthy();
    server.events.removeAllListeners();
  });

  it('hides the folders of a muted account', async () => {
    notificationsMock.places.set(fx.accounts[0]?.id as string, 'none');
    await renderApp('/settings/notifications');
    await screen.findByRole('switch', { name: 'Notifications de Perso : Ordinateur' });
    expect(screen.queryByRole('button', { name: /Dossiers qui notifient pour Perso/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Dossiers qui notifient pour Gmail/ })).toBeTruthy();
  });

  it('adds an important sender once it is an address, and removes it', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/notifications');
    const group = await openManaged(user, 'Toujours me prévenir pour');
    const field = within(group).getByRole('textbox', { name: 'Adresse' });
    await user.type(field, 'pas une adresse');
    await user.click(within(group).getByRole('button', { name: 'Ajouter' }));
    expect(within(group).getByText("Ce n'est pas une adresse mail.")).toBeTruthy();
    expect(preferencePatches).toEqual([]);
    await user.clear(field);
    await user.type(field, '  Boss@Corp.test {Enter}');
    await waitFor(() => expect(preferencePatches).toEqual([{ notifyVips: ['boss@corp.test'] }]));
    expect(await within(group).findByText('boss@corp.test')).toBeTruthy();
    await user.click(within(group).getByRole('button', { name: 'Retirer boss@corp.test' }));
    await waitFor(() => expect(preferencePatches.at(-1)).toEqual({ notifyVips: [] }));
  });

  it('sets quiet hours in the browser zone, with their days', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/notifications');
    const toggle = await screen.findByRole('switch', { name: 'Heures calmes' });
    expect(screen.queryByRole('button', { name: 'Modifier : Heures calmes' })).toBeNull();
    await waitFor(() => expect(toggle).toHaveProperty('disabled', false));
    await user.click(toggle);
    await waitFor(() =>
      expect(preferencePatches[0]).toEqual({
        quietHours: {
          enabled: true,
          start: '22:00',
          end: '07:00',
          days: [1, 2, 3, 4, 5, 6, 0],
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
      }),
    );
    expect(await screen.findByText('De 22:00 à 07:00')).toBeTruthy();
    const group = await openManaged(user, 'Heures calmes', 'Modifier');
    await user.selectOptions(within(group).getByRole('combobox', { name: 'De' }), '23:30');
    await waitFor(() => expect(preferencePatches.at(-1)).toMatchObject({ quietHours: { start: '23:30' } }));
    await user.click(within(group).getByRole('checkbox', { name: 'Dimanche' }));
    await waitFor(() =>
      expect(preferencePatches.at(-1)).toMatchObject({ quietHours: { days: [1, 2, 3, 4, 5, 6] } }),
    );
    expect(patches().every((k) => k === 'quietHours')).toBe(true);
  });

  it('lists the muted threads and unmutes one', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('*/api/auth/preferences', () =>
        HttpResponse.json({ ...fx.preferences, mutedThreads: [{ id: '<t1@x>', subject: 'Point hebdo' }] }),
      ),
    );
    await renderApp('/settings/notifications');
    expect(await screen.findByText('1 conversation')).toBeTruthy();
    await openManaged(user, 'Conversations muettes');
    const list = await screen.findByRole('list', { name: 'Conversations muettes' });
    await user.click(
      within(list).getByRole('button', { name: 'Réactiver les notifications de « Point hebdo »' }),
    );
    await waitFor(() => expect(preferencePatches).toEqual([{ mutedThreads: [] }]));
  });
});

describe('notifications from the reading pane', () => {
  beforeEach(() => resetPreferences());

  it('mutes the open thread and makes its sender important, from the "…" menu', async () => {
    const user = userEvent.setup();
    await renderApp(`/mail?m=${fx.id(7101)}`);
    const reading = await screen.findByRole('region', { name: 'Lecture' });
    await user.click(await within(reading).findByRole('button', { name: "Plus d'actions" }));
    // The rules are read when the message opens; until then the menu offers neither choice.
    await user.click(
      await screen.findByRole(
        'menuitem',
        { name: 'Couper les notifications de la conversation' },
        { timeout: 4000 },
      ),
    );
    await waitFor(() =>
      expect(preferencePatches).toEqual([
        { mutedThreads: [{ id: '<7101@mock.test>', subject: "Calendrier de l'Avent" }] },
      ]),
    );
    expect(await screen.findByText('Cette conversation ne notifiera plus.')).toBeTruthy();

    await user.click(within(reading).getByRole('button', { name: "Plus d'actions" }));
    expect(
      await screen.findByRole('menuitem', { name: 'Réactiver les notifications de la conversation' }),
    ).toBeTruthy();
    await user.click(screen.getByRole('menuitem', { name: 'Toujours notifier pour cet expéditeur' }));
    await waitFor(() => expect(preferencePatches.at(-1)).toEqual({ notifyVips: ['info@raiffeisen.ch'] }));
  });
});
