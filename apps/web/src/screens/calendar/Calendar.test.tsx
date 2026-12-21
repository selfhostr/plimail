import { route } from '@plimail/client';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T14:20:00+01:00')); // Tuesday of the mockup's week
});
afterEach(() => vi.useRealTimers());

const week = '/calendar?week=2026-11-30';

describe('agenda, week view', () => {
  it('shows the week with its days, today and every event with its time and place', async () => {
    await renderApp(week);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('30 nov. – 6 déc. 2026');
    const lunch = await screen.findByRole('button', { name: /Déjeuner Sophie/ });
    expect(lunch.textContent).toBe('Déjeuner Sophie12:00 – 13:30Café du Marché, Lausanne');
    expect(screen.getByRole('button', { name: /Revue backend/ }).textContent).toBe(
      'Revue backend09:00 – 10:00',
    );
    expect(
      screen.getAllByRole('button', {
        name: /^(?:\d\d:\d\d )?(Point|Déjeuner|Maquettes|Bascule|Dentiste|Sport|Repas|Revue)/,
      }),
    ).toHaveLength(8);
    const days = screen.getAllByText(/^[a-z]+ \d+ [a-zé]+ 2026$/).filter((e) => e.className === 'sr-only');
    expect(days.map((d) => d.parentElement?.textContent)).toEqual([
      'lundi 30 novembre 202630lun.',
      'mardi 1 décembre 20261mar.',
      'mercredi 2 décembre 20262mer.',
      'jeudi 3 décembre 20263jeu.',
      'vendredi 4 décembre 20264ven.',
      'samedi 5 décembre 20265sam.',
      'dimanche 6 décembre 20266dim.',
    ]);
  });

  it('draws the current time on today only', async () => {
    await renderApp(week);
    const now = screen.getByRole('img', { name: 'Maintenant, 14:20' });
    // On Tuesday's column only; 14:20 is 380 minutes below the 08:00 the grid starts at.
    expect(now.closest('[data-day]')?.getAttribute('data-day')).toBe('2026-12-01');
    expect(now.style.top).toBe('380px');
  });

  it('stretches the hours to the height the screen gives the grid', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.tagName === 'SECTION' ? 1200 : 0;
    });
    try {
      await renderApp(week);
      // 08:00 to 18:00 over 1200 px: two pixels a minute, so 14:20 is 760 px down.
      await waitFor(() =>
        expect(screen.getByRole('img', { name: 'Maintenant, 14:20' }).style.top).toBe('760px'),
      );
    } finally {
      height.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('draws no current time on another week', async () => {
    await renderApp('/calendar?week=2026-12-07');
    expect(screen.queryByRole('img', { name: /Maintenant/ })).toBeNull();
  });

  it('goes to the previous and next week and back to today, through ?week=', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp(week);
    await user.click(screen.getByRole('button', { name: 'Semaine suivante' }));
    expect(router.state.location.search).toEqual({ week: '2026-12-07' });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('7–13 déc. 2026');
    await user.click(screen.getByRole('button', { name: 'Semaine précédente' }));
    await user.click(screen.getByRole('button', { name: 'Semaine précédente' }));
    expect(router.state.location.search).toEqual({ week: '2026-11-23' });
    await user.click(screen.getByRole('button', { name: "Aujourd'hui" }));
    expect(router.state.location.search).toEqual({});
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('30 nov. – 6 déc. 2026');
  });

  it("brings the current time into view when « Aujourd'hui » is pressed on this week", async () => {
    const user = userEvent.setup();
    const scrolled: (string | null)[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.getAttribute('aria-label'));
    };
    try {
      const { router } = await renderApp(week);
      await user.click(screen.getByRole('button', { name: "Aujourd'hui" }));
      expect(router.state.location.search).toEqual({ week: '2026-11-30' });
      expect(scrolled).toEqual(['Maintenant, 14:20']);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('asks the API for the week in the browser zone', async () => {
    const seen: URLSearchParams[] = [];
    server.use(
      http.get(`*${route('calendar.listEvents').path}`, ({ request }) => {
        seen.push(new URL(request.url).searchParams);
        return HttpResponse.json({ events: [] });
      }),
    );
    await renderApp(week);
    await waitFor(() => expect(seen.some((q) => q.get('from') === '2026-11-29T23:00:00.000Z')).toBe(true));
    const q = seen.find((p) => p.get('from') === '2026-11-29T23:00:00.000Z');
    expect(q?.get('to')).toBe('2026-12-06T23:00:00.000Z');
    expect(q?.get('tz')).toBe('Europe/Zurich');
  });

  it('opens an event in a popover with its details', async () => {
    const user = userEvent.setup();
    await renderApp(week);
    await user.click(await screen.findByRole('button', { name: /Dentiste/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Dentiste' });
    expect(within(dialog).getByText('jeudi 3 décembre 2026, 14:30 – 15:30')).toBeTruthy();
    expect(within(dialog).getByText('Rue du Lac 12, Vevey')).toBeTruthy();
    expect(within(dialog).getByText('Perso')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Fermer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('says so when the events cannot be loaded', async () => {
    server.use(
      http.get(`*${route('calendar.listEvents').path}`, () =>
        HttpResponse.json({ error: 'x' }, { status: 500 }),
      ),
    );
    await renderApp(week);
    const alert = await screen.findByRole('alert', {}, { timeout: 5000 });
    expect(alert.textContent).toContain("Impossible de charger l'agenda.");
    expect(within(alert).getByRole('button', { name: 'Réessayer' })).toBeTruthy();
  });

  it('shows an all-day event in its own row, as one bar over its days', async () => {
    const [first] = fx.mockupWeekEvents();
    if (!first) throw new Error('no fixture');
    server.use(
      http.get(`*${route('calendar.listEvents').path}`, () =>
        HttpResponse.json({
          events: [
            { ...first, id: 'x', summary: 'Vacances', allDay: true, start: '2026-12-02', end: '2026-12-04' },
          ],
        }),
      ),
    );
    await renderApp(week);
    const bar = await screen.findAllByRole('button', { name: 'Vacances' });
    expect(bar).toHaveLength(1);
    expect(bar[0]?.style.gridColumn).toBe('3 / span 2'); // Wednesday and Thursday
  });
});

describe('agenda, left column', () => {
  it('shows the month of the week with today and the week marked, and opens a week from a day', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp(week);
    const month = screen.getByRole('region', { name: 'Décembre 2026' });
    expect(within(month).getAllByRole('button', { name: /\d{4}$/ })).toHaveLength(35);
    expect(
      within(month).getByRole('button', { name: 'mardi 1 décembre 2026' }).getAttribute('aria-current'),
    ).toBe('date');
    await user.click(within(month).getByRole('button', { name: 'jeudi 17 décembre 2026' }));
    expect(router.state.location.search).toEqual({ week: '2026-12-17' });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('14–20 déc. 2026');
  });

  it("puts the focus on today when « Aujourd'hui » is pressed on this month", async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/calendar?week=2026-12-01&view=month');
    await user.click(screen.getByRole('button', { name: "Aujourd'hui" }));
    expect(router.state.location.search).toEqual({ week: '2026-12-01', view: 'month' });
    expect(document.activeElement?.getAttribute('aria-current')).toBe('date');
    expect(document.activeElement?.closest('main')).toBeTruthy();
  });

  it('opens the week of a day of the next month, dimmed in the month shown', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp(week);
    const month = screen.getByRole('region', { name: 'Décembre 2026' });
    const day = within(month).getByRole('button', { name: 'samedi 2 janvier 2027' });
    expect(day.hasAttribute('data-outside')).toBe(true);
    await user.click(day);
    expect(router.state.location.search).toEqual({ week: '2027-01-02' });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('28 déc. 2026 – 3 janv. 2027');
  });

  it('pages through months without leaving the week', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp(week);
    await user.click(screen.getByRole('button', { name: 'Mois suivant' }));
    expect(screen.getByRole('region', { name: 'Janvier 2027' })).toBeTruthy();
    expect(router.state.location.search).toEqual({ week: '2026-11-30' });
  });

  it('lists the calendars and hides the events of one that is unticked', async () => {
    const user = userEvent.setup();
    const patched: unknown[] = [];
    server.use(
      http.patch(`*${route('calendar.updateCalendar').path}`, async ({ request, params }) => {
        patched.push([params.id, await request.json()]);
        return HttpResponse.json({ ...fx.calendars[1], visible: false });
      }),
    );
    await renderApp(week);
    const group = await screen.findByRole('group', { name: 'Agendas' });
    expect(
      within(group)
        .getAllByRole('checkbox')
        .map((c) => c.getAttribute('aria-label') ?? c.parentElement?.textContent),
    ).toEqual(['Perso', 'selfhostr', 'Famille', 'Jours fériés']);
    await screen.findByRole('button', { name: /Revue backend/ });
    await user.click(within(group).getByRole('checkbox', { name: 'selfhostr' }));
    expect(patched).toEqual([[fx.calendars[1]?.id, { visible: false }]]);
    await waitFor(() => expect(screen.queryByRole('button', { name: /Revue backend/ })).toBeNull());
    expect(screen.getByRole('button', { name: /Dentiste/ })).toBeTruthy();
  });
});
