// The event window as drawn: days and times written the person's way, a switch for the whole day, the last
// calendar used offered first, and the description of an event opened, its addresses followed.
import { route } from '@plimail/client';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { dayOf, pickDay } from '../../test/pickDay.ts';
import { renderApp } from '../../test/renderApp.tsx';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T14:20:00+01:00'));
  localStorage.removeItem('plimail.lastCalendar');
});
afterEach(() => vi.useRealTimers());

const week = '/calendar?week=2026-11-30';
const at = (id: Parameters<typeof route>[0]) => `*${route(id).path}`;

async function newForm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Nouvel événement' }));
  return screen.findByRole('dialog', { name: 'Nouvel événement' });
}

describe('the event window', () => {
  it('writes one day for an event of one day, and both once they differ', async () => {
    const user = userEvent.setup();
    await renderApp(week);
    const form = await newForm(user);
    const start = within(form).getByRole('button', { name: /^Date de début : / });
    expect(start.textContent).toBe('mar. 1 déc.');
    expect((within(form).getByLabelText('Heure de début') as HTMLInputElement).value).toBe('15:00');
    expect(within(form).queryByRole('button', { name: /^Date de fin : / })).toBeNull();

    await user.click(start);
    await user.click(screen.getByRole('button', { name: 'Autre jour de fin' }));
    const month = screen.getByRole('dialog', { name: 'Date de fin' });
    await waitFor(() => expect(month.contains(document.activeElement)).toBe(true));
    await user.keyboard('{ArrowRight}{Enter}');
    expect(dayOf(form, 'Date de fin')).toBe('2026-12-02');
    expect(dayOf(form, 'Date de début')).toBe('2026-12-01');

    pickDay(form, 'Date de fin', '2027-01-03');
    expect(within(form).getByRole('button', { name: /^Date de fin : / }).textContent).toBe(
      'dim. 3 janv. 2027',
    );
  });

  it('sends an end time before the start to the next day, and brings it back', async () => {
    const user = userEvent.setup();
    await renderApp(week);
    const form = await newForm(user);
    const end = within(form).getByLabelText('Heure de fin');
    fireEvent.change(end, { target: { value: '01:00' } });
    expect(dayOf(form, 'Date de fin')).toBe('2026-12-02');
    fireEvent.change(end, { target: { value: '17:00' } });
    expect(within(form).queryByRole('button', { name: /^Date de fin : / })).toBeNull();
    await user.click(within(form).getByRole('switch', { name: 'Toute la journée' }));
    expect(dayOf(form, 'Date de fin')).toBe('2026-12-01');
  });

  it('takes a time typed loosely, and says one it cannot read', async () => {
    const user = userEvent.setup();
    await renderApp(week);
    const form = await newForm(user);
    const start = within(form).getByLabelText('Heure de début') as HTMLInputElement;
    await user.clear(start);
    await user.type(start, '9h30');
    await user.tab();
    expect(start.value).toBe('09:30');
    expect((within(form).getByLabelText('Heure de fin') as HTMLInputElement).value).toBe('10:30');
    fireEvent.change(start, { target: { value: 'midi' } });
    fireEvent.blur(start);
    await user.click(within(form).getByRole('button', { name: 'Créer' }));
    expect((await within(form).findByRole('alert')).textContent).toBe('Vérifiez les dates et les heures.');
  });

  it('offers the calendar of the last event created', async () => {
    const user = userEvent.setup();
    const sent: { calendarId?: string }[] = [];
    server.use(
      http.post(at('calendar.createEvent'), async ({ request }) => {
        sent.push((await request.json()) as { calendarId?: string });
        return HttpResponse.json({ ok: true, eventId: fx.id(1) });
      }),
    );
    await renderApp(week);
    const form = await newForm(user);
    const calendar = within(form).getByLabelText('Agenda') as HTMLSelectElement;
    await user.selectOptions(calendar, 'Famille');
    const chosen = calendar.value;
    await user.click(within(form).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const next = await newForm(user);
    expect((within(next).getByLabelText('Agenda') as HTMLSelectElement).value).toBe(chosen);
  });

  it('shows the description of an event, line breaks kept and addresses followed', async () => {
    const user = userEvent.setup();
    server.use(
      http.get(at('calendar.listEvents'), () =>
        HttpResponse.json({
          events: [
            {
              ...fx.mockupWeekEvents()[0],
              summary: 'Repas',
              description: 'Apporter le dessert.\n<b>x</b> https://example.org/plan.',
              start: '2026-12-02T11:00:00.000Z',
              end: '2026-12-02T12:00:00.000Z',
              allDay: false,
            },
          ],
        }),
      ),
    );
    await renderApp(week);
    await user.click(await screen.findByRole('button', { name: /Repas/ }));
    const link = await screen.findByRole('link', { name: 'https://example.org/plan' });
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(link.parentElement?.textContent).toBe('Apporter le dessert.\n<b>x</b> https://example.org/plan.');
    expect(link.parentElement?.querySelector('b')).toBeNull();
  });
});
