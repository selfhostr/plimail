// Subscribing to a calendar by URL (specs/api/calendar.md#calendarsubscribeics). The calendar then lives with
// the others: listed, renamed, recoloured, hidden and removed by the calendar routes
// (calendar/subscriptions.ts).
import { calendarRoutes } from '@plimail/contract';
import { FALLBACK_COLOR } from '../calendar/store.ts';
import { FeedError, publicSubscription, subscribe, subscriptionDeps } from '../calendar/subscriptions.ts';
import { COLOR_RE, messages } from '../calendar/validation.ts';
import { UserLimiter } from '../mail/imageProxy.ts';
import type { Api, RouteModule } from '../route.ts';

const R = Object.fromEntries(calendarRoutes.map((r) => [r.id, r])) as {
  [K in (typeof calendarRoutes)[number] as K['id']]: K;
};

export const registerCalendarSubscriptionRoutes: RouteModule = (api: Api) => {
  const { deps } = api;
  // One feed fetched at a time per user: the others wait their turn.
  const slots = new UserLimiter(1);

  api.route(
    R['calendar.subscribeIcs'],
    async (c, { body }) => {
      const userId = c.get('userId');
      if (body.color !== undefined && !COLOR_RE.test(body.color))
        return c.json({ error: 'Invalid color' }, 400);
      const color = (body.color ?? FALLBACK_COLOR).toLowerCase();
      try {
        const row = await slots.run(userId, () =>
          subscribe(subscriptionDeps(deps), userId, { url: body.url, name: body.name, color }),
        );
        return c.json(publicSubscription(row), 200);
      } catch (err) {
        if (!(err instanceof FeedError)) throw err;
        if (err.status === 400) return c.json({ error: err.message, code: err.code }, 400);
        return c.json({ error: err.message }, 502);
      }
    },
    {
      onInvalid: messages(
        { url: 'Invalid address', name: 'Invalid name', color: 'Invalid color' },
        'Invalid request',
      ),
    },
  );
};
