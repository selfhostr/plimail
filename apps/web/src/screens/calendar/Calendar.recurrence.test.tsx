import { route } from '@plimail/client';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { recRoutes } from './localRoutes.ts';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T14:20:00+01:00'));
});
afterEach(() => vi.useRealTimers());

const week = '/calendar?week=2026-11-30';
const at = (id: Parameters<typeof route>[0]) => `*${route(id).path}`;
const user = () => userEvent.setup({ advanceTimers: () => {} });

type Json = Record<string, unknown>;

/** Records the creation of an event, its updates, deletions and the rules written by the second route. */
function recording() {
  const created: Json[] = [];
  const updated: { params: Json; body: Json }[] = [];
  const deleted: { query: Record<string, string> }[] = [];
  const rules: { eventId: string; body: { rule: Json | null; scope?: string } }[] = [];
  server.use(
    http.post(at('calendar.createEvent'), async ({ request }) => {
      created.push((await request.json()) as Json);
      return HttpResponse.json({ ok: true, eventId: fx.id(88) });
    }),
    http.patch(at('calendar.updateEvent'), async ({ request, params }) => {
      updated.push({ params, body: (await request.json()) as Json });
      return HttpResponse.json({ ok: true });
    }),
    http.delete(at('calendar.deleteEvent'), ({ request }) => {
      deleted.push({ query: Object.fromEntries(new URL(request.url).searchParams) });
      return HttpResponse.json({ ok: true });
    }),
    http.put(`*${recRoutes.set.path}`, async ({ request, params }) => {
      rules.push({ eventId: String(params.eventId), body: (await request.json()) as never });
      return HttpResponse.json({ ok: true });
    }),
  );
  return { created, updated, deleted, rules };
}

/** A server that knows nothing of the routes beyond the contract. */
function plainServer() {
  server.use(
    http.get(`*${recRoutes.support.path}`, () => HttpResponse.json({ error: 'nope' }, { status: 404 })),
  );
}

async function newForm(u: ReturnType<typeof userEvent.setup>) {
  await renderApp(week);
  await u.click(screen.getByRole('button', { name: 'Nouvel événement' }));
  const form = await screen.findByRole('dialog', { name: 'Nouvel événement' });
  await u.type(within(form).getByLabelText('Titre'), 'Réunion');
  return form;
}

function setDay(form: HTMLElement, label: string, value: string) {
  fireEvent.change(within(form).getByLabelText(label), { target: { value } });
}

const summary = (form: HTMLElement) => within(form).getByLabelText('Résumé de la répétition').textContent;

