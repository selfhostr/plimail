// An event's own colour (COLOR, RFC 7986): the palette a calendar offers, and what the writes refuse.
import { CALENDAR_COLORS } from '@plimail/contract';
import { afterEach, describe, expect, it } from 'vitest';
import { createKit, ics, type Kit } from '../calendar/testKit.ts';

let kit: Kit;
afterEach(async () => {
  await kit?.runtime().idle();
  await kit?.close();
});

// biome-ignore lint/suspicious/noExplicitAny: test helper reading loosely
const json = (res: Response): Promise<any> => res.json();
const range = '?from=2099-03-01T00:00:00Z&to=2099-03-08T00:00:00Z';
const create = (calendarId: string, over: Record<string, unknown> = {}) => ({
  calendarId,
  summary: 'Planning',
  start: '2099-03-01T09:00:00.000Z',
  end: '2099-03-01T10:00:00.000Z',
  ...over,
});
const [BLUE, GREEN, YELLOW, RED] = CALENDAR_COLORS;

/** Two calendars of one account, coloured blue and green. */
async function twoCalendars(k: Kit) {
  const work = await k.seedCalendar({ name: 'Work' });
  const home = await k.seedCalendar({ name: 'Home', accountId: work.accountId });
  await k.pg.db.updateTable('calendars').set({ color: BLUE }).where('id', '=', work.calendarId).execute();
  await k.pg.db.updateTable('calendars').set({ color: GREEN }).where('id', '=', home.calendarId).execute();
  return { work, home };
}

const putBodies = (k: Kit) => k.deps.calendar.seen.filter((r) => r.method === 'PUT').map((r) => r.body ?? '');

