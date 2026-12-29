import { route } from '@plimail/client';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { emitCommand } from '../../palette/bus.ts';
import { dayOf } from '../../test/pickDay.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { resetToasts } from '../../toast/store.ts';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T14:20:00+01:00'));
});
afterEach(() => {
  vi.useRealTimers();
  resetToasts();
});

const week = '/calendar?week=2026-11-30';
const at = (id: Parameters<typeof route>[0]) => `*${route(id).path}`;

type Sent = { params: Record<string, unknown>; query: Record<string, string>; body: Record<string, unknown> };

/** Answers a write route and records what it was sent. */
function record(
  method: 'post' | 'patch' | 'delete',
  id: Parameters<typeof route>[0],
  answer: () => Response,
) {
  const sent: Sent[] = [];
  server.use(
    http[method](at(id), async ({ request, params }) => {
      const text = await request.text();
      sent.push({
        params,
        query: Object.fromEntries(new URL(request.url).searchParams),
        body: text ? JSON.parse(text) : {},
      });
      return answer();
    }),
  );
  return sent;
}
const ok =
  (extra: object = {}) =>
  () =>
    HttpResponse.json({ ok: true, ...extra });

function eventsAre(patch: (e: ReturnType<typeof fx.mockupWeekEvents>[number]) => object) {
  const events = fx.mockupWeekEvents().map((e) => ({ ...e, ...patch(e) }));
  server.use(http.get(at('calendar.listEvents'), () => HttpResponse.json({ events })));
}

const weekly = { freq: 'WEEKLY' as const, interval: 1, until: null, count: null };
const dentist = (e: { summary: string }) =>
  e.summary === 'Dentiste'
    ? { isRecurring: true, recurrenceId: '2026-12-03T14:30:00', recurrence: weekly }
    : {};

async function openDentist(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: /Dentiste/ }));
  return screen.findByRole('dialog', { name: 'Dentiste' });
}

function dayColumn(day: string): HTMLElement {
  const column = document.querySelector<HTMLElement>(`[data-day="${day}"]`);
  if (!column) throw new Error(`no column for ${day}`);
  return column;
}

describe('agenda, week and month views', () => {
  it('opens the week of an address of the old day view', async () => {
    await renderApp('/calendar?week=2026-12-02&view=day');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('30 novembre – 6 décembre 2026');
    expect(screen.queryByRole('button', { name: 'Jour' })).toBeNull();
  });

  it('shows the month as whole weeks with the events of each day, and opens the week of a day', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/calendar?week=2026-12-10&view=month');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Décembre 2026');
    const grid = screen.getByRole('region', { name: 'Mois' });
    expect(within(grid).getAllByRole('button', { name: /^Ouvrir / })).toHaveLength(35);
    const lunch = await within(grid).findByRole('button', { name: /Déjeuner Sophie/ });
    expect(lunch.textContent).toBe('12:00Déjeuner Sophie');
    await user.click(within(grid).getByRole('button', { name: 'Ouvrir jeudi 3 décembre 2026' }));
    expect(router.state.location.search).toEqual({ week: '2026-12-03' });
  });

  it('switches view from the header and keeps what is shown', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp(week);
    // Today (Tuesday 1 December) is in the week shown.
    await user.click(screen.getByRole('button', { name: 'Mois' }));
    expect(router.state.location.search).toEqual({ week: '2026-12-01', view: 'month' });
    await user.click(screen.getByRole('button', { name: 'Semaine' }));
    expect(router.state.location.search).toEqual({ week: '2026-12-01' });
    await user.click(screen.getByRole('button', { name: 'Semaine suivante' }));
    await user.click(screen.getByRole('button', { name: 'Liste' }));
    expect(router.state.location.search).toEqual({ week: '2026-12-08', view: 'list' });
  });

  it('folds a crowded day into "+ n autres"', async () => {
    eventsAre((e) => ({ start: '2026-12-02T08:00:00.000Z', end: '2026-12-02T09:00:00.000Z', id: e.id }));
    await renderApp('/calendar?week=2026-12-02&view=month');
    expect(await screen.findByRole('button', { name: '+ 5 autres' })).toBeTruthy();
  });
});