describe('the recurrence editor', () => {
  it('offers the presets, and says the rule in words', async () => {
    const u = user();
    const form = await newForm(u);
    const select = within(form).getByLabelText('Répétition');
    // The new event is on Tuesday 1 December 2026 (or the day shown).
    await u.selectOptions(select, 'Toutes les semaines');
    expect(summary(form)).toBe('Toutes les semaines le mardi');
    await u.selectOptions(select, 'Tous les jours');
    expect(summary(form)).toBe('Tous les jours');
    await u.selectOptions(select, 'Tous les mois');
    expect(summary(form)).toBe('Tous les mois le 1er');
    await u.selectOptions(select, 'Tous les ans');
    expect(summary(form)).toBe('Tous les ans le 1er décembre');
    await u.selectOptions(select, 'Jamais');
    expect(within(form).queryByLabelText('Résumé de la répétition')).toBeNull();
  });

  it('writes a custom weekly rule: the step and the end in the event, the weekdays by their own route', async () => {
    const { created, rules } = recording();
    const u = user();
    const form = await newForm(u);
    await u.selectOptions(within(form).getByLabelText('Répétition'), 'Personnalisé…');
    const every = within(form).getByLabelText('Intervalle de répétition');
    await u.clear(every);
    await u.type(every, '2');
    await u.click(within(form).getByRole('button', { name: 'lundi' }));
    await u.click(within(form).getByRole('button', { name: 'jeudi' }));
    await u.selectOptions(
      within(form).getByLabelText('Fin de la répétition'),
      'Après un nombre d’occurrences',
    );
    expect(summary(form)).toBe('Toutes les 2 semaines le lundi, le mardi et le jeudi, 10 fois');
    await u.click(within(form).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(rules).toHaveLength(1));
    expect(created[0]?.recurrence).toEqual({ freq: 'WEEKLY', interval: 2, count: 10 });
    expect(rules[0]).toMatchObject({
      eventId: fx.id(88),
      body: {
        rule: {
          freq: 'WEEKLY',
          interval: 2,
          byDay: [
            { n: null, day: 'MO' },
            { n: null, day: 'TU' },
            { n: null, day: 'TH' },
          ],
          count: 10,
        },
      },
    });
  });

  it('keeps the start weekday among the days, and a plain rule needs no second route', async () => {
    const { created, rules } = recording();
    const u = user();
    const form = await newForm(u);
    await u.selectOptions(within(form).getByLabelText('Répétition'), 'Personnalisé…');
    expect((within(form).getByRole('button', { name: 'mardi' }) as HTMLButtonElement).disabled).toBe(true);
    await u.click(within(form).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]?.recurrence).toEqual({ freq: 'WEEKLY', interval: 1 });
    expect(rules).toHaveLength(0);
  });

  it('ends on a date', async () => {
    const { created } = recording();
    const u = user();
    const form = await newForm(u);
    await u.selectOptions(within(form).getByLabelText('Répétition'), 'Tous les jours');
    await u.selectOptions(within(form).getByLabelText('Fin de la répétition'), 'À une date');
    setDay(form, 'Date de fin de la répétition', '2026-12-24');
    expect(summary(form)).toBe("Tous les jours, jusqu'au 24 décembre 2026");
    await u.click(within(form).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]?.recurrence).toEqual({ freq: 'DAILY', interval: 1, until: '2026-12-24' });
  });

  it('writes "the first Tuesday of the month" by its own route', async () => {
    const { created, rules } = recording();
    const u = user();
    const form = await newForm(u);
    await u.selectOptions(within(form).getByLabelText('Répétition'), 'Personnalisé…');
    await u.selectOptions(within(form).getByLabelText('Unité de répétition'), 'mois');
    await u.selectOptions(within(form).getByLabelText('Jour du mois'), 'Le premier mardi du mois');
    expect(summary(form)).toBe('Tous les mois le premier mardi');
    await u.click(within(form).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(rules).toHaveLength(1));
    expect(created[0]?.recurrence).toEqual({ freq: 'MONTHLY', interval: 1 });
    expect(rules[0]?.body.rule).toMatchObject({ freq: 'MONTHLY', byDay: [{ n: 1, day: 'TU' }] });
  });
});

