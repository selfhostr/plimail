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
afterEach(() => vi.useRealTimers());

const week = '/calendar?week=2026-11-30';
const at = (id: Parameters<typeof route>[0]) => `*${route(id).path}`;
const dentistOf = () => fx.mockupWeekEvents().find((e) => e.summary === 'Dentiste');

function eventsAre(patch: (e: ReturnType<typeof fx.mockupWeekEvents>[number]) => object) {
  const events = fx.mockupWeekEvents().map((e) => ({ ...e, ...patch(e) }));
  server.use(http.get(at('calendar.listEvents'), () => HttpResponse.json({ events })));
}

describe('agenda, the colour of one event', () => {
  it('offers the calendar colour and the free ones only, and sends the one chosen', async () => {
    const user = userEvent.setup();
    const sent: Record<string, unknown>[] = [];
    server.use(
      http.patch(at('calendar.updateEvent'), async ({ request }) => {
        sent.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ ok: true });
      }),
    );
    await renderApp(week);
    await user.click(await screen.findByRole('button', { name: /Dentiste/ }));
    const popover = await screen.findByRole('dialog', { name: 'Dentiste' });
    await user.click(within(popover).getByRole('button', { name: 'Modifier' }));
    const form = await screen.findByRole('dialog', { name: "Modifier l'événement" });
    const group = within(form).getByRole('group', { name: 'Couleur' });
    const own = fx.calendars.find((c) => c.id === dentistOf()?.calendarId);
    const others = fx.calendars.filter((c) => c.id !== own?.id).map((c) => c.color);
    const offered = within(group)
      .getAllByRole('radio')
      .map((r) => r.getAttribute('aria-label'));
    expect(offered[0]).toBe("Couleur de l'agenda");
    expect(
      (within(group).getByRole('radio', { name: "Couleur de l'agenda" }) as HTMLInputElement).checked,
    ).toBe(true);
    for (const color of others) expect(offered).not.toContain(color);
    expect(offered).toContain('#ef5b5b');
    await user.click(within(group).getByRole('radio', { name: '#ef5b5b' }));
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ lang: 'fr', scope: 'all', color: '#ef5b5b' });
  });

  it('draws an event in its own colour in the week', async () => {
    eventsAre((e) => (e.summary === 'Dentiste' ? { color: '#a36bff' } : {}));
    await renderApp(week);
    const dentist = await screen.findByRole('button', { name: /Dentiste/ });
    expect(dentist.style.getPropertyValue('--cal')).toBe('#a36bff');
    const other = screen.getByRole('button', { name: /Bascule G4/ });
    expect(other.style.getPropertyValue('--cal')).not.toBe('#a36bff');
  });
});