describe('agenda, creating an event', () => {
  it('opens the form on an hour from a click on the grid, and creates the event', async () => {
    const user = userEvent.setup();
    const sent = record('post', 'calendar.createEvent', ok({ eventId: fx.id(1) }));
    await renderApp(week);
    await screen.findByRole('button', { name: /Dentiste/ });
    await user.pointer([
      { keys: '[MouseLeft>]', target: dayColumn('2026-12-02'), coords: { clientY: 1076 } },
      { keys: '[/MouseLeft]' },
    ]);
    const form = await screen.findByRole('dialog', { name: 'Nouvel événement' });
    expect(dayOf(form, 'Date de début')).toBe('2026-12-02');
    expect((within(form).getByLabelText('Heure de début') as HTMLInputElement).value).toBe('17:00');
    expect((within(form).getByLabelText('Heure de fin') as HTMLInputElement).value).toBe('18:00');
    await user.type(within(form).getByLabelText('Titre'), 'Café');
    await user.click(within(form).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toMatchObject({
      calendarId: fx.calendars[0]?.id,
      summary: 'Café',
      allDay: false,
      start: '2026-12-02T16:00:00.000Z',
      end: '2026-12-02T17:00:00.000Z',
      timezone: 'Europe/Zurich',
      attendees: [],
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('opens the form on the dragged span, drawn as a draft on the grid', async () => {
    const user = userEvent.setup();
    await renderApp(week);
    await screen.findByRole('button', { name: /Dentiste/ });
    const column = dayColumn('2026-12-04');
    await user.pointer([
      { keys: '[MouseLeft>]', target: column, coords: { clientY: 630 } },
      { target: column, coords: { clientY: 756 } },
      { keys: '[/MouseLeft]', target: column, coords: { clientY: 756 } },
    ]);
    const form = await screen.findByRole('dialog', { name: 'Nouvel événement' });
    expect((within(form).getByLabelText('Heure de début') as HTMLInputElement).value).toBe('10:00');
    expect((within(form).getByLabelText('Heure de fin') as HTMLInputElement).value).toBe('12:00');
    await user.type(within(form).getByLabelText('Titre'), 'Atelier');
    expect(column.querySelector('[aria-hidden="true"]:not(svg)')?.textContent).toBe('Atelier');
  });

  it('opens from the command palette', async () => {
    const { router } = await renderApp(week);
    await screen.findByRole('button', { name: 'Nouvel événement' });
    act(() => emitCommand('newEvent'));
    const form = await screen.findByRole('dialog', { name: 'Nouvel événement' });
    expect((within(form).getByLabelText('Heure de début') as HTMLInputElement).value).toBe('15:00');
    expect(router.state.location.search).toEqual({ week: '2026-11-30' });
  });

  it('opens from the button of the left column, and from an empty day of the month', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp(week);
    await user.click(screen.getByRole('button', { name: 'Nouvel événement' }));
    const form = await screen.findByRole('dialog', { name: 'Nouvel événement' });
    // Today, 14:20: the next full hour.
    expect(dayOf(form, 'Date de début')).toBe('2026-12-01');
    expect((within(form).getByLabelText('Heure de début') as HTMLInputElement).value).toBe('15:00');
    expect(router.state.location.search).toEqual({ week: '2026-11-30' });
    await user.click(within(form).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Mois' }));
    await user.click(await screen.findByRole('button', { name: 'Nouvel événement, jeudi 10 décembre 2026' }));
    const month = await screen.findByRole('dialog', { name: 'Nouvel événement' });
    expect(dayOf(month, 'Date de début')).toBe('2026-12-10');
    expect((within(month).getByLabelText('Heure de début') as HTMLInputElement).value).toBe('09:00');
  });

  it('keeps the end after the start while the start moves, and hides the times of a whole day', async () => {
    const user = userEvent.setup();
    await renderApp(week);
    await user.click(screen.getByRole('button', { name: 'Nouvel événement' }));
    const form = await screen.findByRole('dialog', { name: 'Nouvel événement' });
    const start = within(form).getByLabelText('Heure de début') as HTMLInputElement;
    fireEvent.change(start, { target: { value: '16:30' } });
    expect((within(form).getByLabelText('Heure de fin') as HTMLInputElement).value).toBe('17:30');
    await user.click(within(form).getByRole('switch', { name: 'Toute la journée' }));
    expect(within(form).queryByLabelText('Heure de début')).toBeNull();
  });

  it('refuses an end before the start without sending anything', async () => {
    const user = userEvent.setup();
    const sent = record('post', 'calendar.createEvent', ok({ eventId: fx.id(1) }));
    await renderApp(week);
    await user.click(screen.getByRole('button', { name: 'Nouvel événement' }));
    const form = await screen.findByRole('dialog', { name: 'Nouvel événement' });
    // An end time alone would be the next day's: the last day is set before the first.
    fireEvent.click(within(form).getByRole('button', { name: /^Date de début : / }));
    fireEvent.click(screen.getByRole('button', { name: 'Autre jour de fin' }));
    const month = screen.getByRole('dialog', { name: 'Date de fin' });
    fireEvent.click(month.querySelector('[data-day="2026-11-30"]') as HTMLElement);
    await user.click(within(form).getByRole('button', { name: 'Créer' }));
    expect((await within(form).findByRole('alert')).textContent).toBe('La fin doit venir après le début.');
    expect(sent).toHaveLength(0);
  });

  it('sends the place, the calendar, the reminder, the repeat and the description', async () => {
    const user = userEvent.setup();
    const sent = record('post', 'calendar.createEvent', ok({ eventId: fx.id(1) }));
    await renderApp(week);
    await user.click(screen.getByRole('button', { name: 'Nouvel événement' }));
    const form = await screen.findByRole('dialog', { name: 'Nouvel événement' });
    await user.type(within(form).getByLabelText('Titre'), 'Sortie');
    await user.type(within(form).getByLabelText('Lieu'), 'Lac');
    await user.selectOptions(within(form).getByLabelText('Agenda'), 'Famille');
    await user.selectOptions(within(form).getByLabelText('Rappel'), '15 minutes avant');
    await user.selectOptions(within(form).getByLabelText('Répétition'), 'Toutes les semaines');
    await user.type(within(form).getByLabelText('Description'), 'Pique-nique');
    await user.click(within(form).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toMatchObject({
      calendarId: fx.calendars[2]?.id,
      location: 'Lac',
      description: 'Pique-nique',
      reminderMinutes: 15,
      recurrence: { freq: 'WEEKLY', interval: 1 },
    });
  });

  it('adds participants as chips, from the suggestions of the contacts or typed', async () => {
    const user = userEvent.setup();
    server.use(
      http.get(at('search.contacts'), () =>
        HttpResponse.json({ contacts: [{ name: 'Sophie Martin', email: 'sophie@example.org' }] }),
      ),
    );
    const sent = record('post', 'calendar.createEvent', ok({ eventId: fx.id(1), invitesSent: 2 }));
    await renderApp(week);
    await user.click(screen.getByRole('button', { name: 'Nouvel événement' }));
    const form = await screen.findByRole('dialog', { name: 'Nouvel événement' });
    const guests = within(form).getByRole('combobox', { name: 'Participants' });
    await user.type(guests, 'sop');
    await user.click(await screen.findByRole('option', { name: /Sophie Martin/ }));
    expect(within(form).getByText('Sophie Martin')).toBeTruthy();
    await user.type(guests, 'marc@example.org{Enter}');
    expect(within(form).getByText('marc@example.org')).toBeTruthy();
    await user.type(guests, 'pas une adresse,');
    expect((await within(form).findByRole('alert')).textContent).toBe(
      "« pas une adresse » n'est pas une adresse valide.",
    );
    await user.clear(guests);
    await user.click(within(form).getByRole('button', { name: 'Retirer marc@example.org' }));
    expect(within(form).queryByText('marc@example.org')).toBeNull();
    await user.click(within(form).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body.attendees).toEqual([{ email: 'sophie@example.org', name: 'Sophie Martin' }]);
  });

  it('says so when the invitation could not be sent although the event is saved', async () => {
    const user = userEvent.setup();
    record('post', 'calendar.createEvent', ok({ eventId: fx.id(1), inviteError: 'SMTP down' }));
    await renderApp(week);
    await user.click(screen.getByRole('button', { name: 'Nouvel événement' }));
    const form = await screen.findByRole('dialog', { name: 'Nouvel événement' });
    await user.click(within(form).getByRole('button', { name: 'Créer' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      "l'invitation n'est pas partie : SMTP down",
    );
  });
});

describe('agenda, editing an event', () => {
  it('opens the form of the event and sends only the change', async () => {
    const user = userEvent.setup();
    const sent = record('patch', 'calendar.updateEvent', ok());
    await renderApp(week);
    const popover = await openDentist(user);
    await user.click(within(popover).getByRole('button', { name: 'Modifier' }));
    const form = await screen.findByRole('dialog', { name: "Modifier l'événement" });
    const title = within(form).getByLabelText('Titre') as HTMLInputElement;
    expect(title.value).toBe('Dentiste');
    expect((within(form).getByLabelText('Lieu') as HTMLInputElement).value).toBe('Rue du Lac 12, Vevey');
    await user.clear(title);
    await user.type(title, 'Dentiste, contrôle');
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({ lang: 'fr', scope: 'all', summary: 'Dentiste, contrôle' });
    expect(sent[0]?.params.eventId).toBe(
      fx.mockupWeekEvents().find((e) => e.summary === 'Dentiste')?.eventId,
    );
  });

  it('writes nothing when nothing changed', async () => {
    const user = userEvent.setup();
    const sent = record('patch', 'calendar.updateEvent', ok());
    await renderApp(week);
    const popover = await openDentist(user);
    await user.click(within(popover).getByRole('button', { name: 'Modifier' }));
    const form = await screen.findByRole('dialog', { name: "Modifier l'événement" });
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent).toHaveLength(0);
  });

  it('asks "cet événement" or "tous" for a recurring event, and writes one occurrence', async () => {
    const user = userEvent.setup();
    eventsAre(dentist);
    const sent = record('patch', 'calendar.updateEvent', ok());
    await renderApp(week);
    const popover = await openDentist(user);
    await user.click(within(popover).getByRole('button', { name: 'Modifier' }));
    const form = await screen.findByRole('dialog', { name: "Modifier l'événement" });
    await user.type(within(form).getByLabelText('Lieu'), ' (salle 2)');
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Enregistrer un événement récurrent' });
    await user.click(within(ask).getByRole('button', { name: 'Cet événement' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toMatchObject({
      scope: 'this',
      recurrenceId: '2026-12-03T14:30:00',
      location: 'Rue du Lac 12, Vevey (salle 2)',
      start: '2026-12-03T13:30:00.000Z',
      end: '2026-12-03T14:30:00.000Z',
    });
  });

  it('writes the whole series without its dates when only a title changed', async () => {
    const user = userEvent.setup();
    eventsAre(dentist);
    const sent = record('patch', 'calendar.updateEvent', ok());
    await renderApp(week);
    const popover = await openDentist(user);
    await user.click(within(popover).getByRole('button', { name: 'Modifier' }));
    const form = await screen.findByRole('dialog', { name: "Modifier l'événement" });
    await user.type(within(form).getByLabelText('Titre'), ' 2');
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    const ask = await screen.findByRole('alertdialog');
    await user.click(within(ask).getByRole('button', { name: 'Tous les événements' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({ lang: 'fr', scope: 'all', summary: 'Dentiste 2' });
  });

  it('shows a conflict clearly, keeps the form, and reads the events again', async () => {
    const user = userEvent.setup();
    let reads = 0;
    server.use(
      http.get(at('calendar.listEvents'), () => {
        reads += 1;
        return HttpResponse.json({ events: fx.mockupWeekEvents() });
      }),
    );
    record('patch', 'calendar.updateEvent', () =>
      HttpResponse.json({ error: 'conflict', code: 'conflict' }, { status: 409 }),
    );
    await renderApp(week);
    const popover = await openDentist(user);
    await user.click(within(popover).getByRole('button', { name: 'Modifier' }));
    const form = await screen.findByRole('dialog', { name: "Modifier l'événement" });
    await user.type(within(form).getByLabelText('Titre'), '!');
    const before = reads;
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    const alert = await within(form).findByRole('alert');
    expect(alert.textContent).toMatch(/^Conflit : cet événement a été modifié ailleurs/);
    expect(screen.getByRole('dialog', { name: "Modifier l'événement" })).toBeTruthy();
    await waitFor(() => expect(reads).toBeGreaterThan(before));
  });

  it('shows the refusal of a calendar that cannot be written', async () => {
    const user = userEvent.setup();
    record('patch', 'calendar.updateEvent', () =>
      HttpResponse.json({ error: 'off', code: 'caldav_read_only' }, { status: 503 }),
    );
    await renderApp(week);
    const popover = await openDentist(user);
    await user.click(within(popover).getByRole('button', { name: 'Modifier' }));
    const form = await screen.findByRole('dialog', { name: "Modifier l'événement" });
    await user.type(within(form).getByLabelText('Titre'), '!');
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    expect((await within(form).findByRole('alert')).textContent).toBe(
      "Les écritures de l'agenda sont désactivées sur ce serveur.",
    );
  });

  it('offers no edit on a read-only event', async () => {
    const user = userEvent.setup();
    eventsAre((e) => (e.summary === 'Dentiste' ? { readOnly: true } : {}));
    await renderApp(week);
    const popover = await openDentist(user);
    expect(within(popover).queryByRole('button', { name: 'Modifier' })).toBeNull();
    expect(within(popover).queryByRole('button', { name: 'Supprimer' })).toBeNull();
    expect(within(popover).getByText('Cet agenda est en lecture seule.')).toBeTruthy();
  });
});

describe('agenda, deleting an event', () => {
  it('asks before deleting, and does nothing when cancelled', async () => {
    const user = userEvent.setup();
    const sent = record('delete', 'calendar.deleteEvent', ok());
    await renderApp(week);
    const popover = await openDentist(user);
    await user.click(within(popover).getByRole('button', { name: 'Supprimer' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Supprimer cet événement ?' });
    expect(within(ask).getByText('« Dentiste » sera supprimé de votre agenda.')).toBeTruthy();
    await user.click(within(ask).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(sent).toHaveLength(0);
    await user.click(await screen.findByRole('button', { name: /Dentiste/ }));
    await user.click(await screen.findByRole('button', { name: 'Supprimer' }));
    const again = await screen.findByRole('alertdialog', { name: 'Supprimer cet événement ?' });
    await user.click(within(again).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.query).toEqual({ scope: 'all' });
  });

  it('asks "cet événement" or "tous" for a recurring event', async () => {
    const user = userEvent.setup();
    eventsAre(dentist);
    const sent = record('delete', 'calendar.deleteEvent', ok());
    await renderApp(week);
    const popover = await openDentist(user);
    await user.click(within(popover).getByRole('button', { name: 'Supprimer' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Supprimer un événement récurrent' });
    await user.click(within(ask).getByRole('button', { name: 'Cet événement' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.query).toEqual({ scope: 'this', recurrenceId: '2026-12-03T14:30:00' });
  });

  it('deletes from the form, and says when the guests will be told', async () => {
    const user = userEvent.setup();
    eventsAre((e) =>
      e.summary === 'Dentiste' ? { attendees: [{ name: null, email: 'x@example.org', status: null }] } : {},
    );
    const sent = record('delete', 'calendar.deleteEvent', ok());
    await renderApp(week);
    const popover = await openDentist(user);
    await user.click(within(popover).getByRole('button', { name: 'Modifier' }));
    const form = await screen.findByRole('dialog', { name: "Modifier l'événement" });
    await user.click(within(form).getByRole('button', { name: 'Supprimer' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Supprimer cet événement ?' });
    expect(within(ask).getByText('Les participants recevront une annulation.')).toBeTruthy();
    await user.click(within(ask).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('says that the guests of an imported event are not told', async () => {
    const user = userEvent.setup();
    eventsAre((e) =>
      e.summary === 'Dentiste'
        ? { guestsImported: true, attendees: [{ name: null, email: 'x@example.org', status: null }] }
        : {},
    );
    await renderApp(week);
    const popover = await openDentist(user);
    await user.click(within(popover).getByRole('button', { name: 'Modifier' }));
    const form = await screen.findByRole('dialog', { name: "Modifier l'événement" });
    await user.click(within(form).getByRole('button', { name: 'Supprimer' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Supprimer cet événement ?' });
    expect(
      within(ask).getByText("Les participants venus d'un fichier importé ne seront pas prévenus."),
    ).toBeTruthy();
  });

  it('shows a conflict on delete in the banner', async () => {
    const user = userEvent.setup();
    record('delete', 'calendar.deleteEvent', () =>
      HttpResponse.json({ error: 'conflict', code: 'conflict' }, { status: 409 }),
    );
    await renderApp(week);
    const popover = await openDentist(user);
    await user.click(within(popover).getByRole('button', { name: 'Supprimer' }));
    const ask = await screen.findByRole('alertdialog');
    await user.click(within(ask).getByRole('button', { name: 'Supprimer' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Conflit/);
  });
});

describe('agenda, answering an invitation', () => {
  const invited = (e: { summary: string }) =>
    e.summary === 'Dentiste'
      ? {
          organizer: { name: 'Sophie', email: 'sophie@example.org' },
          organizerIsMe: false,
          myStatus: 'NEEDS-ACTION',
          attendees: [{ name: null, email: 'me@example.org', status: 'NEEDS-ACTION' }],
        }
      : {};

  it('sends Accepter, Peut-être or Refuser', async () => {
    const user = userEvent.setup();
    eventsAre(invited);
    const sent = record('post', 'calendar.replyEvent', ok());
    await renderApp(week);
    const popover = await openDentist(user);
    await user.click(within(popover).getByRole('button', { name: 'Peut-être' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toMatchObject({ status: 'TENTATIVE', timezone: 'Europe/Zurich' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(await screen.findByRole('button', { name: /Dentiste/ }));
    await user.click(await screen.findByRole('button', { name: 'Refuser' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.body.status).toBe('DECLINED');
  });

  it('marks the answer already given', async () => {
    const user = userEvent.setup();
    eventsAre((e) => ({ ...invited(e), ...(e.summary === 'Dentiste' ? { myStatus: 'ACCEPTED' } : {}) }));
    await renderApp(week);
    const popover = await openDentist(user);
    expect(within(popover).getByRole('button', { name: 'Accepter' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(within(popover).getByRole('button', { name: 'Refuser' }).getAttribute('aria-pressed')).toBe(
      'false',
    );
  });

  it('shows no answer for an event the user organizes', async () => {
    const user = userEvent.setup();
    await renderApp(week);
    const popover = await openDentist(user);
    expect(within(popover).queryByRole('button', { name: 'Accepter' })).toBeNull();
  });

  it('shows a conflict on the answer', async () => {
    const user = userEvent.setup();
    eventsAre(invited);
    record('post', 'calendar.replyEvent', () =>
      HttpResponse.json({ error: 'c', code: 'conflict' }, { status: 409 }),
    );
    await renderApp(week);
    const popover = await openDentist(user);
    await user.click(within(popover).getByRole('button', { name: 'Accepter' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Conflit/);
  });

  it('says that an earlier answer is still being sent, and reads the event again', async () => {
    const user = userEvent.setup();
    eventsAre(invited);
    record('post', 'calendar.replyEvent', () => {
      // The first answer is written; its mail is not sent yet.
      eventsAre((e) => ({ ...invited(e), ...(e.summary === 'Dentiste' ? { myStatus: 'ACCEPTED' } : {}) }));
      return HttpResponse.json({ error: 'x', code: 'busy' }, { status: 409 });
    });
    await renderApp(week);
    const popover = await openDentist(user);
    await user.click(within(popover).getByRole('button', { name: 'Accepter' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain("Votre réponse est déjà en cours d'envoi. Vérifiez dans un instant.");
    expect(alert.textContent).not.toContain('Conflit');
    const again = await openDentist(user);
    await waitFor(() =>
      expect(within(again).getByRole('button', { name: 'Accepter' }).getAttribute('aria-pressed')).toBe(
        'true',
      ),
    );
  });
});

describe('agenda, moving and resizing with the mouse', () => {
  const grab = async (name: RegExp) => screen.findByRole('button', { name });

  it('moves an event by the dragged distance, snapped to a quarter of an hour, without opening it', async () => {
    const user = userEvent.setup();
    const sent = record('patch', 'calendar.updateEvent', ok());
    await renderApp(week);
    const event = await grab(/Dentiste/);
    await user.pointer([
      { keys: '[MouseLeft>]', target: event, coords: { clientX: 100, clientY: 500 } },
      { target: event, coords: { clientX: 100, clientY: 562 } },
      { keys: '[/MouseLeft]', target: event, coords: { clientX: 100, clientY: 562 } },
    ]);
    await waitFor(() => expect(sent).toHaveLength(1));
    // 14:30 + 60 minutes (62 px, snapped), the length kept.
    expect(sent[0]?.body).toMatchObject({
      scope: 'all',
      start: '2026-12-03T14:30:00.000Z',
      end: '2026-12-03T15:30:00.000Z',
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    [
      'its mail did not leave',
      () => HttpResponse.json({ ok: true, inviteError: 'SMTP down' }),
      "« Dentiste » : l'agenda est à jour, mais l'e-mail aux participants n'est pas parti : SMTP down",
    ],
    [
      'it had no answer',
      () => HttpResponse.error(),
      "La modification de « Dentiste » n'a pas abouti. Elle a peut-être été faite, en tout ou en partie : vérifiez dans l'agenda avant de recommencer.",
    ],
    [
      'it was refused',
      () => HttpResponse.json({ error: 'x' }, { status: 409 }),
      "La modification de « Dentiste » a échoué. Rien n'a été modifié dans l'agenda.",
    ],
  ])('says of a move, on the page the person went to, that %s', async (_name, answer, text) => {
    const user = userEvent.setup();
    let end: (r: Response) => void = () => {};
    let sent = 0;
    server.use(
      http.patch(`*${route('calendar.updateEvent').path}`, () => {
        sent++;
        return new Promise<Response>((resolve) => {
          end = resolve;
        }) as never;
      }),
    );
    const { router } = await renderApp(week);
    const event = await grab(/Dentiste/);
    await user.pointer([
      { keys: '[MouseLeft>]', target: event, coords: { clientX: 100, clientY: 500 } },
      { target: event, coords: { clientX: 100, clientY: 562 } },
      { keys: '[/MouseLeft]', target: event, coords: { clientX: 100, clientY: 562 } },
    ]);
    await waitFor(() => expect(sent).toBe(1));
    router.history.push('/contacts');
    await screen.findByRole('heading', { name: 'Contacts', level: 1 });
    end(answer());
    await screen.findByText(text);
  });

  it('resizes from the bottom edge', async () => {
    const user = userEvent.setup();
    const sent = record('patch', 'calendar.updateEvent', ok());
    await renderApp(week);
    const event = await grab(/Dentiste/);
    const handle = event.querySelector('[data-resize]') as HTMLElement;
    await user.pointer([
      { keys: '[MouseLeft>]', target: handle, coords: { clientX: 100, clientY: 500 } },
      { target: handle, coords: { clientX: 100, clientY: 530 } },
      { keys: '[/MouseLeft]', target: handle, coords: { clientX: 100, clientY: 530 } },
    ]);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toMatchObject({
      start: '2026-12-03T13:30:00.000Z',
      end: '2026-12-03T15:00:00.000Z',
    });
  });

  it('opens the event on a plain click, and writes nothing for a drag that stays in place', async () => {
    const user = userEvent.setup();
    const sent = record('patch', 'calendar.updateEvent', ok());
    await renderApp(week);
    const event = await grab(/Dentiste/);
    await user.pointer([
      { keys: '[MouseLeft>]', target: event, coords: { clientX: 100, clientY: 500 } },
      { target: event, coords: { clientX: 100, clientY: 506 } },
      { keys: '[/MouseLeft]', target: event, coords: { clientX: 100, clientY: 506 } },
    ]);
    expect(sent).toHaveLength(0);
  });

  it('moves only the dragged occurrence of a recurring event, without asking', async () => {
    const user = userEvent.setup();
    eventsAre(dentist);
    const sent = record('patch', 'calendar.updateEvent', ok());
    await renderApp(week);
    const event = await grab(/Dentiste/);
    await user.pointer([
      { keys: '[MouseLeft>]', target: event, coords: { clientX: 100, clientY: 500 } },
      { target: event, coords: { clientX: 100, clientY: 560 } },
      { keys: '[/MouseLeft]', target: event, coords: { clientX: 100, clientY: 560 } },
    ]);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toMatchObject({ scope: 'this', recurrenceId: '2026-12-03T14:30:00' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('puts the event back and says so when the move is refused', async () => {
    const user = userEvent.setup();
    record('patch', 'calendar.updateEvent', () =>
      HttpResponse.json({ error: 'conflict', code: 'conflict' }, { status: 409 }),
    );
    await renderApp(week);
    const event = await grab(/Dentiste/);
    await user.pointer([
      { keys: '[MouseLeft>]', target: event, coords: { clientX: 100, clientY: 500 } },
      { target: event, coords: { clientX: 100, clientY: 560 } },
      { keys: '[/MouseLeft]', target: event, coords: { clientX: 100, clientY: 560 } },
    ]);
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Conflit/);
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: /Dentiste/ }).textContent ?? '').includes('14:30 – 15:30'),
      ).toBe(true),
    );
  });

  it('does not let a read-only event be dragged', async () => {
    eventsAre((e) => (e.summary === 'Dentiste' ? { readOnly: true } : {}));
    await renderApp(week);
    const event = await grab(/Dentiste/);
    expect(event.querySelector('[data-resize]')).toBeNull();
  });
});

describe('agenda, search', () => {
  const found = () => {
    const [e] = fx.mockupWeekEvents().filter((x) => x.summary === 'Dentiste');
    return { ...e, upcoming: true };
  };

  it('asks for the text, lists the events and takes the agenda to the day of the one chosen', async () => {
    const user = userEvent.setup();
    const seen: string[] = [];
    server.use(
      http.get(at('calendar.searchEvents'), ({ request }) => {
        seen.push(new URL(request.url).searchParams.get('q') ?? '');
        return HttpResponse.json({ events: [found()], truncated: false });
      }),
    );
    const { router } = await renderApp(week);
    const field = screen.getByRole('searchbox', { name: "Rechercher dans l'agenda" });
    await user.type(field, 'd');
    expect(screen.getByText('Saisissez au moins deux caractères.')).toBeTruthy();
    await user.type(field, 'ent');
    const result = await screen.findByRole('button', { name: /Dentiste/ });
    expect(result.textContent).toContain('jeudi 3 décembre 2026, 14:30 – 15:30 · Rue du Lac 12, Vevey');
    expect(seen).toEqual(['dent']);
    await user.click(result);
    expect(router.state.location.search).toEqual({ week: '2026-12-03' });
    expect(document.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe('');
  });

  it('says when nothing is found, and when there are too many searches', async () => {
    const user = userEvent.setup();
    server.use(
      http.get(at('calendar.searchEvents'), ({ request }) =>
        new URL(request.url).searchParams.get('q') === 'rien'
          ? HttpResponse.json({ events: [], truncated: false })
          : HttpResponse.json({ error: 'slow down' }, { status: 429 }),
      ),
    );
    await renderApp(week);
    const field = screen.getByRole('searchbox');
    await user.type(field, 'rien');
    expect(await screen.findByText('Aucun événement trouvé.')).toBeTruthy();
    await user.clear(field);
    await user.type(field, 'trop');
    expect(await screen.findByText('Trop de recherches, réessayez dans une minute.')).toBeTruthy();
  });
});