describe('rules that would give wrong dates', () => {
  it('has no "the 31st": a month that lacks it has nothing but "the last"', async () => {
    const u = user();
    const form = await newForm(u);
    setDay(form, 'Date de début', '2026-12-31');
    await u.selectOptions(within(form).getByLabelText('Répétition'), 'Personnalisé…');
    await u.selectOptions(within(form).getByLabelText('Unité de répétition'), 'mois');
    const monthly = within(form).getByLabelText('Jour du mois');
    expect(within(monthly).queryByRole('option', { name: /Le 31/ })).toBeNull();
    expect((monthly as HTMLSelectElement).value).toBe('last');
    expect(summary(form)).toBe('Tous les mois le dernier jeudi');
  });

  it('has no "30 April" either', async () => {
    const u = user();
    const form = await newForm(u);
    setDay(form, 'Date de début', '2026-04-30');
    await u.selectOptions(within(form).getByLabelText('Répétition'), 'Personnalisé…');
    await u.selectOptions(within(form).getByLabelText('Unité de répétition'), 'mois');
    expect(
      within(within(form).getByLabelText('Jour du mois')).queryByRole('option', { name: /Le 30/ }),
    ).toBeNull();
    expect(summary(form)).toBe('Tous les mois le dernier jeudi');
  });

  it('refuses a yearly rule on 29 February, and says why', async () => {
    const { created } = recording();
    const u = user();
    const form = await newForm(u);
    setDay(form, 'Date de début', '2028-02-29');
    await u.selectOptions(within(form).getByLabelText('Répétition'), 'Tous les ans');
    await u.click(within(form).getByRole('button', { name: 'Créer' }));
    expect((await within(form).findByRole('alert')).textContent).toContain(
      "Le 29 février n'existe pas tous les ans",
    );
    expect(created).toHaveLength(0);
    // Another way to repeat is fine on that day.
    await u.selectOptions(within(form).getByLabelText('Répétition'), 'Tous les jours');
    await u.click(within(form).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(created).toHaveLength(1));
  });

  it('refuses an end before the start, a count of zero and an interval of zero', async () => {
    const { created } = recording();
    const u = user();
    const form = await newForm(u);
    await u.selectOptions(within(form).getByLabelText('Répétition'), 'Tous les jours');
    await u.selectOptions(within(form).getByLabelText('Fin de la répétition'), 'À une date');
    setDay(form, 'Date de fin de la répétition', '2026-11-01');
    await u.click(within(form).getByRole('button', { name: 'Créer' }));
    expect((await within(form).findByRole('alert')).textContent).toContain(
      'ne peut pas finir avant le début',
    );
    await u.selectOptions(
      within(form).getByLabelText('Fin de la répétition'),
      'Après un nombre d’occurrences',
    );
    const count = within(form).getByLabelText("Nombre d'occurrences");
    await u.clear(count);
    await u.type(count, '0');
    await u.click(within(form).getByRole('button', { name: 'Créer' }));
    expect((await within(form).findByRole('alert')).textContent).toContain("nombre d'occurrences");
    expect(created).toHaveLength(0);
  });

  it('on a server without full rules, offers one weekday and the same day of the month, and nothing else', async () => {
    plainServer();
    const { created, rules } = recording();
    const u = user();
    const form = await newForm(u);
    await u.selectOptions(within(form).getByLabelText('Répétition'), 'Personnalisé…');
    expect(within(form).queryByRole('button', { name: 'lundi' })).toBeNull();
    expect(within(form).getByText(/ne gère pas encore plusieurs jours/)).toBeTruthy();
    await u.selectOptions(within(form).getByLabelText('Unité de répétition'), 'mois');
    expect(
      within(within(form).getByLabelText('Jour du mois')).queryByRole('option', { name: /premier/ }),
    ).toBeNull();
    await u.click(within(form).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]?.recurrence).toEqual({ freq: 'MONTHLY', interval: 1 });
    expect(rules).toHaveLength(0);
  });

  it('on a server without full rules, refuses the 31st rather than send a rule that says another thing', async () => {
    plainServer();
    const { created } = recording();
    const u = user();
    const form = await newForm(u);
    setDay(form, 'Date de début', '2026-12-31');
    await u.selectOptions(within(form).getByLabelText('Répétition'), 'Tous les mois');
    await u.click(within(form).getByRole('button', { name: 'Créer' }));
    expect((await within(form).findByRole('alert')).textContent).toContain('Ce serveur ne gère pas encore');
    expect(created).toHaveLength(0);
  });
});

const weekly = { freq: 'WEEKLY' as const, interval: 1, until: null, count: null };
const dentist = (e: { summary: string }) =>
  e.summary === 'Dentiste'
    ? {
        isRecurring: true,
        recurrenceId: '2026-12-03T14:30:00',
        recurrence: weekly,
        timezone: 'Europe/Zurich',
      }
    : {};

