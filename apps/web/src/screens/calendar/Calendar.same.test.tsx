// The same event held by several calendars, shown as one in the hours, the month and the list, and the rows of
// the calendars above the hours of the week, where nothing is joined.
import { route } from '@plimail/client';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { dayOf } from '../../test/pickDay.ts';
import { renderApp } from '../../test/renderApp.tsx';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T14:20:00+01:00'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const week = '/calendar?week=2026-11-30';
const at = (name: Parameters<typeof route>[0]) => `*${route(name).path}`;
type Event = ReturnType<typeof fx.mockupWeekEvents>[number];

let n = 0;
const event = (calendar: number, summary: string, start: string, end: string, extra: object = {}): Event => {
  const id = fx.id(7000 + n++);
  return {
    ...(fx.mockupWeekEvents()[0] as Event),
    id,
    eventId: id,
    calendarId: fx.calendars[calendar]?.id ?? '',
    summary,
    allDay: !start.includes('T'),
    start,
    end,
    ...extra,
  };
};
const holidays = (extra: object[] = [{}, {}, {}]) => [
  event(0, 'Congés', '2026-12-02', '2026-12-05', extra[0]),
  event(1, 'conges', '2026-12-03', '2026-12-06', extra[1]),
  event(2, 'Congés ', '2026-12-03', '2026-12-06', extra[2]),
];
const twins = (extra: object[] = [{}, {}]) => [
  event(0, 'Camping', '2026-12-02T09:00:00+01:00', '2026-12-02T10:00:00+01:00', extra[0]),
  event(1, 'Camping', '2026-12-02T09:00:00+01:00', '2026-12-02T10:00:00+01:00', extra[1]),
];

/** Serves `events`, and records the writes. */
function serve(events: Event[]) {
  const sent: { id: string; body: Record<string, unknown> }[] = [];
  server.use(
    http.get(at('calendar.listEvents'), () => HttpResponse.json({ events })),
    http.patch(at('calendar.updateEvent'), async ({ request, params }) => {
      sent.push({ id: String(params.eventId), body: (await request.json()) as Record<string, unknown> });
      return HttpResponse.json({ ok: true });
    }),
  );
  return sent;
}

const box = () =>
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 100,
    height: 80,
    top: 0,
    left: 0,
    right: 100,
    bottom: 80,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });

async function drag(target: HTMLElement, dx: number, dy = 0) {
  const user = userEvent.setup({ advanceTimers: () => {} });
  await user.pointer([
    { keys: '[MouseLeft>]', target, coords: { clientX: 10, clientY: 10 } },
    { target, coords: { clientX: 10 + dx, clientY: 10 + dy } },
    { keys: '[/MouseLeft]', target, coords: { clientX: 10 + dx, clientY: 10 + dy } },
  ]);
}

const zone = () => {
  const found = document.querySelector<HTMLElement>('[data-all-day]');
  if (!found) throw new Error('no rows');
  return found;
};
const [blue, green] = fx.calendars.map((c) => c.color);
const toMonth = async (router: Awaited<ReturnType<typeof renderApp>>['router']) => {
  await router.navigate({ to: '/calendar', search: { week: '2026-12-03', view: 'month' } });
  return screen.findByRole('region', { name: 'Mois' });
};

