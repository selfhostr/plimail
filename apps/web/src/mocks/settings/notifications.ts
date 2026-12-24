import { route } from '@plimail/client';
import type { NotificationPlaces } from '@plimail/contract';
import type { RequestHandler } from 'msw';
import * as fx from '../fixtures.ts';
import { notifyRulesHandlers, withNotificationFolders } from '../notifyRules.ts';
import { body, fail, mockRoute } from './route.ts';

type Sub = { endpoint: string; keys: { p256dh: string; auth: string } };

/** What the mock server holds and received, for tests to look at. */
export const notificationsMock = {
  places: new Map<string, NotificationPlaces>(),
  /** The server answers 503 to the VAPID key when push is not configured. */
  vapidMissing: false,
  /** The endpoints the server already has for this user (`renew`). */
  known: [] as string[],
  subscribes: [] as Sub[],
  unsubscribes: [] as { endpoint: string }[],
};

const placesOf = (id: string) => {
  const notifications = notificationsMock.places.get(id) ?? 'all';
  return { notifications, notifications_muted: notifications === 'none' };
};

export const notificationsHandlers: RequestHandler[] = [
  ...notifyRulesHandlers,
  mockRoute(route('accounts.list'), () =>
    withNotificationFolders(fx.accounts.map((a) => ({ ...a, ...placesOf(a.id) }))),
  ),
  mockRoute(route('accounts.update'), async ({ params, request }) => {
    const id = String(params.id);
    const account = fx.accounts.find((a) => a.id === id);
    if (!account) return fail(404, 'Account not found');
    const patch = await body<{ notifications_muted?: boolean; notifications?: NotificationPlaces }>(request);
    const next =
      patch.notifications ??
      (patch.notifications_muted === undefined ? undefined : patch.notifications_muted ? 'none' : 'all');
    if (next) notificationsMock.places.set(id, next);
    return { ...account, ...placesOf(id) };
  }),
  mockRoute(route('auth.pushVapidKey'), () =>
    notificationsMock.vapidMissing
      ? fail(503, 'Push notifications are not configured on this server.')
      : { publicKey: 'BHVhcGlkLXRlc3Qta2V5' },
  ),
  mockRoute(route('auth.pushSubscribe'), async ({ request }) => {
    const sent = await body<Sub & { renew?: boolean }>(request);
    if (sent.renew && !notificationsMock.known.includes(sent.endpoint)) return { ok: true, renewed: false };
    notificationsMock.subscribes.push(sent);
    return sent.renew ? { ok: true, renewed: true } : { ok: true };
  }),
  mockRoute(route('auth.pushUnsubscribe'), async ({ request }) => {
    notificationsMock.unsubscribes.push(await body<{ endpoint: string }>(request));
    return { ok: true };
  }),
];

/** Puts the mock state back as it was (between tests). */
export function resetNotificationsMocks() {
  notificationsMock.places.clear();
  notificationsMock.vapidMissing = false;
  notificationsMock.subscribes.length = 0;
  notificationsMock.known.length = 0;
  notificationsMock.unsubscribes.length = 0;
}
