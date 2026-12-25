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
  vi.setSystemTime(new Date('2026-12-01T14:20:00+01:00'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const week = '/calendar?week=2026-11-30';
const at = (name: Parameters<typeof route>[0]) => `*${route(name).path}`;
const column = (day: string) => document.querySelector<HTMLElement>(`[data-day="${day}"]`) as HTMLElement;
const scroller = () => screen.getByRole('region', { name: 'Semaine' });

/** jsdom scrolls nothing: the offset is kept as the grid sets it. */
function scrolls() {
  const offsets = new WeakMap<Element, number>();
  vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(function (this: Element) {
    return offsets.get(this) ?? 0;
  });
  vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (this: Element, v: number) {
    offsets.set(this, v);
  });
}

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

describe('the hours of the week', () => {
  it('are the 24 of the day, each labelled and as high as the others, nothing folded away', async () => {
    await renderApp(week);
    const sport = await screen.findByRole('button', { name: /Sport/ });
    // 18:00, after work: in the grid like the others.
    expect(sport.closest('[data-day]')?.getAttribute('data-day')).toBe('2026-12-04');
    const body = document.querySelector<HTMLElement>('[data-print-body]') as HTMLElement;
    expect(body.style.height).toBe('1512px');
    const labels = [...body.querySelectorAll('[aria-hidden="true"] > span')].map((e) => e.textContent);
    expect(labels).toHaveLength(24);
    expect([labels[0], labels[14], labels[23]]).toEqual(['00:00', '14:00', '23:00']);
    expect(document.querySelector('[data-strip]')).toBeNull();
  });

  it('open on the start of work, or on now when it is late', async () => {
    scrolls();
    await renderApp('/calendar?week=2026-12-07');
    expect(scroller().scrollTop).toBe(504);
    vi.setSystemTime(new Date('2026-12-01T21:00:00+01:00'));
    document.body.innerHTML = '';
    await renderApp(week);
    const all = screen.getAllByRole('region', { name: 'Semaine' });
    expect(all[all.length - 1]?.scrollTop).toBe(1197);
  });

  it('let an event be created at 20:00 and at 07:00 from a click on the grid', async () => {
    const user = userEvent.setup();
    await renderApp(week);
    await screen.findByRole('button', { name: /Déjeuner Sophie/ });
    for (const [clientY, time] of [
      [1260, '20:00'],
      [441, '07:00'],
    ] as const) {
      await user.pointer([
        { keys: '[MouseLeft>]', target: column('2026-12-02'), coords: { clientY } },
        { keys: '[/MouseLeft]' },
      ]);
      const form = await screen.findByRole('dialog', { name: 'Nouvel événement' });
      expect((within(form).getByLabelText('Heure de début') as HTMLInputElement).value).toBe(time);
      await user.click(within(form).getByRole('button', { name: 'Annuler' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
  });

  it('scroll under a drag near their edge, and count what was scrolled in the new time', async () => {
    const user = userEvent.setup();
    scrolls();
    const sent = sentUpdates();
    await renderApp(week);
    const card = await screen.findByRole('button', { name: /Maquettes UI/ });
    const hours = scroller();
    vi.spyOn(hours, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      bottom: 400,
      height: 400,
      left: 0,
      right: 800,
      width: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const from = hours.scrollTop;
    await user.pointer([
      { keys: '[MouseLeft>]', target: card, coords: { clientX: 100, clientY: 300 } },
      { target: card, coords: { clientX: 100, clientY: 390 } },
    ]);
    expect(hours.scrollTop).toBe(from + 16);
    // 47 px of pointer and 16 of scroll: an hour.
    await user.pointer([
      { target: card, coords: { clientX: 100, clientY: 347 } },
      { keys: '[/MouseLeft]', target: card, coords: { clientX: 100, clientY: 347 } },
    ]);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ start: '2026-12-01T15:00:00.000Z' });
  });

  it('put a day every hour lower when the working hours are elsewhere, without changing their height', async () => {
    scrolls();
    server.use(
      http.get(at('auth.getPreferences'), () =>
        HttpResponse.json({ ...fx.preferences, workingHours: { start: 11, end: 16 } }),
      ),
    );
    await renderApp('/calendar?week=2026-12-07');
    await waitFor(() => expect(scroller().scrollTop).toBe(693));
  });
});
