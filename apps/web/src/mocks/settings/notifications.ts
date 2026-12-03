import { route } from '@plimail/client';
import type { RequestHandler } from 'msw';
import * as fx from '../fixtures.ts';
import { notifyRulesHandlers, withNotificationFolders } from '../notifyRules.ts';
import { body, fail, mockRoute } from './route.ts';

type Sub = { endpoint: string; keys: { p256dh: string; auth: string } };

/** What the mock server holds and received, for tests to look at. */
export const notificationsMock = {
  muted: new Map<string, boolean>(),
  /** The server answers 503 to the VAPID key when push is not configured. */
  vapidMissing: false,
  subscribes: [] as Sub[],
  unsubscribes: [] as { endpoint: string }[],
};

export const notificationsHandlers: RequestHandler[] = [
  ...notifyRulesHandlers,
  mockRoute(route('accounts.list'), () =>
    withNotificationFolders(
      fx.accounts.map((a) => ({ ...a, notifications_muted: notificationsMock.muted.get(a.id) ?? false })),
    ),
  ),
  mockRoute(route('accounts.update'), async ({ params, request }) => {
    const id = String(params.id);
    const account = fx.accounts.find((a) => a.id === id);
    if (!account) return fail(404, 'Account not found');
    const patch = await body<{ notifications_muted?: boolean }>(request);
    if (patch.notifications_muted !== undefined) notificationsMock.muted.set(id, patch.notifications_muted);
    return { ...account, notifications_muted: notificationsMock.muted.get(id) ?? false };
  }),
  mockRoute(route('auth.pushVapidKey'), () =>
    notificationsMock.vapidMissing
      ? fail(503, 'Push notifications are not configured on this server.')
      : { publicKey: 'BHVhcGlkLXRlc3Qta2V5' },
  ),
  mockRoute(route('auth.pushSubscribe'), async ({ request }) => {
    notificationsMock.subscribes.push(await body<Sub>(request));
    return { ok: true };
  }),
  mockRoute(route('auth.pushUnsubscribe'), async ({ request }) => {
    notificationsMock.unsubscribes.push(await body<{ endpoint: string }>(request));
    return { ok: true };
  }),
];

/** Puts the mock state back as it was (between tests). */
export function resetNotificationsMocks() {
  notificationsMock.muted.clear();
  notificationsMock.vapidMissing = false;
  notificationsMock.subscribes.length = 0;
  notificationsMock.unsubscribes.length = 0;
}
