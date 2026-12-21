import { route } from '@plimail/client';
import { screen, waitFor, within } from '@testing-library/react';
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
  vi.setSystemTime(new Date('2026-12-01T14:20:00+01:00')); // Tuesday of the mockup's week
});
afterEach(() => vi.useRealTimers());

const week = '/calendar?week=2026-11-30';
const at = (name: Parameters<typeof route>[0]) => `*${route(name).path}`;

function eventsAre(
  extra: object[] = [],
  patch?: (e: ReturnType<typeof fx.mockupWeekEvents>[number]) => object,
) {
  const base = fx.mockupWeekEvents().map((e) => ({ ...e, ...(patch?.(e) ?? {}) }));
  server.use(http.get(at('calendar.listEvents'), () => HttpResponse.json({ events: [...base, ...extra] })));
}

const first = () => fx.mockupWeekEvents()[0] as ReturnType<typeof fx.mockupWeekEvents>[number];
const allDay = (summary: string, start: string, end: string, extra: object = {}) => ({
  ...first(),
  id: `ad-${summary}`,
  eventId: `00000000-0000-4000-8000-${String(summary.length).padStart(12, '0')}`,
  summary,
  allDay: true,
  start,
  end,
  timezone: null,
  ...extra,
});

describe('week view, as in the mockup', () => {
  it('gathers the events after the working hours in a strip under the grid', async () => {
    await renderApp(week);
    const grid = screen.getByRole('region', { name: 'Semaine' });
    await within(grid).findByRole('button', { name: /Déjeuner Sophie/ });
    // 18:00-19:00 on Friday: after the 08:00-18:00 the grid shows.
    expect(within(grid).queryByRole('button', { name: /Sport/ })).toBeNull();
    const strip = document.querySelector<HTMLElement>('[data-strip="after"]');
    expect(strip?.textContent).toContain('Après 18:00');
    expect(within(strip as HTMLElement).getByRole('button', { name: /18:00 Sport/ })).toBeTruthy();
    // The edge before is there too, empty.
    expect(
      within(document.querySelector('[data-strip="before"]') as HTMLElement).getAllByRole('button'),
    ).toHaveLength(1);
  });

  it('gathers the events before the working hours in a strip above the grid', async () => {
    eventsAre([], (e) =>
      e.summary === 'Revue backend'
        ? { start: '2026-11-30T05:30:00.000Z', end: '2026-11-30T06:30:00.000Z' }
        : {},
    );
    await renderApp(week);
    const strip = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-strip="before"]');
      if (!el) throw new Error('no strip');
      return el;
    });
    expect(strip.textContent).toContain('Avant 08:00');
    expect(within(strip).getByRole('button', { name: /06:30 Revue backend/ })).toBeTruthy();
  });

  it('draws an all-day event over its days as one bar', async () => {
    eventsAre([allDay('Salon', '2026-12-03', '2026-12-05'), allDay('Férié', '2026-12-04', '2026-12-05')]);
    await renderApp(week);
    const salon = await screen.findAllByRole('button', { name: /Salon/ });
    expect(salon).toHaveLength(1);
    expect(salon[0]?.style.gridColumn).toBe('4 / span 2');
    expect(salon[0]?.style.gridRow).toBe('1');
    // Overlapping: the second goes on the next row.
    expect(screen.getByRole('button', { name: /Férié/ }).style.gridRow).toBe('2');
  });

  it('marks what is over and the invitations not answered', async () => {
    eventsAre([], (e) => (e.summary === 'Dentiste' ? { myStatus: 'NEEDS-ACTION' } : {}));
    await renderApp(week);
    const dentist = await screen.findByRole('button', { name: /Dentiste/ });
    expect(dentist.hasAttribute('data-ask')).toBe(true);
    expect(dentist.textContent).toContain('à répondre');
    // Monday's review is over (it is Tuesday afternoon); Wednesday's rehearsal is not.
    expect(screen.getByRole('button', { name: /Revue backend/ }).hasAttribute('data-past')).toBe(true);
    expect(screen.getByRole('button', { name: /Bascule G4/ }).hasAttribute('data-past')).toBe(false);
  });

  it('keeps a lone event on the weekend where it is, in a narrower column', async () => {
    await renderApp(week);
    const lunch = await screen.findByRole('button', { name: /Repas de famille/ });
    expect(lunch.closest('[data-day]')?.getAttribute('data-day')).toBe('2026-12-06');
    const body = document.querySelector<HTMLElement>('[data-print-body]');
    // (jsdom writes the zero as 0px)
    expect(body?.style.gridTemplateColumns.replaceAll('0px', '0')).toBe(
      '104px minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) minmax(0, 0.64fr) minmax(0, 0.64fr)',
    );
  });
});

