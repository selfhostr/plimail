// chat.presence, chat.presenceSettings, chat.updatePresenceSettings (specs/api/chat-presence.md): what each
// person the caller may know of shows, and the caller's own choice. The organisation is read on each request, as every
// chat route does; a user in none gets the chat's 404.
import { chatPresenceRoutes } from '@plimail/contract';
import { presenceTracker } from '../chat/presence.ts';
import { listOrgMembers, placeOf } from '../chat/store.ts';
import type { Api } from '../route.ts';
import { CHAT_NOT_FOUND } from './chat.ts';

export function registerChatPresenceRoutes(api: Api): void {
  const { deps } = api;
  const tracker = presenceTracker({ db: () => deps.db, hub: deps.hub, log: deps.log });
  const [presence, settings, update] = chatPresenceRoutes;
  const notFound = () => ({ error: 'Not found', code: CHAT_NOT_FOUND });

  api.route(presence, async (c) => {
    const seat = await placeOf(deps.db, c.get('userId'));
    if (!seat) return c.json(notFound(), 404);
    const members = await listOrgMembers(deps.db, seat, () => false);
    return c.json(
      {
        presence: await tracker.presenceOf(
          members.map((m) => m.id),
          seat.userId,
        ),
      },
      200,
    );
  });

  api.route(settings, async (c) => {
    const userId = c.get('userId');
    if (!(await placeOf(deps.db, userId))) return c.json(notFound(), 404);
    return c.json(await tracker.settingsOf(userId), 200);
  });

  api.route(update, async (c, { body }) => {
    const userId = c.get('userId');
    if (!(await placeOf(deps.db, userId))) return c.json(notFound(), 404);
    return c.json(await tracker.update(userId, body), 200);
  });
}