describe('one event for the same name', () => {
  it('stays apart above the hours of the week, a row per calendar with its name', async () => {
    serve(holidays());
    await renderApp(week);
    const bars = await within(await waitFor(zone)).findAllByRole('button', { name: /cong[eé]s/i });
    expect(bars.map((b) => [b.style.gridColumn, b.style.gridRow])).toEqual([
      ['4 / span 3', '1'],
      ['5 / span 3', '2'],
      ['5 / span 3', '3'],
    ]);
    expect(
      within(zone())
        .getAllByRole('group')
        .map((g) => g.textContent?.startsWith('Perso') || g.textContent),
    ).toHaveLength(3);
    expect(bars[0]?.style.getPropertyValue('--cal')).toBe(blue);
    expect(bars[1]?.style.getPropertyValue('--cal')).toBe(green);
    expect(screen.queryByRole('group', { name: 'Jours fériés' })?.closest('[data-all-day]')).toBeFalsy();
  });

  it('is one card at its hours, in the first calendar colour, the calendars in words', async () => {
    serve(twins());
    await renderApp(week);
    const cards = await screen.findAllByRole('button', { name: /Camping/ });
    expect(cards).toHaveLength(1);
    const card = cards[0] as HTMLElement;
    expect(card.style.getPropertyValue('--cal')).toBe(blue);
    expect(card.textContent).toContain('Perso et selfhostr');
    expect(card.querySelector('[data-dots]')).toBeNull();
    expect(card.style.left).toContain('0%'); // the whole width, not half a lane
  });

  it('is one in the month and the list, the calendars in words', async () => {
    serve([...holidays(), ...twins()]);
    const { router } = await renderApp(week);
    const month = await toMonth(router);
    const bar = await within(month).findAllByRole('button', { name: /cong[eé]s/i });
    expect(bar).toHaveLength(1);
    expect(bar[0]?.textContent).toContain('Perso, selfhostr et Famille');
    expect(bar[0]?.style.getPropertyValue('--cal')).toBe(blue);
    expect(within(month).getAllByRole('button', { name: /Camping/ })).toHaveLength(1);
    await router.navigate({ to: '/calendar', search: { week: '2026-12-02', view: 'list' } });
    const list = await screen.findByRole('region', { name: 'Prochains événements' });
    // Once, above the days, with every calendar.
    const bars = await within(list).findAllByRole('button', { name: /cong[eé]s/i });
    expect(bars).toHaveLength(1);
    expect(bars[0]?.textContent).toContain('Perso, selfhostr et Famille');
    expect(within(list).getAllByRole('button', { name: /Camping.*Perso et selfhostr/ })).toHaveLength(1);
  });
});

/** The bar that stands for several, in the month. */
const openBar = async () => {
  const { router } = await renderApp(week);
  const month = await toMonth(router);
  return within(month).findByRole('button', { name: /cong[eé]s/i });
};

describe('the popover of several events', () => {
  it('lists each with its calendar, dates, place and notes, and edits the one chosen', async () => {
    const user = userEvent.setup();
    const events = holidays([
      { location: 'Sion', description: 'Clés chez le voisin' },
      { readOnly: true },
      { location: 'Berne' },
    ]);
    const sent = serve(events);
    await user.click(await openBar());
    const dialog = await screen.findByRole('dialog', { name: 'Congés' });
    expect(within(dialog).getByText('3 événements du même nom')).toBeTruthy();
    const items = within(dialog).getAllByRole('listitem');
    expect(items.map((li) => li.querySelector('[data-calendar]')?.textContent)).toEqual([
      'Perso',
      'selfhostr',
      'Famille',
    ]);
    expect(items[0]?.textContent).toContain('mercredi 2 décembre 2026 – vendredi 4 décembre 2026');
    expect(items[0]?.textContent).toContain('SionClés chez le voisin');
    expect(items[2]?.textContent).toContain('Berne');
    expect(within(items[1] as HTMLElement).queryByRole('button')).toBeNull(); // read-only
    await user.click(within(dialog).getByRole('button', { name: 'Modifier, Famille' }));
    const form = await screen.findByRole('dialog', { name: "Modifier l'événement" });
    expect(dayOf(form, 'Date de début')).toBe('2026-12-03');
    const place = within(form).getByLabelText('Lieu');
    await user.clear(place);
    await user.type(place, 'Thoune');
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.id).toBe(events[2]?.eventId);
  });

  it('keeps two events of the same calendar both within reach', async () => {
    const user = userEvent.setup();
    serve([
      event(0, 'Camping', '2026-12-02T09:00:00+01:00', '2026-12-02T10:00:00+01:00'),
      event(0, 'Camping', '2026-12-02T09:00:00+01:00', '2026-12-02T10:00:00+01:00'),
    ]);
    await renderApp(week);
    await user.click(await screen.findByRole('button', { name: /Camping/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Camping' });
    expect(within(dialog).getAllByRole('button', { name: 'Supprimer, Perso' })).toHaveLength(2);
  });

  it('asks which one on a right-click, then shows the menu of that one', async () => {
    const user = userEvent.setup();
    const events = twins();
    const sent = serve(events);
    await renderApp(week);
    fireEvent.contextMenu(await screen.findByRole('button', { name: /Camping/ }));
    const which = await screen.findByRole('menu', { name: 'Quel événement Camping ?' });
    await user.click(within(which).getByRole('menuitem', { name: /selfhostr/ }));
    const menu = await screen.findByRole('menu', { name: "Actions de l'événement Camping" });
    await user.click(within(menu).getByRole('menuitem', { name: 'Famille' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ id: events[1]?.eventId, body: { calendarId: fx.calendars[2]?.id } });
  });

  it('opens on the event a search asked for, in its calendar row', async () => {
    const events = holidays();
    serve(events);
    await renderApp(`${week}&open=${events[1]?.id}`);
    expect(await screen.findByRole('dialog', { name: 'conges' })).toBeTruthy();
  });
});

describe('dragging what stands for several', () => {
  it('moves the only one that can be edited, in the month', async () => {
    const events = holidays([{ readOnly: true }, {}, { readOnly: true }]);
    const sent = serve(events);
    box();
    // The week is 100 px wide here, a day a seventh of it, and a week 80 px high.
    await drag(await openBar(), 15, 80);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      id: events[1]?.eventId,
      body: { start: '2026-12-11', end: '2026-12-14' },
    });
  });

  it('moves each calendar own bar in the week', async () => {
    const events = holidays();
    const sent = serve(events);
    box();
    await renderApp(week);
    await drag(await screen.findByRole('button', { name: 'conges' }), 200);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ id: events[1]?.eventId });
  });

  it('does nothing when several can be edited, or none', async () => {
    const sent = serve([...holidays(), ...twins([{ readOnly: true }, { readOnly: true }])]);
    box();
    const { router } = await renderApp(week);
    const card = await screen.findByRole('button', { name: /Camping/ });
    expect(card.querySelector('[data-resize]')).toBeNull();
    await drag(card, 0, 60);
    const bar = await within(await toMonth(router)).findByRole('button', { name: /cong[eé]s/i });
    expect(bar.querySelector('[data-resize]')).toBeNull();
    await drag(bar, 200);
    expect(sent).toEqual([]);
  });

  it('stretches it only when its end is the end of the bar', async () => {
    serve(holidays([{}, { readOnly: true }, { readOnly: true }])); // ends a day before the others
    expect((await openBar()).querySelector('[data-resize]')).toBeNull();
  });
});

