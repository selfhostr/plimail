// The whole recurrence rule of a series (specs/api/calendar.md#calendarrecurrencesupport and the two after it):
// weekdays, "the Nth Thursday", and the exceptions listed for the List view. Writes go to the CalDAV server
// the way calendar.updateEvent does.
import { inviteInfo, seriesRecurrence, setSeriesRecurrence, validWireRule } from '@plimail/calendar';
import { calendarRoutes } from '@plimail/contract';
import type { Context } from 'hono';
import { davRoute } from '../addressBooks/davSlots.ts';
import { UUID_RE } from '../calendar/store.ts';
import { EventWrites, readOnly, writeFailure } from '../calendar/writes.ts';
import type { AppEnv } from '../env.ts';
import type { Api, RouteModule } from '../route.ts';
import { calendarWritesOff } from './helpers.ts';

const R = Object.fromEntries(calendarRoutes.map((r) => [r.id, r])) as {
  [K in (typeof calendarRoutes)[number] as K['id']]: K;
};

const eventNotFound = (c: Context<AppEnv>) => c.json({ error: 'Event not found' }, 404);

/**
 * What the server accepts. `following` ("this event and the ones after it"): `calendar.updateEvent` splits the
 * series there and `calendar.deleteEvent` ends it there. This route and `setEventReminders` take no such scope.
 */
export const RECURRENCE_SUPPORT = { rules: true, following: true, exceptions: true } as const;

export const registerCalendarRecurrenceRoutes: RouteModule = (api: Api) => {
  const { deps } = api;
  const writes = new EventWrites(deps);
  const dav = davRoute(api);

  api.route(R['calendar.recurrenceSupport'], (c) => c.json({ ...RECURRENCE_SUPPORT }, 200));

  api.route(R['calendar.getEventRecurrence'], async (c, { params }) => {
    const event = UUID_RE.test(params.eventId) ? await writes.event(c.get('userId'), params.eventId) : null;
    if (!event) return eventNotFound(c);
    return c.json(seriesRecurrence(event.ical), 200);
  });

  dav(
    R['calendar.setEventRecurrence'],
    async (c, { params, body }) => {
      const off = calendarWritesOff(c);
      if (off) return off;
      const userId = c.get('userId');
      const event = UUID_RE.test(params.eventId) ? await writes.event(userId, params.eventId) : null;
      if (!event) return eventNotFound(c);
      if (event.read_only) {
        const f = readOnly();
        return c.json(f.body, f.status);
      }
      if (body.rule && !validWireRule(body.rule as Parameters<typeof validWireRule>[0])) {
        return c.json({ error: 'Invalid recurrence' }, 400);
      }
      if ((body.scope ?? 'all') !== 'all') {
        return c.json({ error: 'Only the whole series can be changed here', code: 'scope_unsupported' }, 400);
      }
      // Guests are told of a change by calendar.updateEvent (iTIP); this route does not send mail, so it refuses
      // rather than change the date of a meeting behind their back.
      if (inviteInfo(event.ical).attendees.length) {
        return c.json(
          {
            error: 'This event has guests: change its recurrence from the event form',
            code: 'has_attendees',
          },
          409,
        );
      }
      try {
        const ical = setSeriesRecurrence(event.ical, body.rule as Parameters<typeof setSeriesRecurrence>[1]);
        const creds = await writes.credentialsFor(event);
        const etag = await writes.versionOf(event, creds);
        await writes.putKeepingMarkers(event.href, ical, creds, etag);
        await writes.storeFromServer(event.calendar_id, event.user_id, event.href, ical, creds);
        return c.json({ ok: true as const }, 200);
      } catch (err) {
        const f = await writeFailure(deps, err, event.account_id);
        return c.json(f.body, f.status);
      }
    },
    // Params are any string (checked above as a 404); what zod can refuse is the rule.
    { onInvalid: (c) => c.json({ error: 'Invalid recurrence' }, 400) },
  );
};
