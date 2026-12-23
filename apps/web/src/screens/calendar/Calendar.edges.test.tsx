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
  vi.setSystemTime(new Date('2026-12-01T14:20:00+01:00'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const week = '/calendar?week=2026-11-30';
const at = (name: Parameters<typeof route>[0]) => `*${route(name).path}`;

const strip = (which: 'before' | 'after') =>
  document.querySelector<HTMLElement>(`[data-strip="${which}"]`) as HTMLElement;
const toggle = (which: 'before' | 'after') =>
  within(strip(which)).getByRole('button', { name: /^(Avant|Après)/ });
const column = (day: string) => document.querySelector<HTMLElement>(`[data-day="${day}"]`) as HTMLElement;

function sentUpdates() {
  const sent: Record<string, unknown>[] = [];
  server.use(
    http.patch(at('calendar.updateEvent'), async ({ request }) => {
      sent.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({ ok: true });
    }),
  );
  return sent;
}

describe('the edges of the working hours', () => {
  it('are always there as buttons, a slim row when nothing is outside the hours', async () => {
    await renderApp('/calendar?week=2026-12-07');
    await waitFor(() => expect(strip('before')).toBeTruthy());
    expect(toggle('before').textContent).toBe('Avant 08:00');
    expect(toggle('before').getAttribute('aria-expanded')).toBe('false');
    expect(toggle('after').textContent).toBe('Après 18:00');
    expect(within(strip('after')).getAllByRole('button')).toHaveLength(1);
  });

  it('are not there when the working hours are the whole day', async () => {
    server.use(
      http.get(`*${route('auth.getPreferences').path}`, () =>
        HttpResponse.json({ ...fx.preferences, workingHours: { start: 0, end: 24 } }),
      ),
    );
    await renderApp(week);
    await screen.findByRole('button', { name: /Déjeuner Sophie/ });
    await waitFor(() => expect(document.querySelector('[data-strip]')).toBeNull());
  });

  it('open to the whole day on a click and fold back on a second, events included', async () => {
    const user = userEvent.setup();
    await renderApp(week);
    await screen.findByRole('button', { name: /Déjeuner Sophie/ });
    expect(within(strip('after')).getByRole('button', { name: /18:00 Sport/ })).toBeTruthy();
    expect(document.querySelector('[data-print-body]')?.getAttribute('style')).toContain('height: 600px');
    await user.click(toggle('after'));
    expect(toggle('after').getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('[data-print-body]')?.getAttribute('style')).toContain('height: 960px');
    // The event is in the grid now, on its day, a normal card.
    const sport = screen.getByRole('button', { name: /^Sport/ });
    expect(sport.closest('[data-day]')?.getAttribute('data-day')).toBe('2026-12-04');
    expect(within(strip('after')).queryByRole('button', { name: /Sport/ })).toBeNull();
    await user.click(toggle('after'));
    expect(document.querySelector('[data-print-body]')?.getAttribute('style')).toContain('height: 600px');
    expect(within(strip('after')).getByRole('button', { name: /18:00 Sport/ })).toBeTruthy();
  });

  it('stay open while the user moves between weeks and days', async () => {
    const user = userEvent.setup();
    await renderApp(week);
    await screen.findByRole('button', { name: /Déjeuner Sophie/ });
    await user.click(toggle('before'));
    await user.click(screen.getByRole('button', { name: 'Semaine suivante' }));
    await waitFor(() => expect(toggle('before').getAttribute('aria-expanded')).toBe('true'));
    expect(toggle('after').getAttribute('aria-expanded')).toBe('false');
    await user.click(screen.getByRole('button', { name: 'Jour' }));
    await waitFor(() => expect(toggle('before').getAttribute('aria-expanded')).toBe('true'));
  });

  it('let an event be created at 20:00 and at 07:00 from a click on the grid', async () => {
    const user = userEvent.setup();
    await renderApp(week);
    await screen.findByRole('button', { name: /Déjeuner Sophie/ });
    await user.click(toggle('after'));
    // The grid starts at 08:00: 20:00 is 720 px down.
    await user.pointer([
      { keys: '[MouseLeft>]', target: column('2026-12-02'), coords: { clientY: 720 } },
      { keys: '[/MouseLeft]' },
    ]);
    let form = await screen.findByRole('dialog', { name: 'Nouvel événement' });
    expect((within(form).getByLabelText('Heure de début') as HTMLInputElement).value).toBe('20:00');
    await user.click(within(form).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await user.click(toggle('before'));
    // The grid starts at 00:00: 07:00 is 420 px down.
    await user.pointer([
      { keys: '[MouseLeft>]', target: column('2026-12-02'), coords: { clientY: 420 } },
      { keys: '[/MouseLeft]' },
    ]);
    form = await screen.findByRole('dialog', { name: 'Nouvel événement' });
    expect((within(form).getByLabelText('Heure de début') as HTMLInputElement).value).toBe('07:00');
  });

  it('let an event be dragged from 17:00 to 19:00 once the evening is open', async () => {
    const user = userEvent.setup();
    const events = fx
      .mockupWeekEvents()
      .map((e) =>
        e.summary === 'Maquettes UI'
          ? { ...e, start: '2026-12-01T16:00:00.000Z', end: '2026-12-01T16:45:00.000Z' }
          : e,
      );
    server.use(http.get(at('calendar.listEvents'), () => HttpResponse.json({ events })));
    const sent = sentUpdates();
    await renderApp(week);
    const card = await screen.findByRole('button', { name: /Maquettes UI/ });
    await user.click(toggle('after'));
    await user.pointer([
      { keys: '[MouseLeft>]', target: card, coords: { clientX: 100, clientY: 100 } },
      { target: card, coords: { clientX: 100, clientY: 220 } },
      { keys: '[/MouseLeft]', target: card, coords: { clientX: 100, clientY: 220 } },
    ]);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      start: '2026-12-01T18:00:00.000Z',
      end: '2026-12-01T18:45:00.000Z',
    });
  });

  it('open on their own when an event is dragged over them', async () => {
    const user = userEvent.setup();
    await renderApp(week);
    const card = await screen.findByRole('button', { name: /Déjeuner Sophie/ });
    const row = strip('after');
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const [top, height] = this === row ? [600, 28] : [0, 0];
      return {
        top,
        bottom: top + height,
        height,
        width: 0,
        left: 0,
        right: 0,
        x: 0,
        y: top,
        toJSON: () => ({}),
      };
    });
    expect(toggle('after').getAttribute('aria-expanded')).toBe('false');
    await user.pointer([
      { keys: '[MouseLeft>]', target: card, coords: { clientX: 100, clientY: 300 } },
      { target: card, coords: { clientX: 100, clientY: 610 } },
    ]);
    await waitFor(() => expect(toggle('after').getAttribute('aria-expanded')).toBe('true'));
    expect(toggle('before').getAttribute('aria-expanded')).toBe('false');
    await user.pointer({ keys: '[/MouseLeft]', target: card });
  });

  it('keep an event in the edge row a normal card: it opens, with the mouse and the keyboard', async () => {
    const user = userEvent.setup();
    await renderApp(week);
    await screen.findByRole('button', { name: /Déjeuner Sophie/ });
    const chip = within(strip('after')).getByRole('button', { name: /18:00 Sport/ });
    await user.click(chip);
    expect(await screen.findByRole('dialog', { name: 'Sport' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    chip.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('dialog', { name: 'Sport' })).toBeTruthy();
  });

  it('are in the day view too, where an event after the hours widens the grid instead', async () => {
    const user = userEvent.setup();
    await renderApp('/calendar?week=2026-12-02&view=day');
    await screen.findAllByRole('button', { name: /Bascule G4/ });
    expect(toggle('before').textContent).toBe('Avant 08:00');
    await user.click(toggle('after'));
    expect(document.querySelector('[data-print-body]')?.getAttribute('style')).toContain('height: 960px');
  });
});