describe('event colours', () => {
  it('lists, per calendar, the palette without the colours of the other calendars', async () => {
    kit = await createKit();
    const { work, home } = await twoCalendars(kit);
    const list = await json(await kit.call('GET', '/api/calendar/calendars'));
    const of = (id: string) => list.find((c: { id: string }) => c.id === id).eventColors;
    expect(of(work.calendarId)).toEqual(CALENDAR_COLORS.filter((c) => c !== GREEN));
    expect(of(home.calendarId)).toEqual(CALENDAR_COLORS.filter((c) => c !== BLUE));
    // A hidden calendar's colour is free again.
    await kit.pg.db
      .updateTable('calendars')
      .set({ ignored: true })
      .where('id', '=', home.calendarId)
      .execute();
    const after = await json(await kit.call('GET', '/api/calendar/calendars'));
    expect(after[0].eventColors).toEqual([...CALENDAR_COLORS]);
  });

  it('writes the colour as COLOR, reads it back on the occurrence, and clears it with null', async () => {
    kit = await createKit();
    const { work } = await twoCalendars(kit);
    const res = await kit.call('POST', '/api/calendar/events', create(work.calendarId, { color: RED }));
    expect(res.status).toBe(200);
    const { eventId } = await json(res);
    expect(putBodies(kit)[0]).toContain('COLOR:tomato');
    const read = async () => (await json(await kit.call('GET', `/api/calendar/events${range}`))).events[0];
    expect(await read()).toMatchObject({ eventId, color: RED });
    // The event's own calendar colour is allowed; an edit that does not name the colour keeps it.
    expect((await kit.call('PATCH', `/api/calendar/events/${eventId}`, { color: YELLOW })).status).toBe(200);
    expect((await kit.call('PATCH', `/api/calendar/events/${eventId}`, { summary: 'Plan' })).status).toBe(
      200,
    );
    expect(await read()).toMatchObject({ summary: 'Plan', color: YELLOW });
    expect((await kit.call('PATCH', `/api/calendar/events/${eventId}`, { color: null })).status).toBe(200);
    expect(await read()).toMatchObject({ color: null });
    expect(putBodies(kit).at(-1)).not.toContain('COLOR');
  });

  it('refuses with 400 a colour of another calendar, or one off the palette, before writing', async () => {
    kit = await createKit();
    const { work, home } = await twoCalendars(kit);
    const refused = { error: 'This colour is not available for this calendar', code: 'color_unavailable' };
    for (const color of [GREEN, '#123456', 'red', '#4B6BFZ']) {
      const res = await kit.call('POST', '/api/calendar/events', create(work.calendarId, { color }));
      expect(res.status, color).toBe(400);
      expect(await json(res)).toEqual(refused);
    }
    expect(
      (await json(await kit.call('POST', '/api/calendar/events', create(work.calendarId, { color: 5 }))))
        .error,
    ).toBe('Invalid color');
    expect(putBodies(kit)).toHaveLength(0);
    const { eventId } = await json(await kit.call('POST', '/api/calendar/events', create(work.calendarId)));
    const patch = await kit.call('PATCH', `/api/calendar/events/${eventId}`, { color: GREEN });
    expect(patch.status).toBe(400);
    expect(await json(patch)).toEqual(refused);
    // Moved to Home, the event may wear its new calendar's colour, and no longer Work's.
    const moved = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
      calendarId: home.calendarId,
      color: BLUE,
    });
    expect(moved.status).toBe(400);
    const ok = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
      calendarId: home.calendarId,
      color: GREEN,
    });
    expect(ok.status).toBe(200);
  });

  it('refuses a colour the calendar of another account does not offer before the move there', async () => {
    kit = await createKit();
    const { work } = await twoCalendars(kit);
    const far = await kit.seedCalendar({ name: 'Far', username: 'x' });
    await kit.pg.db
      .updateTable('calendars')
      .set({ color: YELLOW })
      .where('id', '=', far.calendarId)
      .execute();
    const { eventId } = await json(await kit.call('POST', '/api/calendar/events', create(work.calendarId)));
    const writes = () =>
      kit.deps.calendar.seen.filter((r) => !['GET', 'REPORT', 'PROPFIND'].includes(r.method));
    const before = writes().length;
    const move = async (color: string | null) => {
      const res = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
        calendarId: far.calendarId,
        color,
      });
      expect(res.status).toBe(400);
      return (await json(res)).code;
    };
    // Work's own colour is fine where the event is, and not where it goes; Far's is the other way round.
    expect(await move(BLUE)).toBe('color_unavailable');
    expect(await move(YELLOW)).toBe('other_account');
    expect(await move(null)).toBe('other_account');
    expect(writes()).toHaveLength(before);
    const { events } = await json(await kit.call('GET', `/api/calendar/events${range}`));
    expect(events).toMatchObject([{ eventId, calendarId: work.calendarId }]);
  });

  it('reads a CSS3 name another client wrote as its hex, and an upper-case palette colour as the palette one', async () => {
    kit = await createKit();
    const { work } = await twoCalendars(kit);
    const event = (uid: string, color: string) =>
      ics({
        uid,
        summary: uid,
        start: '20990302T090000Z',
        end: '20990302T100000Z',
        extra: [`COLOR:${color}`],
      });
    await kit.seedEvent(work, 'a.ics', event('olive', 'Olive'));
    await kit.seedEvent(work, 'b.ics', event('royal', 'ROYALBLUE'));
    const { events } = await json(await kit.call('GET', `/api/calendar/events${range}`));
    const color = (s: string) => events.find((e: { summary: string }) => e.summary === s).color;
    expect(color('olive')).toBe('#808000');
    expect(color('royal')).toBe(BLUE);
    // Search hits carry it too (the search looks around today, not in 2099).
    const soon = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10).replaceAll('-', '');
    await kit.seedEvent(
      work,
      'c.ics',
      ics({
        uid: 'c',
        summary: 'Dentist',
        start: `${soon}T090000Z`,
        end: `${soon}T100000Z`,
        extra: ['COLOR:tomato'],
      }),
    );
    const search = await json(await kit.call('GET', '/api/calendar/events/search?q=dentist'));
    expect(search.events[0]).toMatchObject({ summary: 'Dentist', color: RED });
  });
});
