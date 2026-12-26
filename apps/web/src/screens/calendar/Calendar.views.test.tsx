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
  it('draws an all-day event over its days as one bar', async () => {
    eventsAre([allDay('Salon', '2026-12-03', '2026-12-05'), allDay('Férié', '2026-12-04', '2026-12-05')]);
    await renderApp(week);
    const salon = await screen.findAllByRole('button', { name: /Salon/ });
    expect(salon).toHaveLength(1);
    // The first column holds the calendars' names.
    expect(salon[0]?.style.gridColumn).toBe('5 / span 2');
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

  it('keeps a lone event on the weekend where it is, every column as wide', async () => {
    await renderApp(week);
    const lunch = await screen.findByRole('button', { name: /Repas de famille/ });
    expect(lunch.closest('[data-day]')?.getAttribute('data-day')).toBe('2026-12-06');
  });
});

describe('list view, as in the mockup', () => {
  const list = () => screen.findByRole('region', { name: 'Prochains événements' });
  /** Gives the list the width it takes to open the event picked beside it. */
  function wideScreen() {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1100);
  }
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("starts from today when « Aujourd'hui » is pressed on a list that holds it, but nothing on it", async () => {
    vi.setSystemTime(new Date('2026-12-20T14:20:00+01:00'));
    eventsAre([allDay('Bilan', '2026-12-30', '2026-12-31')]);
    const { router } = await renderApp('/calendar?week=2026-12-01&view=list');
    await within(await list()).findByRole('button', { name: /Bilan/ });
    await userEvent.click(screen.getByRole('button', { name: "Aujourd'hui" }));
    await waitFor(() => expect(router.state.location.search).toEqual({ view: 'list' }));
  });

  it('has the days that hold something, today and tomorrow named, the date under the others', async () => {
    eventsAre([allDay('Bilan', '2026-12-30', '2026-12-31'), allDay('Reprise', '2027-01-04', '2027-01-05')]);
    await renderApp('/calendar?week=2026-12-01&view=list');
    const region = await list();
    await within(region).findByRole('button', { name: /Bilan/ });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('À venir');
    const heads = within(region)
      .getAllByRole('heading', { level: 2 })
      .map((h) => h.parentElement?.textContent);
    // Saturday 5 holds nothing.
    expect(heads.slice(0, 5)).toEqual([
      "Aujourd'huimardi 1",
      'Demainmercredi 2',
      'Jeudi3 décembre',
      'Vendredi4 décembre',
      'Dimanche6 décembre',
    ]);
  });

  it('has a line for an event: hours, title over its place and people, and its calendar', async () => {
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
      '14:3015:30',
      'DentisteSion, avec Claire Dubois',
      'Perso',
    ]);
  });

  it('opens the event picked at the right, with each answer, and joins and edits it', async () => {
    const user = userEvent.setup();
    wideScreen();
    eventsAre([], (e) =>
      e.summary === 'Maquettes UI'
        ? {
            location: 'https://meet.google.com/abc-defg-hij',
            description: 'Revoir les <b>prix</b>',
            attendees: [
              { name: 'Claire Dubois', email: 'claire@example.com', status: 'ACCEPTED' },
              { name: 'Julien Favre', email: 'julien@example.com', status: null },
            ],
          }
        : {},
    );
    await renderApp('/calendar?week=2026-12-01&view=list');
    // 14:20 now: the first that is not over is open, without a press.
    const pane = await screen.findByRole('complementary', { name: 'Maquettes UI' });
    expect(pane.textContent).toContain('Mardi 1 décembre');
    expect(pane.textContent).toContain('dans 40 min');
    expect(pane.textContent).toContain('Visioconférence');
    expect(pane.textContent).toContain('Claire DuboisVient');
    expect(pane.textContent).toContain('Julien FavreN’a pas répondu');
    expect(within(pane).getByText('Revoir les <b>prix</b>')).toBeTruthy();
    expect(within(pane).getByRole('link', { name: 'Rejoindre' }).getAttribute('href')).toBe(
      'https://meet.google.com/abc-defg-hij',
    );
    await user.click(within(await list()).getByRole('button', { name: /Dentiste/ }));
    expect(screen.queryByRole('dialog')).toBeNull();
    const other = screen.getByRole('complementary', { name: 'Dentiste' });
    await user.click(within(other).getByRole('button', { name: 'Modifier' }));
    const form = await screen.findByRole('dialog', { name: "Modifier l'événement" });
    expect((within(form).getByLabelText('Titre') as HTMLInputElement).value).toBe('Dentiste');
  });

  it('opens a popover when the list is narrow', async () => {
    const user = userEvent.setup();
    await renderApp('/calendar?week=2026-12-01&view=list');
    const [row] = await within(await list()).findAllByRole('button', { name: /Dentiste/ });
    await user.click(row as HTMLElement);
    expect(await screen.findByRole('dialog', { name: 'Dentiste' })).toBeTruthy();
    expect(screen.queryByRole('complementary', { name: 'Dentiste' })).toBeNull();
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
    ).toEqual(['Exposition jusqu’au 10 décembreselfhostr', 'Congés jusqu’au 4 décembreselfhostr']);
    const ski = within(region).getAllByRole('button', { name: /Ski/ });
    expect(ski).toHaveLength(1);
    expect(ski[0]?.textContent).toContain('Jusqu’au 11 décembre');
    expect(ski[0]?.closest('section')?.querySelector('h2')?.textContent).toBe('Mardi');
  });

  it('puts the current time between the events of today', async () => {
    await renderApp('/calendar?week=2026-12-01&view=list');
    const now = await screen.findByRole('img', { name: 'Maintenant, 14:20' });
    expect(now.nextElementSibling?.textContent).toContain('Maquettes UI');
    expect(now.parentElement?.previousElementSibling?.textContent ?? '').toContain('Déjeuner Sophie');
  });
});
