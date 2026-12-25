import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { preferencePatches, resetPreferences } from '../../mocks/handlers.ts';
import { server } from '../../mocks/server.ts';
import { calendarHandlers, calendarMock, resetCalendarMocks } from '../../mocks/settings/calendar.ts';
import { renderApp } from '../../test/renderApp.tsx';

// This section's mock server answers before the app-wide one (which other screens share).
beforeEach(() => server.use(...calendarHandlers));

beforeEach(() => {
  resetCalendarMocks();
  resetPreferences();
});

describe('settings calendar', () => {
  it('lists the calendars grouped by account, with the read only mark', async () => {
    await renderApp('/settings/calendar');
    const radicale = await screen.findByRole('list', { name: 'Agendas de Radicale' });
    expect(within(radicale).getByText('Travail')).toBeTruthy();
    const nextcloud = screen.getByRole('list', { name: 'Agendas de Nextcloud' });
    expect(within(nextcloud).getByText('Nextcloud · Lecture seule')).toBeTruthy();
  });

  it('hides a calendar with its switch', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/calendar');
    const sw = await screen.findByRole('switch', { name: 'Afficher Travail' });
    expect(sw).toHaveProperty('checked', true);
    await user.click(sw);
    await waitFor(() =>
      expect(calendarMock.patches).toEqual([{ id: expect.any(String), patch: { visible: false } }]),
    );
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Afficher Travail' })).toHaveProperty('checked', false),
    );
  });

  it('leaves the reminders to Notifications', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/calendar');
    await user.click(await screen.findByRole('button', { name: "Plus d'actions : Travail" }));
    await screen.findByRole('menuitem', { name: 'Modifier' });
    expect(screen.queryByRole('menuitem', { name: /rappels/ })).toBeNull();
  });

  it('renames a calendar', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/calendar');
    await user.click(await screen.findByRole('button', { name: "Plus d'actions : Travail" }));
    await user.click(await screen.findByRole('menuitem', { name: 'Modifier' }));
    const dialog = await screen.findByRole('dialog', { name: "Modifier l'agenda" });
    const input = within(dialog).getByRole('textbox', { name: 'Nom affiché' });
    await user.type(input, 'Boulot');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('Boulot')).toBeTruthy();
    expect(calendarMock.patches[0]?.patch).toMatchObject({ displayName: 'Boulot' });
  });

  it('ignores a calendar and shows it as ignored', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/calendar');
    await user.click(await screen.findByRole('button', { name: "Plus d'actions : Perso" }));
    await user.click(await screen.findByRole('menuitem', { name: /Ignorer cet agenda/ }));
    expect(await screen.findByText('Ignoré')).toBeTruthy();
    expect(screen.queryByRole('switch', { name: 'Afficher Perso' })).toBeNull();
  });

  it('writes the time zone and the first day of the week to the preferences', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/calendar');
    const tz = await screen.findByRole('combobox', { name: 'Fuseau horaire' });
    await user.selectOptions(tz, 'Europe/Zurich');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Premier jour de la semaine' }), 'sunday');
    await waitFor(() =>
      expect(preferencePatches).toEqual([{ calendarTimezone: 'Europe/Zurich' }, { weekStart: 'sunday' }]),
    );
  });

  it('writes the working hours, 08:00 to 18:00 until chosen', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/calendar');
    const start = await screen.findByRole('combobox', { name: 'Début des heures de travail' });
    expect((start as HTMLSelectElement).value).toBe('8');
    expect(
      (screen.getByRole('combobox', { name: 'Fin des heures de travail' }) as HTMLSelectElement).value,
    ).toBe('18');
    await user.selectOptions(start, '9');
    await waitFor(() => expect(preferencePatches).toEqual([{ workingHours: { start: 9, end: 18 } }]));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Fin des heures de travail' }), '17');
    await waitFor(() => expect(preferencePatches[1]).toEqual({ workingHours: { start: 9, end: 17 } }));
  });

  it('chooses what « À venir » shows in the mail: every calendar, one of them, or nothing', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/calendar');
    const select = await screen.findByRole('combobox', { name: '« À venir » dans le Courrier' });
    const options = within(select).getAllByRole('option') as HTMLOptionElement[];
    expect([options[0]?.textContent, options.at(-1)?.textContent]).toEqual(['Tous les agendas', 'Masqué']);
    const first = options[1] as HTMLOptionElement;
    await user.selectOptions(select, first.value);
    await user.selectOptions(select, 'Masqué');
    expect((select as HTMLSelectElement).selectedOptions[0]?.textContent).toBe('Masqué');
    await user.selectOptions(select, '');
    await waitFor(() =>
      expect(preferencePatches).toEqual([
        { upcomingEnabled: true, upcomingCalendarId: first.value },
        // Hidden, it keeps the calendar it showed.
        { upcomingEnabled: false },
        { upcomingEnabled: true, upcomingCalendarId: '' },
      ]),
    );
  });

  it('writes the default calendar to the preferences, and an empty one for « le dernier utilisé »', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/calendar');
    const select = await screen.findByRole('combobox', { name: 'Agenda du premier événement' });
    const first = within(select).getAllByRole('option')[1] as HTMLOptionElement;
    await user.selectOptions(select, first.value);
    await user.selectOptions(select, '');
    await waitFor(() =>
      expect(preferencePatches).toEqual([{ defaultCalendarId: first.value }, { defaultCalendarId: '' }]),
    );
  });

  it('shows the agenda in the chosen time zone, from the chosen first day of the week', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/settings/calendar');
    await user.selectOptions(
      await screen.findByRole('combobox', { name: 'Premier jour de la semaine' }),
      'sunday',
    );
    await router.navigate({ to: '/calendar', search: { week: '2026-12-02' } });
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('29 novembre – 5 décembre 2026'),
    );
  });

  it('writes the default reminder of every event, an hour until chosen, « Aucun » turning it off', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/calendar');
    const select = await screen.findByRole('combobox', { name: 'Ajouter un rappel' });
    expect((select as HTMLSelectElement).value).toBe('60');
    expect(
      within(select)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual([
      'Aucun',
      '5 minutes avant',
      '10 minutes avant',
      '15 minutes avant',
      '30 minutes avant',
      '1 heure avant',
      '2 heures avant',
      '1 jour avant',
    ]);
    await user.selectOptions(select, '15');
    await user.selectOptions(select, '0');
    await waitFor(() =>
      expect(preferencePatches).toEqual([{ eventReminderMinutes: 15 }, { eventReminderMinutes: 0 }]),
    );
  });
});
