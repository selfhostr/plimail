import { route } from '@plimail/client';
import { screen, within } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fx from '../mocks/fixtures.ts';
import { server } from '../mocks/server.ts';
import { renderApp } from '../test/renderApp.tsx';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T14:20:00+01:00'));
});
afterEach(() => vi.useRealTimers());

type Event = ReturnType<typeof fx.mockupWeekEvents>[number];
const event = (n: number, calendar: number, summary: string, start: string, end: string): Event => ({
  ...(fx.mockupWeekEvents()[0] as Event),
  id: `up-${n}`,
  calendarId: fx.calendars[calendar]?.id ?? '',
  summary,
  allDay: !start.includes('T'),
  start,
  end,
});

const list = async () => {
  const tile = await screen.findByRole('region', { name: 'À venir' });
  const items = await within(tile).findAllByRole('listitem');
  return items.map((li) => [li.textContent, li.querySelectorAll('[aria-hidden] > *').length]);
};

it('shows once what several calendars hold, with a dot for each, and leaves room for the rest', async () => {
  server.use(
    http.get(`*${route('calendar.listEvents').path}`, () =>
      HttpResponse.json({
        events: [
          event(1, 0, 'Congés', '2026-12-02', '2026-12-05'),
          event(2, 1, 'conges ', '2026-12-04', '2026-12-08'),
          event(3, 2, 'Congés', '2026-12-08', '2026-12-09'),
          event(4, 0, 'Atelier', '2026-12-02T08:00:00.000Z', '2026-12-02T09:00:00.000Z'),
          event(5, 1, 'Atelier', '2026-12-02T08:00:00.000Z', '2026-12-02T09:00:00.000Z'),
          event(6, 1, 'Atelier', '2026-12-02T10:00:00.000Z', '2026-12-02T11:00:00.000Z'),
          event(7, 1, 'Quatrième', '2026-12-03T10:00:00.000Z', '2026-12-03T11:00:00.000Z'),
        ],
      }),
    ),
  );
  await renderApp('/');
  expect(await list()).toEqual([
    ['CongésDemain', 3],
    ['AtelierDemain, 09:00', 2],
    ['AtelierDemain, 11:00', 1],
  ]);
});