describe('the rows above the hours', () => {
  it('cut a bar at the end of the week and say until when', async () => {
    serve([event(0, 'Vacances', '2026-12-02', '2027-01-04')]);
    await renderApp(week);
    const bar = await screen.findByRole('button', { name: /Vacances/ });
    expect(bar.hasAttribute('data-cut-end')).toBe(true);
    expect(bar.textContent).toBe('Vacancesjusqu’au 3 janvier');
  });

  it('take a row more where events of one calendar overlap, and show them all', async () => {
    serve(['Un', 'Deux', 'Trois'].map((name) => event(0, name, '2026-12-02', '2026-12-04')));
    await renderApp(week);
    await screen.findByRole('button', { name: 'Trois' });
    expect(
      within(zone())
        .getAllByRole('button')
        .map((b) => b.style.gridRow)
        .sort(),
    ).toEqual(['1', '2', '3']);
    expect(within(zone()).getAllByRole('group')).toHaveLength(1);
  });

  it('are a thin line when there is nothing', async () => {
    serve([]);
    await renderApp(week);
    await waitFor(() => expect(document.querySelector('[data-empty]')).toBeTruthy());
  });
});

describe('the month', () => {
  it('draws an event of several days as one bar a week, under it the timed ones, and counts the rest', async () => {
    serve([
      event(0, 'Semaine verte', '2026-12-04', '2026-12-09'),
      event(1, 'Tournoi', '2026-12-05T18:00:00+01:00', '2026-12-06T11:00:00+01:00'),
      ...['Un', 'Deux', 'Trois'].map((name, i) =>
        event(0, name, `2026-12-05T0${i + 7}:00:00+01:00`, `2026-12-05T0${i + 7}:30:00+01:00`),
      ),
    ]);
    await renderApp('/calendar?week=2026-12-03&view=month');
    const month = await screen.findByRole('region', { name: 'Mois' });
    const bars = await within(month).findAllByRole('button', { name: /Semaine verte/ });
    expect(
      bars.map((b) => [b.style.gridColumn, b.hasAttribute('data-cut-start'), b.hasAttribute('data-cut-end')]),
    ).toEqual([
      ['5 / span 3', false, true],
      ['1 / span 2', true, false],
    ]);
    // Said to a screen reader, which no longer meets it in each cell.
    expect(bars[0]?.textContent).toBe('Semaine verte, 4–8 déc.');
    const trip = within(month).getByRole('button', { name: /Tournoi/ });
    expect(trip.textContent).toBe('18:00 Tournoi, 5–6 déc.');
    expect(trip.style.gridRow).toBe('2');
    // Three lines on the 5th: two bars and one event, two events left.
    expect(within(month).getByRole('button', { name: /07:00/ })).toBeTruthy();
    expect(within(month).queryByRole('button', { name: /08:00/ })).toBeNull();
    expect(within(month).getByRole('button', { name: '+ 2 autres' })).toBeTruthy();
  });
});
