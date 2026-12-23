// The same event held by several calendars, shown as one in every view, and the all-day zone of the week.
import { route } from '@plimail/client';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { resetEdges } from './edges.ts';

beforeEach(() => {
  resetEdges();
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

const colours = (el: Element) =>
  [...el.querySelectorAll<HTMLElement>('[data-dots] > *')].map((d) => d.style.getPropertyValue('--dot'));
const [blue, green, amber] = fx.calendars.map((c) => c.color);

describe('one event for the same name', () => {
  it('is one bar of the week over all the days, without a colour, a dot added where a calendar joins', async () => {
    serve(holidays());
    await renderApp(week);
    const bars = await screen.findAllByRole('button', { name: /cong[eé]s/i });
    expect(bars).toHaveLength(1);
    const bar = bars[0] as HTMLElement;
    expect(bar.style.gridColumn).toBe('3 / span 4');
    expect(bar.style.getPropertyValue('--card')).toBe('');
    // Wednesday the first calendar alone; from Thursday all three; Saturday the two that are left.
    const runs = [...bar.querySelectorAll<HTMLElement>('[style*="grid-column"]')];
    expect(runs.map((r) => [r.style.gridColumn, colours(r)])).toEqual([
      ['1 / span 1', [blue]],
      ['2 / span 2', [blue, green, amber]],
      ['4 / span 1', [green, amber]],
    ]);
    expect(bar.textContent).toContain('agendas : Perso, selfhostr, Famille');
  });

  it('is one card at its hours, with its dots', async () => {
    serve(twins());
    await renderApp(week);
    const cards = await screen.findAllByRole('button', { name: /Camping/ });
    expect(cards).toHaveLength(1);
    expect(colours(cards[0] as HTMLElement)).toEqual([blue, green]);
    expect((cards[0] as HTMLElement).style.left).toContain('0%'); // the whole width, not half a lane
  });

  it('is one in the day, the month and the list, and counts for one', async () => {
    serve([...holidays(), ...twins()]);
    const { router } = await renderApp('/calendar?week=2026-12-03&view=day');
    expect(await screen.findAllByRole('button', { name: /cong[eé]s/i })).toHaveLength(1);
    expect(screen.getByRole('button', { name: /^mercredi 2 décembre 2026, 2 événements/ })).toBeTruthy();
    await router.navigate({ to: '/calendar', search: { week: '2026-12-03', view: 'month' } });
    const month = await screen.findByRole('region', { name: 'Mois' });
    expect(await within(month).findAllByRole('button', { name: /cong[eé]s/i })).toHaveLength(1);
    expect(within(month).getAllByRole('button', { name: /Camping/ })).toHaveLength(1);
    await router.navigate({ to: '/calendar', search: { week: '2026-12-02', view: 'list' } });
    const list = await screen.findByRole('region', { name: 'Prochains événements' });
    // Once, in the strip of what is running, with every calendar.
    const bars = await within(list).findAllByRole('button', { name: /cong[eé]s/i });
    expect(bars.map(colours)).toEqual([[blue, green, amber]]);
    expect(within(list).getAllByRole('button', { name: /Camping.*Perso, selfhostr/ })).toHaveLength(1);
  });

  it('shows four dots at most, then how many more', async () => {
    serve(
      [0, 1, 2, 3, 0].map((c, i) =>
        event(c, 'Fête', '2026-12-02', '2026-12-03', i === 4 ? { calendarId: fx.id(9999) } : {}),
      ),
    );
    await renderApp(week);
    const bar = await screen.findByRole('button', { name: /Fête/ });
    expect(bar.querySelectorAll('[data-dots] > [style]')).toHaveLength(4);
    expect(bar.querySelector('[data-dots]')?.textContent).toBe('+1');
  });
});

describe('the popover of several events', () => {
  it('lists each with its calendar, dates, place and notes, and edits the one chosen', async () => {
    const user = userEvent.setup();
    const events = holidays([
      { location: 'Sion', description: 'Clés chez le voisin' },
      { readOnly: true },
      { location: 'Berne' },
    ]);
    const sent = serve(events);
    await renderApp(week);
    await user.click(await screen.findByRole('button', { name: /cong[eé]s/i }));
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
    expect((within(form).getByLabelText('Date de début') as HTMLInputElement).value).toBe('2026-12-03');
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

  it('opens on the event a search asked for, unfolding the zone when it is folded away', async () => {
    const events = [
      event(0, 'Un', '2026-11-30', '2026-12-07'),
      event(0, 'Deux', '2026-11-30', '2026-12-07'),
      ...holidays(),
    ];
    serve(events);
    await renderApp(`${week}&open=${events[3]?.id}`);
    expect(await screen.findByRole('dialog', { name: 'Congés' })).toBeTruthy();
    expect(document.querySelector('[data-merged]')?.hasAttribute('hidden')).toBe(false);
  });
});

describe('dragging what stands for several', () => {
  it('moves the only one that can be edited, in the week and in the month', async () => {
    const events = holidays([{ readOnly: true }, {}, { readOnly: true }]);
    const sent = serve(events);
    box();
    const { router } = await renderApp(week);
    await drag(await screen.findByRole('button', { name: /cong[eé]s/i }), 200);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      id: events[1]?.eventId,
      body: { start: '2026-12-05', end: '2026-12-08' },
    });
    await router.navigate({ to: '/calendar', search: { week: '2026-12-03', view: 'month' } });
    const month = await screen.findByRole('region', { name: 'Mois' });
    // The week is 100 px wide here, a day a seventh of it, and a week 80 px high.
    await drag(await within(month).findByRole('button', { name: /cong[eé]s/i }), 15, 80);
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({
      id: events[1]?.eventId,
      body: { start: '2026-12-11', end: '2026-12-14' },
    });
  });

  it('does nothing when several can be edited, or none', async () => {
    const sent = serve([...holidays(), ...twins([{ readOnly: true }, { readOnly: true }])]);
    box();
    await renderApp(week);
    const bar = await screen.findByRole('button', { name: /cong[eé]s/i });
    const card = screen.getByRole('button', { name: /Camping/ });
    expect(bar.querySelector('[data-resize]')).toBeNull();
    expect(card.querySelector('[data-resize]')).toBeNull();
    await drag(bar, 200);
    await drag(card, 0, 60);
    expect(sent).toEqual([]);
  });

  it('stretches it only when its end is the end of the bar', async () => {
    serve(holidays([{}, { readOnly: true }, { readOnly: true }])); // ends a day before the others
    await renderApp(week);
    const bar = await screen.findByRole('button', { name: /cong[eé]s/i });
    expect(bar.querySelector('[data-resize]')).toBeNull();
  });
});

describe('the all-day zone', () => {
  const four = () =>
    ['Un', 'Deux', 'Trois', 'Quatre'].map((name) => event(0, name, '2026-12-02', '2026-12-04'));
  const zone = () => document.querySelector<HTMLElement>('[data-all-day]') as HTMLElement;

  it('shows two rows, then « + n » on each day, which opens the rest', async () => {
    const user = userEvent.setup();
    serve(four());
    await renderApp(week);
    const more = await screen.findByRole('button', { name: '+ 2, jeudi 3 décembre 2026' });
    expect(screen.getAllByRole('button', { name: /^\+ 2, / })).toHaveLength(2);
    expect(within(zone()).queryByRole('button', { name: 'Trois' })).toBeNull();
    await user.click(more);
    const dialog = await screen.findByRole('dialog', { name: 'jeudi 3 décembre 2026' });
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(2);
    await user.click(within(dialog).getByRole('button', { name: /^Trois/ }));
    const details = await screen.findByRole('dialog', { name: 'Trois' });
    expect(within(details).getByRole('button', { name: 'Modifier' })).toBeTruthy();
  });

  it('unfolds with its arrow, and stays so on the next week and day', async () => {
    const user = userEvent.setup();
    serve([...four(), ...['A', 'B', 'C'].map((name) => event(0, name, '2026-12-08', '2026-12-09'))]);
    await renderApp(week);
    const arrow = await screen.findByRole('button', { name: 'Journée' });
    expect(arrow.getAttribute('aria-expanded')).toBe('false');
    await user.click(arrow);
    expect(within(zone()).getByRole('button', { name: 'Quatre' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^\+ / })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Semaine suivante' }));
    expect(await within(zone()).findByRole('button', { name: 'C' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Journée' }));
    expect(within(zone()).queryByRole('button', { name: 'C' })).toBeNull();
  });

  it('has no arrow when two rows are enough, and is a thin line when there is nothing', async () => {
    serve(four().slice(0, 1));
    const { router } = await renderApp(week);
    await screen.findByRole('button', { name: 'Un' });
    expect(screen.queryByRole('button', { name: 'Journée' })).toBeNull();
    await router.navigate({ to: '/calendar', search: { week: '2026-12-14' } });
    await waitFor(() => expect(document.querySelector('[data-empty]')).toBeTruthy());
    expect(screen.queryByText('Journée')).toBeNull();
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