describe('day view, as in the mockup', () => {
  it('shows the week as bars, the current day marked, and goes to a day from them', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/calendar?week=2026-12-02&view=day');
    await screen.findByRole('button', { name: /Bascule G4/ });
    const bars = screen.getAllByRole('button', {
      name: /^(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche) \d+ (novembre|décembre) 2026, /,
    });
    expect(bars.map((b) => b.querySelector('.sr-only')?.textContent)).toEqual([
      'lundi 30 novembre 2026, 1 événement',
      'mardi 1 décembre 2026, 3 événements',
      'mercredi 2 décembre 2026, 1 événement',
      'jeudi 3 décembre 2026, 1 événement',
      'vendredi 4 décembre 2026, 1 événement',
      'samedi 5 décembre 2026, libre',
      'dimanche 6 décembre 2026, 1 événement',
    ]);
    expect(bars[2]?.getAttribute('aria-current')).toBe('date');
    await user.click(bars[3] as HTMLElement);
    expect(router.state.location.search).toEqual({ week: '2026-12-03', view: 'day' });
  });

  it('reads the whole week from the server, for the bars', async () => {
    const seen: URLSearchParams[] = [];
    server.use(
      http.get(at('calendar.listEvents'), ({ request }) => {
        seen.push(new URL(request.url).searchParams);
        return HttpResponse.json({ events: [] });
      }),
    );
    await renderApp('/calendar?week=2026-12-02&view=day');
    await waitFor(() => expect(seen.some((q) => q.get('from') === '2026-11-29T23:00:00.000Z')).toBe(true));
    expect(seen.find((q) => q.get('from') === '2026-11-29T23:00:00.000Z')?.get('to')).toBe(
      '2026-12-06T23:00:00.000Z',
    );
  });

  it('says when the next event begins, and says nothing about free time', async () => {
    await renderApp('/calendar?week=2026-12-01&view=day');
    await screen.findByRole('button', { name: /Maquettes UI/ });
    // 14:20 now, 15:00 next.
    expect(screen.getByText('Dans 40 min')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Maquettes UI/ }).textContent).toContain('Dans 40 min');
    expect(screen.queryByText(/libres?\b/, { ignore: '.sr-only, script, style' })).toBeNull();
    expect(screen.queryByText(/à répondre/i)).toBeNull();
  });

  it('shows the whole day of an evening event instead of a strip', async () => {
    await renderApp('/calendar?week=2026-12-04&view=day');
    const sport = await screen.findByRole('button', { name: /Sport/ });
    expect(sport.closest('[data-day]')?.getAttribute('data-day')).toBe('2026-12-04');
    // 18:30 widens the day: nothing waits in the strip after it.
    expect(
      within(document.querySelector('[data-strip="after"]') as HTMLElement).getAllByRole('button'),
    ).toHaveLength(1);
  });

  it('puts an all-day event above the hours', async () => {
    eventsAre([allDay('Salon', '2026-12-02', '2026-12-03')]);
    await renderApp('/calendar?week=2026-12-02&view=day');
    const salon = await screen.findByRole('button', { name: /Salon/ });
    expect(salon.closest('[data-day]')).toBeNull();
    expect(salon.style.gridColumn).toBe('1 / span 1');
  });
});

describe('list view, as in the mockup', () => {
  it('has one column of weeks, each with its band of seven bars and its days', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    await renderApp(`${week}&view=list`);
    const list = await screen.findByRole('region', { name: 'Prochains événements' });
    const first = await within(list).findByRole('region', { name: '30 nov. – 6 déc.' });
    expect(
      within(first).getAllByRole('button', {
        name: /^(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche) .*, /,
      }).length,
    ).toBe(7);
    expect(within(first).getByText('1 jour libre')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('À partir du 30 novembre');
    // Nothing after the last week that holds something (21–27 December in the fixtures): no empty bands for the rest.
    const weeks = [...list.querySelectorAll('section[aria-label]')].map((r) => r.getAttribute('aria-label'));
    expect(weeks.at(0)).toBe('30 nov. – 6 déc.');
    expect(weeks.at(-1)).toBe('21–27 déc.');
    expect(weeks).toHaveLength(4);
    // Today, and the day after.
    expect(within(first).getByText("Aujourd'hui")).toBeTruthy();
    expect(within(first).getByText('demain')).toBeTruthy();
    // The weekend: Saturday is free, Sunday has the family lunch.
    expect(within(first).getByText('Jour libre')).toBeTruthy();
    expect(
      within(first)
        .getAllByRole('heading', { level: 2 })
        .map((h) => h.textContent),
    ).toEqual(['lundi 30', 'mardi 1', 'mercredi 2', 'jeudi 3', 'vendredi 4', 'samedi 5', 'dimanche 6']);
  });

  it('puts the current time between the events of today', async () => {
    await renderApp(`${week}&view=list`);
    const now = await screen.findByRole('img', { name: 'Maintenant, 14:20' });
    expect(now.nextElementSibling?.textContent).toContain('Maquettes UI');
    expect(now.parentElement?.previousElementSibling?.textContent ?? '').toContain('Déjeuner Sophie');
  });

  it('scrolls to a day from its bar, and moves the list to a day it does not show', async () => {
    const user = userEvent.setup();
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const { router } = await renderApp('/calendar?week=2026-12-02&view=list');
    const list = await screen.findByRole('region', { name: 'Prochains événements' });
    await within(list).findByRole('heading', { name: 'jeudi 3' });
    await user.click(within(list).getByRole('button', { name: /^vendredi 4 décembre 2026/ }));
    expect(scroll).toHaveBeenCalled();
    // Monday is behind the anchor: no block to scroll to, so the list starts there.
    await user.click(within(list).getByRole('button', { name: /^lundi 30 novembre 2026/ }));
    expect(router.state.location.search).toEqual({ week: '2026-11-30', view: 'list' });
  });

  it('merges consecutive free days into one block', async () => {
    server.use(
      http.get(at('calendar.listEvents'), () =>
        HttpResponse.json({ events: fx.mockupWeekEvents().filter((e) => e.summary === 'Revue backend') }),
      ),
    );
    await renderApp(`${week}&view=list`);
    await screen.findByRole('button', { name: /Revue backend/ });
    // The week's band says it, and so does the block.
    expect(await screen.findAllByText('6 jours libres')).toHaveLength(2);
    expect(screen.getByText('mar. 1 – dim. 6')).toBeTruthy();
  });
});
