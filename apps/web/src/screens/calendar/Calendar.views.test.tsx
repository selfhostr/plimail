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
  it('shows the week as a strip, the day marked, and goes to a day from it', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/calendar?week=2026-12-02&view=day');
    await screen.findAllByRole('button', { name: /Bascule G4/ });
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

  it('says when the next event begins, and lists what begins on the days after', async () => {
    eventsAre([allDay('Stage', '2026-12-02', '2026-12-05')]);
    await renderApp('/calendar?week=2026-12-01&view=day');
    const panel = await screen.findByRole('complementary', { name: 'À suivre' });
    // 14:20 now, 15:00 next.
    expect(await within(panel).findByText('Dans 40 min')).toBeTruthy();
    expect(within(panel).getByRole('heading', { name: /Maquettes UI/ })).toBeTruthy();
    const heads = within(panel).getAllByRole('heading', { level: 2 });
    expect(heads.map((h) => h.textContent).slice(1)).toEqual(['Demain, mercredi 2', 'Jeudi 3', 'Vendredi 4']);
    // Three days long, it is said once, on the day it begins.
    expect(within(panel).getAllByRole('button', { name: /Stage/ })).toHaveLength(1);
    expect(screen.queryByText(/libres?\b/, { ignore: '.sr-only, script, style' })).toBeNull();
  });

  it('edits the next event from the panel, and joins its call', async () => {
    const user = userEvent.setup();
    eventsAre([], (e) =>
      e.summary === 'Maquettes UI' ? { location: 'https://meet.google.com/abc-defg-hij' } : {},
    );
    await renderApp('/calendar?week=2026-12-01&view=day');
    const panel = await screen.findByRole('complementary', { name: 'À suivre' });
    const join = await within(panel).findByRole('link', { name: 'Rejoindre' });
    expect(join.getAttribute('href')).toBe('https://meet.google.com/abc-defg-hij');
    expect(join.getAttribute('rel')).toContain('noopener');
    expect(within(panel).getByText('Visioconférence')).toBeTruthy(); // not the link, spelled out
    await user.click(within(panel).getByRole('button', { name: 'Modifier' }));
    const form = await screen.findByRole('dialog', { name: "Modifier l'événement" });
    expect((within(form).getByLabelText('Titre') as HTMLInputElement).value).toBe('Maquettes UI');
  });

  it('says that nothing is left today, and gives the first event of another day', async () => {
    vi.setSystemTime(new Date('2026-12-01T22:00:00+01:00'));
    const { router } = await renderApp('/calendar?week=2026-12-01&view=day');
    const panel = await screen.findByRole('complementary', { name: 'À suivre' });
    expect(within(panel).getByText('Plus rien aujourd’hui.')).toBeTruthy();
    await router.navigate({ to: '/calendar', search: { week: '2026-12-03', view: 'day' } });
    expect(await screen.findByText('Premier rendez-vous')).toBeTruthy();
    expect(screen.queryByText(/^Dans /)).toBeNull();
  });

  it('shows the whole day of an evening event instead of a strip', async () => {
    await renderApp('/calendar?week=2026-12-04&view=day');
    const hours = within(document.querySelector('[data-day]') as HTMLElement);
    const sport = await hours.findByRole('button', { name: /Sport/ });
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
  const list = () => screen.findByRole('region', { name: 'Prochains événements' });

  it('has the days that hold something, today and tomorrow named, the month where it changes', async () => {
    eventsAre([allDay('Bilan', '2026-12-30', '2026-12-31'), allDay('Reprise', '2027-01-04', '2027-01-05')]);
    await renderApp('/calendar?week=2026-12-01&view=list');
    const region = await list();
    await within(region).findByRole('button', { name: /Bilan/ });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('À partir du 1 décembre');
    const heads = within(region)
      .getAllByRole('heading', { level: 2 })
      .map((h) => h.textContent);
    // Saturday 5 holds nothing.
    expect(heads.slice(0, 5)).toEqual(['mardi 1', 'mercredi 2', 'jeudi 3', 'vendredi 4', 'dimanche 6']);
    expect(within(region).getByText("aujourd'hui")).toBeTruthy();
    expect(within(region).getByText('demain')).toBeTruthy();
    expect(within(region).queryByText('janvier')).toBeNull(); // the 4th is past the thirty days
  });

  it('has a line for an event: hours, place, people and calendar', async () => {
    eventsAre([], (e) =>
      e.summary === 'Dentiste'
        ? {
            location: 'Sion',
            attendees: [{ name: 'Claire Dubois', email: 'claire@example.com', status: null }],
          }
        : {},
    );
    await renderApp(`${week}&view=list`);
    const row = await within(await list()).findByRole('button', { name: /Dentiste/ });
    expect([...row.children].map((c) => c.textContent)).toEqual([
      '14:30 – 15:30',
      '',
      'Dentiste',
      'Sion',
      'Claire Dubois',
      'Perso',
    ]);
  });

  it('says once, above the days, what is running, and on its first day what will last', async () => {
    eventsAre([
      allDay('Exposition', '2026-11-20', '2026-12-11'),
      allDay('Congés', '2026-12-01', '2026-12-05'),
      allDay('Ski', '2026-12-08', '2026-12-12'),
    ]);
    await renderApp('/calendar?week=2026-12-01&view=list');
    const region = await list();
    const strip = (await within(region).findByRole('heading', { name: 'En ce moment' }))
      .parentElement as HTMLElement;
    expect(
      within(strip)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([
      expect.stringContaining('Expositionjusqu’au 10 décembre'),
      expect.stringContaining('Congés1 décembre au 4 décembre'),
    ]);
    const ski = within(region).getAllByRole('button', { name: /Ski/ });
    expect(ski).toHaveLength(1);
    expect(ski[0]?.textContent).toContain('jusqu’au 11 décembre');
    expect(ski[0]?.closest('section')?.querySelector('h2')?.textContent).toBe('mardi 8');
  });

  it('puts the current time between the events of today', async () => {
    await renderApp('/calendar?week=2026-12-01&view=list');
    const now = await screen.findByRole('img', { name: 'Maintenant, 14:20' });
    expect(now.nextElementSibling?.textContent).toContain('Maquettes UI');
    expect(now.parentElement?.previousElementSibling?.textContent ?? '').toContain('Déjeuner Sophie');
  });
});
