// notifications.* (specs/api/notifications.md): the user's server notifications. Every query is scoped by
// the session user (INV-24): an id of another user's notification is simply not marked.
import { notificationsRoutes } from '@plimail/contract';
import type { AppDeps } from '../env.ts';
import { NotificationStore } from '../notifications/store.ts';
import type { Api } from '../route.ts';

export const LIST_DEFAULT = 50;
export const LIST_MAX = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const stores = new WeakMap<AppDeps, NotificationStore>();

/** The notification store of an app (one per AppDeps), for the routes and for the engine's hooks in main.ts. */
export function notificationsOf(deps: AppDeps): NotificationStore {
  let store = stores.get(deps);
  if (!store) {
    store = new NotificationStore(deps.db, (userId, event) => deps.hub.send(userId, event), deps.log);
    stores.set(deps, store);
  }
  return store;
}

export function registerNotificationRoutes(api: Api): void {
  const [list, markRead, clear] = notificationsRoutes;
  const store = notificationsOf(api.deps);

  api.route(list, async (c, { query }) => {
    let limit = LIST_DEFAULT;
    if (query.limit !== undefined) {
      limit = Number(query.limit);
      if (!/^\d+$/.test(query.limit) || limit < 1) return c.json({ error: 'Invalid limit' }, 400);
      limit = Math.min(limit, LIST_MAX);
    }
    return c.json(await store.list(c.get('userId'), limit), 200);
  });

  api.route(
    markRead,
    async (c, { body }) => {
      if ('all' in body) {
        await store.markRead(c.get('userId'), 'all');
      } else {
        if (!body.ids.every((id) => UUID_RE.test(id))) return c.json({ error: 'Invalid ids' }, 400);
        await store.markRead(c.get('userId'), body.ids);
      }
      return c.json({ ok: true as const }, 200);
    },
    { onInvalid: (c) => c.json({ error: 'Invalid ids' }, 400) },
  );

  api.route(clear, async (c) => {
    await store.clear(c.get('userId'));
    return c.json({ ok: true as const }, 200);
  });
}
