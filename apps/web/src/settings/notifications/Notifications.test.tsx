import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { server } from '../../mocks/server.ts';
import {
  notificationsHandlers,
  notificationsMock,
  resetNotificationsMocks,
} from '../../mocks/settings/notifications.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { browserPushEnv, type PushEnv, type PushSub, setPushEnv } from './pushEnv.ts';

// This section's mock server answers before the app-wide one (which other screens share).
beforeEach(() => server.use(...notificationsHandlers));

const sub: PushSub = { endpoint: 'https://push.example.test/abc', keys: { p256dh: 'p-key', auth: 'a-key' } };

function fakeEnv(
  over: Partial<{
    supported: boolean;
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
    permission: () => state.permission,
    requestPermission: async () => {
      state.permission = over.granted ?? 'granted';
      return state.permission;
    },
    current: async () => state.sub,
    subscribe: async (key) => {
      state.keys.push(key);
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

beforeEach(() => resetNotificationsMocks());
afterEach(() => setPushEnv(browserPushEnv));

describe('settings notifications, this browser', () => {
  it('explains how to unblock when the permission is denied', async () => {
    fakeEnv({ permission: 'denied' });
    await renderApp('/settings/notifications');
    expect(await screen.findByText('Refusées')).toBeTruthy();
    expect(screen.getByText(/Autorise-les dans les réglages du site/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Activer' })).toBeNull();
  });

  it('says so when the browser has no push', async () => {
    fakeEnv({ supported: false });
    await renderApp('/settings/notifications');
    expect(await screen.findByText(/ne gère pas les notifications push/)).toBeTruthy();
  });

  it('asks the permission, subscribes and sends the subscription to the server', async () => {
    const state = fakeEnv();
    const user = userEvent.setup();
    await renderApp('/settings/notifications');
    expect(await screen.findByText('Pas encore demandées')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Activer' }));
    expect(await screen.findByText('Activées')).toBeTruthy();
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

  it('unsubscribes the browser and the server', async () => {
    const state = fakeEnv({ permission: 'granted', sub });
    const user = userEvent.setup();
    await renderApp('/settings/notifications');
    await user.click(await screen.findByRole('button', { name: 'Désactiver' }));
    expect(await screen.findByText('Désactivées')).toBeTruthy();
    expect(state.unsubscribed).toBe(1);
    expect(notificationsMock.unsubscribes).toEqual([{ endpoint: sub.endpoint }]);
  });
});

describe('settings notifications, per account', () => {
  it('mutes one account and keeps it muted after a reload', async () => {
    fakeEnv({ supported: false });
    const user = userEvent.setup();
    await renderApp('/settings/notifications');
    const toggle = await screen.findByRole('switch', { name: 'Notifications de Perso' });
    expect(toggle).toHaveProperty('checked', true);
    await user.click(toggle);
    await waitFor(() => expect(notificationsMock.muted.size).toBe(1));
    expect([...notificationsMock.muted.values()]).toEqual([true]);
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Notifications de Perso' })).toHaveProperty('checked', false),
    );
    const list = screen.getByRole('list', { name: 'Comptes mail' });
    expect(within(list).getByRole('switch', { name: 'Notifications de Gmail' })).toHaveProperty(
      'checked',
      true,
    );
  });
});
