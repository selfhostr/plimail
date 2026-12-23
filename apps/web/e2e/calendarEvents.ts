// Serves the agenda events of its own, in place of the fixtures' (the mock API's worker answers in the page).
import type { Page } from '@playwright/test';
import { calendars, mockupWeekEvents } from '../src/mocks/fixtures.ts';

export type Seed = { cal: number; title: string; start: string; end: string; extra?: object };

export async function serveEvents(page: Page, seeds: Seed[]) {
  const base = mockupWeekEvents()[0];
  const events = seeds.map((s, i) => ({
    ...base,
    id: `00000000-0000-4000-8000-${String(8000 + i).padStart(12, '0')}`,
    eventId: `00000000-0000-4000-8000-${String(8000 + i).padStart(12, '0')}`,
    calendarId: calendars[s.cal]?.id,
    summary: s.title,
    allDay: !s.start.includes('T'),
    start: s.start,
    end: s.end,
    ...s.extra,
  }));
  await page.addInitScript((list) => {
    const real = window.fetch;
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (method !== 'GET' || !url.pathname.endsWith('/calendar/events')) return real(input, init);
      const from = Date.parse(url.searchParams.get('from') ?? '');
      const to = Date.parse(url.searchParams.get('to') ?? '');
      return Response.json({
        events: list.filter((e) => Date.parse(e.start) < to && Date.parse(e.end) > from),
      });
    };
  }, events);
}

/** Three calendars with the same holidays on different days, twins at the same hour, a crowded day. */
export const HOLIDAYS: Seed[] = [
  { cal: 0, title: 'Vacances', start: '2026-12-23', end: '2027-01-04' },
  { cal: 1, title: 'Vacances', start: '2026-12-24', end: '2027-01-04' },
  { cal: 2, title: 'vacances', start: '2026-12-24', end: '2027-01-02', extra: { readOnly: true } },
  { cal: 3, title: 'Relever le compteur', start: '2026-12-24', end: '2026-12-25' },
  { cal: 3, title: 'Noël', start: '2026-12-25', end: '2026-12-26' },
  { cal: 1, title: 'Astreinte', start: '2026-12-25', end: '2026-12-28' },
  { cal: 0, title: 'Camping', start: '2026-12-22T09:00:00+01:00', end: '2026-12-22T11:30:00+01:00' },
  { cal: 1, title: 'Camping', start: '2026-12-22T09:00:00+01:00', end: '2026-12-22T11:30:00+01:00' },
  { cal: 1, title: 'Point équipe', start: '2026-12-22T13:30:00+01:00', end: '2026-12-22T14:30:00+01:00' },
  { cal: 2, title: 'Marché de Noël', start: '2026-12-23T12:00:00+01:00', end: '2026-12-23T13:30:00+01:00' },
  {
    cal: 1,
    title: 'Appel fournisseur',
    start: '2026-12-23T10:30:00+01:00',
    end: '2026-12-23T11:30:00+01:00',
  },
  { cal: 0, title: 'Randonnée', start: '2026-12-18T17:00:00+01:00', end: '2026-12-20T16:00:00+01:00' },
  { cal: 0, title: 'Entretien vélo', start: '2026-12-15', end: '2026-12-16' },
  { cal: 1, title: 'Livraison', start: '2026-12-15T09:00:00+01:00', end: '2026-12-15T10:00:00+01:00' },
  { cal: 0, title: 'Dentiste', start: '2026-12-09T14:00:00+01:00', end: '2026-12-09T15:00:00+01:00' },
];

/** The same with a day to live through: a call to join, a long exhibition, and what comes in January. */
export const BUSY: Seed[] = [
  ...HOLIDAYS.filter((s) => s.title !== 'Appel fournisseur'),
  {
    cal: 1,
    title: 'Appel fournisseur',
    start: '2026-12-23T10:30:00+01:00',
    end: '2026-12-23T11:30:00+01:00',
    extra: {
      location: 'https://meet.google.com/abc-defg-hij',
      attendees: [
        { name: 'Claire Dubois', email: 'claire@example.com', status: 'ACCEPTED' },
        { name: 'Julien Favre', email: 'julien@example.com', status: null },
      ],
    },
  },
  { cal: 1, title: 'Livraison', start: '2026-12-23T08:30:00+01:00', end: '2026-12-23T09:30:00+01:00' },
  { cal: 0, title: 'Repas', start: '2026-12-25T12:00:00+01:00', end: '2026-12-25T16:00:00+01:00' },
  { cal: 2, title: 'Repas', start: '2026-12-25T12:00:00+01:00', end: '2026-12-25T16:00:00+01:00' },
  { cal: 2, title: 'Exposition', start: '2026-12-01', end: '2027-01-11' },
  { cal: 1, title: 'Bilan', start: '2027-01-05T09:00:00+01:00', end: '2027-01-05T10:00:00+01:00' },
  { cal: 0, title: 'Ski', start: '2027-01-08', end: '2027-01-11' },
];
