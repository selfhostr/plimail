import { route } from '@plimail/client';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { browserNotifyEnv, setNotifyEnv } from './reminderNotify.ts';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T14:20:00+01:00'));
  localStorage.clear();
});
afterEach(() => vi.useRealTimers());

const week = '/calendar?week=2026-11-30';
const at = (id: Parameters<typeof route>[0]) => `*${route(id).path}`;
const user = () => userEvent.setup({ advanceTimers: () => {} });

type Rem = { kind: 'relative'; minutes: number } | { kind: 'absolute'; at: string };

/** Records the creation of an event and the reminders written for it. */
function recording(existing: Rem[] = []) {
  const created: Record<string, unknown>[] = [];
  const updated: Record<string, unknown>[] = [];
  const puts: { eventId: string; body: { reminders: Rem[]; scope?: string } }[] = [];
  server.use(
    http.post(at('calendar.createEvent'), async ({ request }) => {
      created.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({ ok: true, eventId: fx.id(77) });
    }),
    http.patch(at('calendar.updateEvent'), async ({ request }) => {
      updated.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({ ok: true });
    }),
    http.get(`*${route('calendar.getEventReminders').path}`, () =>
      HttpResponse.json({ reminders: existing }),
    ),
    http.put(`*${route('calendar.setEventReminders').path}`, async ({ request, params }) => {
      puts.push({ eventId: String(params.eventId), body: (await request.json()) as never });
      return HttpResponse.json({ ok: true });
    }),
  );
  return { created, updated, puts };
}

async function newForm(u: ReturnType<typeof userEvent.setup>) {
  await renderApp(week);
  await u.click(screen.getByRole('button', { name: 'Nouvel événement' }));
  const form = await screen.findByRole('dialog', { name: 'Nouvel événement' });
  await u.type(within(form).getByLabelText('Titre'), 'Sortie');
  return form;
}