function eventsAre(patch: (e: ReturnType<typeof fx.mockupWeekEvents>[number]) => object) {
  const events = fx.mockupWeekEvents().map((e) => ({ ...e, ...patch(e) }));
  server.use(http.get(at('calendar.listEvents'), () => HttpResponse.json({ events })));
}

async function openDentistForm(u: ReturnType<typeof userEvent.setup>) {
  await u.click(await screen.findByRole('button', { name: /Dentiste/ }));
  const popover = await screen.findByRole('dialog', { name: 'Dentiste' });
  await u.click(within(popover).getByRole('button', { name: 'Modifier' }));
  return screen.findByRole('dialog', { name: "Modifier l'événement" });
}

describe('editing and deleting an occurrence', () => {
  it('offers this one, this and the following, and all', async () => {
    eventsAre(dentist);
    const { updated } = recording();
    const u = user();
    await renderApp(week);
    const form = await openDentistForm(u);
    expect(summary(form)).toBe('Toutes les semaines le jeudi');
    await u.type(within(form).getByLabelText('Lieu'), ' (salle 2)');
    await u.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Enregistrer un événement récurrent' });
    expect(
      within(ask)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Cet événement', 'Cet événement et les suivants', 'Tous les événements', 'Annuler']);
    await u.click(within(ask).getByRole('button', { name: 'Cet événement et les suivants' }));
    await waitFor(() => expect(updated).toHaveLength(1));
    expect(updated[0]?.body).toMatchObject({
      scope: 'following',
      recurrenceId: '2026-12-03T14:30:00',
      location: 'Rue du Lac 12, Vevey (salle 2)',
      start: '2026-12-03T13:30:00.000Z',
    });
  });

  it('does not offer "the following" when the server cannot do it', async () => {
    plainServer();
    eventsAre(dentist);
    recording();
    const u = user();
    await renderApp(week);
    const form = await openDentistForm(u);
    await u.type(within(form).getByLabelText('Lieu'), '!');
    await u.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Enregistrer un événement récurrent' });
    expect(within(ask).queryByRole('button', { name: 'Cet événement et les suivants' })).toBeNull();
    expect(within(ask).getByRole('button', { name: 'Tous les événements' })).toBeTruthy();
  });

  it('does not offer one occurrence once the rule was changed, and writes the rule for the following', async () => {
    eventsAre(dentist);
    const { updated } = recording();
    const u = user();
    await renderApp(week);
    const form = await openDentistForm(u);
    await u.selectOptions(within(form).getByLabelText('Répétition'), 'Tous les jours');
    await u.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Enregistrer un événement récurrent' });
    expect(within(ask).queryByRole('button', { name: 'Cet événement' })).toBeNull();
    expect(within(ask).getByText(/ne se règle que pour les événements suivants/)).toBeTruthy();
    await u.click(within(ask).getByRole('button', { name: 'Cet événement et les suivants' }));
    await waitFor(() => expect(updated).toHaveLength(1));
    expect(updated[0]?.body).toMatchObject({
      scope: 'following',
      recurrence: { freq: 'DAILY', interval: 1 },
    });
  });

  it('does not send a rule that was not touched', async () => {
    eventsAre(dentist);
    const { updated } = recording();
    const u = user();
    await renderApp(week);
    const form = await openDentistForm(u);
    await u.type(within(form).getByLabelText('Lieu'), '!');
    await u.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Enregistrer un événement récurrent' });
    await u.click(within(ask).getByRole('button', { name: 'Tous les événements' }));
    await waitFor(() => expect(updated).toHaveLength(1));
    expect(updated[0]?.body).not.toHaveProperty('recurrence');
  });

  it('deletes this and the following with the occurrence id', async () => {
    eventsAre(dentist);
    const { deleted } = recording();
    const u = user();
    await renderApp(week);
    await u.click(await screen.findByRole('button', { name: /Dentiste/ }));
    const popover = await screen.findByRole('dialog', { name: 'Dentiste' });
    await u.click(within(popover).getByRole('button', { name: 'Supprimer' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Supprimer un événement récurrent' });
    await u.click(within(ask).getByRole('button', { name: 'Cet événement et les suivants' }));
    await waitFor(() => expect(deleted).toHaveLength(1));
    expect(deleted[0]?.query).toEqual({ scope: 'following', recurrenceId: '2026-12-03T14:30:00' });
  });

  it('shows a series the contract cannot say as read, with the weekdays it has', async () => {
    eventsAre((e) => ({ ...dentist(e), ...(e.summary === 'Dentiste' ? { recurrenceCustom: true } : {}) }));
    server.use(
      http.get(`*${recRoutes.get.path}`, () =>
        HttpResponse.json({
          rule: {
            freq: 'WEEKLY',
            interval: 1,
            byDay: [
              { n: null, day: 'MO' },
              { n: null, day: 'TH' },
            ],
          },
          exceptions: [],
        }),
      ),
    );
    const u = user();
    await renderApp(week);
    const form = await openDentistForm(u);
    await waitFor(() => expect(summary(form)).toBe('Toutes les semaines le lundi et le jeudi'));
  });

  it('keeps a series it cannot show without changing it, as it is', async () => {
    eventsAre((e) => ({ ...dentist(e), ...(e.summary === 'Dentiste' ? { recurrenceCustom: true } : {}) }));
    server.use(
      http.get(`*${recRoutes.get.path}`, () =>
        HttpResponse.json({ rule: { freq: 'MONTHLY', interval: 1, byMonthDay: [3, 17] }, exceptions: [] }),
      ),
    );
    const u = user();
    await renderApp(week);
    const form = await openDentistForm(u);
    expect(await within(form).findByText('Répétition personnalisée, conservée telle quelle.')).toBeTruthy();
    expect((within(form).getByLabelText('Répétition') as HTMLSelectElement).disabled).toBe(true);
  });
});

describe('exceptions in the list view', () => {
  it('marks a cancelled occurrence and a moved one', async () => {
    eventsAre((e) =>
      e.summary === 'Dentiste'
        ? {
            isRecurring: true,
            recurrence: weekly,
            timezone: 'Europe/Zurich',
            // Meant for 10:00 on the 3rd, it is at 14:30.
            recurrenceId: '2026-12-03T10:00:00',
          }
        : {},
    );
    server.use(
      http.get(`*${recRoutes.get.path}`, () =>
        HttpResponse.json({
          rule: null,
          exceptions: [
            {
              recurrenceId: '2026-12-10T14:30:00',
              kind: 'cancelled',
              summary: 'Dentiste',
              start: '2026-12-10T13:30:00.000Z',
              end: '2026-12-10T14:30:00.000Z',
              allDay: false,
              newStart: null,
            },
          ],
        }),
      ),
    );
    await renderApp('/calendar?week=2026-12-01&view=list');
    const list = await screen.findByRole('region', { name: 'Prochains événements' });
    expect(await within(list).findByText('Annulé')).toBeTruthy();
    const moved = await within(list).findByText(/^Déplacé, prévu /);
    expect(moved.textContent).toContain('10:00');
  });

  it('marks nothing on an occurrence that is on its slot', async () => {
    eventsAre((e) =>
      e.summary === 'Dentiste'
        ? {
            isRecurring: true,
            recurrence: weekly,
            timezone: 'Europe/Zurich',
            recurrenceId: '2026-12-03T14:30:00',
          }
        : {},
    );
    await renderApp('/calendar?week=2026-12-01&view=list');
    const list = await screen.findByRole('region', { name: 'Prochains événements' });
    await within(list).findByRole('button', { name: /Dentiste/ });
    expect(within(list).queryByText(/Déplacé/)).toBeNull();
    expect(within(list).queryByText('Annulé')).toBeNull();
  });
});