describe('reminders in the event form', () => {
  it('adds several: the first relative one goes with the event, all of them by their own route', async () => {
    const { created, puts } = recording();
    const u = user();
    const form = await newForm(u);
    await u.selectOptions(within(form).getByLabelText('Rappel'), '15 minutes avant');
    await u.click(within(form).getByRole('button', { name: 'Ajouter un rappel' }));
    await u.selectOptions(within(form).getByLabelText('Rappel 2'), '1 jour avant');
    await u.click(within(form).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(created[0]).toMatchObject({ reminderMinutes: 15 });
    expect(puts[0]).toMatchObject({
      eventId: fx.id(77),
      body: {
        reminders: [
          { kind: 'relative', minutes: 15 },
          { kind: 'relative', minutes: 1440 },
        ],
      },
    });
  });

  it('writes nothing more than the event for a single relative reminder', async () => {
    const { created, puts } = recording();
    const u = user();
    const form = await newForm(u);
    await u.selectOptions(within(form).getByLabelText('Rappel'), '5 minutes avant');
    await u.click(within(form).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toMatchObject({ reminderMinutes: 5 });
    expect(puts).toHaveLength(0);
  });

  it('takes a custom delay in hours', async () => {
    const { puts, created } = recording();
    const u = user();
    const form = await newForm(u);
    await u.selectOptions(within(form).getByLabelText('Rappel'), 'Personnalisé…');
    const number = within(form).getByLabelText('Durée du rappel 1');
    await u.clear(number);
    await u.type(number, '3');
    await u.selectOptions(within(form).getByLabelText('Unité du rappel 1'), 'heures avant');
    await u.click(within(form).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toMatchObject({ reminderMinutes: 180 });
    expect(puts).toHaveLength(0);
  });

  it('takes an absolute date, in the viewer zone', async () => {
    const { puts } = recording();
    const u = user();
    const form = await newForm(u);
    await u.selectOptions(within(form).getByLabelText('Rappel'), 'À une date précise…');
    const date = within(form).getByLabelText('Date du rappel 1');
    const time = within(form).getByLabelText('Heure du rappel 1');
    fireEvent.change(date, { target: { value: '2026-12-02' } });
    fireEvent.change(time, { target: { value: '08:30' } });
    await u.click(within(form).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]?.body.reminders).toEqual([{ kind: 'absolute', at: '2026-12-02T07:30:00.000Z' }]);
  });

  it('reads the reminders of an event, and removes one', async () => {
    const { puts, updated } = recording([
      { kind: 'relative', minutes: 10 },
      { kind: 'relative', minutes: 1440 },
    ]);
    const u = user();
    await renderApp(week);
    await u.click(await screen.findByRole('button', { name: /Dentiste/ }));
    await u.click(await screen.findByRole('button', { name: 'Modifier' }));
    const form = await screen.findByRole('dialog', { name: "Modifier l'événement" });
    expect(await within(form).findByLabelText('Rappel 2')).toBeTruthy();
    await u.click(within(form).getByRole('button', { name: 'Retirer le rappel 2' }));
    await u.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    // The list left is sent whole, so that the reminder removed goes from the server too.
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]?.body.reminders).toEqual([{ kind: 'relative', minutes: 10 }]);
    expect(updated).toHaveLength(0);
  });

  it('removes them all', async () => {
    const { created } = recording();
    const u = user();
    const form = await newForm(u);
    await u.selectOptions(within(form).getByLabelText('Rappel'), '5 minutes avant');
    await u.click(within(form).getByRole('button', { name: 'Retirer le rappel 1' }));
    expect((within(form).getByLabelText('Rappel') as HTMLSelectElement).value).toBe('none');
    await u.click(within(form).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toMatchObject({ reminderMinutes: null });
  });

  it('says so when the extra reminders could not be saved although the event is', async () => {
    recording();
    server.use(
      http.put(`*${route('calendar.setEventReminders').path}`, () =>
        HttpResponse.json({ error: 'x' }, { status: 502 }),
      ),
    );
    const u = user();
    const form = await newForm(u);
    await u.selectOptions(within(form).getByLabelText('Rappel'), '15 minutes avant');
    await u.click(within(form).getByRole('button', { name: 'Ajouter un rappel' }));
    await u.click(within(form).getByRole('button', { name: 'Créer' }));
    expect((await screen.findByRole('alert')).textContent).toContain("rappels n'ont pas pu");
  });
});

describe('default reminders of a calendar', () => {
  it('start a new event, and follow the calendar chosen', async () => {
    server.use(
      http.get(`*${route('calendar.listReminderDefaults').path}`, () =>
        HttpResponse.json({
          defaults: [
            { calendarId: fx.calendars[0]?.id, reminders: [{ kind: 'relative', minutes: 10 }] },
            { calendarId: fx.calendars[2]?.id, reminders: [{ kind: 'relative', minutes: 60 }] },
          ],
        }),
      ),
    );
    const u = user();
    await renderApp(week);
    await screen.findByRole('button', { name: /Dentiste/ });
    await u.click(screen.getByRole('button', { name: 'Nouvel événement' }));
    const form = await screen.findByRole('dialog', { name: 'Nouvel événement' });
    await waitFor(() =>
      expect((within(form).getByLabelText('Rappel') as HTMLSelectElement).value).toBe('m:10'),
    );
    await u.selectOptions(within(form).getByLabelText('Agenda'), 'Famille');
    expect((within(form).getByLabelText('Rappel') as HTMLSelectElement).value).toBe('m:60');
  });

  it('are set from the menu of the calendar', async () => {
    const sent: unknown[] = [];
    server.use(
      http.put(`*${route('calendar.setReminderDefaults').path}`, async ({ request, params }) => {
        sent.push({ id: params.id, ...((await request.json()) as object) });
        return HttpResponse.json({ ok: true });
      }),
    );
    const u = user();
    await renderApp(week);
    await u.click(await screen.findByRole('button', { name: "Options de l'agenda Perso" }));
    await u.click(await screen.findByRole('menuitem', { name: 'Rappel par défaut' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rappel par défaut de Perso' });
    await u.selectOptions(within(dialog).getByLabelText('Rappel'), '30 minutes avant');
    await u.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() =>
      expect(sent).toEqual([{ id: fx.calendars[0]?.id, reminders: [{ kind: 'relative', minutes: 30 }] }]),
    );
  });
});

describe('reminders coming due', () => {
  const base = fx.mockupWeekEvents()[0] as ReturnType<typeof fx.mockupWeekEvents>[number];
  // The event starts at 13:30 UTC, ten minutes after "now" (13:20 UTC).
  const event = (minutes: number) => ({
    ...base,
    summary: 'Point express',
    location: 'Visio',
    start: '2026-12-01T13:30:00.000Z',
    end: '2026-12-01T14:00:00.000Z',
    reminderMinutes: minutes,
  });

  /** The server's list: the reminder is in it when its time is in the window, as the real route does. */
  function due(minutes = 15) {
    const e = event(minutes);
    const at_ = new Date(new Date(e.start).getTime() - minutes * 60_000);
    const seen: URLSearchParams[] = [];
    server.use(
      http.get(at('calendar.dueReminders'), ({ request }) => {
        seen.push(new URL(request.url).searchParams);
        return HttpResponse.json({
          reminders: [
            {
              key: `${e.eventId}||${Math.floor(at_.getTime() / 60_000)}`,
              eventId: e.eventId,
              calendarId: e.calendarId,
              recurrenceId: null,
              summary: e.summary,
              location: e.location,
              allDay: false,
              start: e.start,
              end: e.end,
              at: at_.toISOString(),
            },
          ],
        });
      }),
    );
    return seen;
  }

  it('shows a notice with the event, when its reminder is due', async () => {
    due();
    await renderApp('/mail');
    const region = await screen.findByRole('region', { name: 'Rappels' });
    expect(within(region).getByRole('heading', { name: 'Point express' })).toBeTruthy();
    expect(region.textContent).toContain('Visio');
    expect(region.textContent).toContain('Commence');
  });

  it('offers desktop notifications beside a reminder, and asks the browser only on that click', async () => {
    due();
    const asked: string[] = [];
    let permission: NotificationPermission = 'default';
    setNotifyEnv({
      supported: () => true,
      permission: () => permission,
      requestPermission: async () => {
        asked.push('ask');
        permission = 'granted';
        return permission;
      },
      watching: () => true,
      hideContent: async () => false,
      show: () => {},
    });
    try {
      const u = user();
      await renderApp('/mail');
      const region = await screen.findByRole('region', { name: 'Rappels' });
      expect(asked).toEqual([]);
      await u.click(within(region).getByRole('button', { name: 'Activer' }));
      expect(asked).toEqual(['ask']);
      await waitFor(() => expect(within(region).queryByRole('button', { name: 'Activer' })).toBeNull());
    } finally {
      setNotifyEnv(browserNotifyEnv);
    }
  });

  it('shows nothing before the reminder is due', async () => {
    due(5);
    await renderApp('/mail');
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByRole('region', { name: 'Rappels' })).toBeNull();
  });

  it('opens the day of the event and closes the notice', async () => {
    due();
    const u = user();
    const { router } = await renderApp('/mail');
    const region = await screen.findByRole('region', { name: 'Rappels' });
    await u.click(within(region).getByRole('button', { name: 'Ouvrir' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/calendar'));
    expect(router.state.location.search).toMatchObject({ week: '2026-12-01', view: 'day' });
    expect(screen.queryByRole('region', { name: 'Rappels' })).toBeNull();
  });

  it('puts the reminder off, and remembers a closed one', async () => {
    due();
    const u = user();
    await renderApp('/mail');
    const region = await screen.findByRole('region', { name: 'Rappels' });
    await u.click(within(region).getByRole('button', { name: 'Reporter' }));
    await u.click(await screen.findByRole('menuitem', { name: '15 minutes' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Rappels' })).toBeNull());
    expect(localStorage.getItem(`plimail.reminders.${fx.me.id}`)).toContain('snoozed');
  });

  it('does not show a closed reminder again after a reload', async () => {
    due();
    const u = user();
    const first = await renderApp('/mail');
    const region = await screen.findByRole('region', { name: 'Rappels' });
    await u.click(within(region).getByRole('button', { name: 'Fermer le rappel de Point express' }));
    expect(screen.queryByRole('region', { name: 'Rappels' })).toBeNull();
    first.unmount();
    await renderApp('/mail');
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByRole('region', { name: 'Rappels' })).toBeNull();
  });

  it('asks for the window from two hours ago to three days ahead, in the viewer zone', async () => {
    const seen = due();
    await renderApp('/mail');
    await screen.findByRole('region', { name: 'Rappels' });
    const q = seen[0];
    expect(q?.get('from')).toBe('2026-12-01T11:00:00.000Z');
    expect(q?.get('to')).toBe('2026-12-04T11:00:00.000Z');
    expect(q?.get('tz')).toBeTruthy();
  });

  it('shows a reminder the server holds beyond the first one of the event', async () => {
    due(60);
    server.use(http.get(at('calendar.listEvents'), () => HttpResponse.json({ events: [] })));
    await renderApp('/mail');
    // An hour before 13:30 UTC is 12:30: late, but within two hours.
    expect((await screen.findByRole('region', { name: 'Rappels' })).textContent).toContain('Point express');
  });

  it('falls back on the events and their first reminder when the server cannot list them', async () => {
    server.use(
      http.get(at('calendar.dueReminders'), () => HttpResponse.json({ error: 'down' }, { status: 500 })),
      http.get(at('calendar.listEvents'), () => HttpResponse.json({ events: [event(15)] })),
    );
    await renderApp('/mail');
    expect((await screen.findByRole('region', { name: 'Rappels' })).textContent).toContain('Point express');
  });

  it('does not count the events twice when the server lists them', async () => {
    due();
    server.use(http.get(at('calendar.listEvents'), () => HttpResponse.json({ events: [event(15)] })));
    await renderApp('/mail');
    const region = await screen.findByRole('region', { name: 'Rappels' });
    expect(within(region).getAllByRole('heading', { name: 'Point express' })).toHaveLength(1);
  });
});
