import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { preferencePatches, resetPreferences } from '../../mocks/handlers.ts';
import { server } from '../../mocks/server.ts';
import { calendarHandlers, calendarMock, resetCalendarMocks } from '../../mocks/settings/calendar.ts';
import { browserNotifyEnv, setNotifyEnv } from '../../screens/calendar/reminderNotify.ts';
import { renderApp } from '../../test/renderApp.tsx';

// This section's mock server answers before the app-wide one (which other screens share).
beforeEach(() => server.use(...calendarHandlers));

beforeEach(() => {
  resetCalendarMocks();
  resetPreferences();
});

/** The (i) tips open on hover: hover them one by one until the text shows. */
async function tipShows(user: ReturnType<typeof userEvent.setup>, text: RegExp) {
  for (const b of screen.getAllByRole('button', { name: 'Plus d’informations' })) {
    await user.hover(b);
    if (screen.queryByText(text)) return true;
  }
  return false;
}

describe('settings calendar', () => {
  it('lists the calendars grouped by account, with the read only mark', async () => {
    await renderApp('/settings/calendar');
    const radicale = await screen.findByRole('list', { name: 'Agendas de Radicale' });
    expect(within(radicale).getByText('Travail')).toBeTruthy();
    const nextcloud = screen.getByRole('list', { name: 'Agendas de Nextcloud' });
    expect(within(nextcloud).getByText('Lecture seule')).toBeTruthy();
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

  it('switches the reminders of one calendar off and on, from its menu', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/calendar');
    await user.click(await screen.findByRole('button', { name: "Plus d'actions : Travail" }));
    await user.click(await screen.findByRole('menuitem', { name: 'Couper les rappels' }));
    await waitFor(() =>
      expect(calendarMock.patches).toEqual([{ id: expect.any(String), patch: { reminders: false } }]),
    );
    // The other calendars are not touched, and the visibility switch is a separate one.
    await user.click(await screen.findByRole('button', { name: "Plus d'actions : Travail" }));
    await user.click(await screen.findByRole('menuitem', { name: 'Activer les rappels' }));
    await waitFor(() => expect(calendarMock.patches[1]?.patch).toEqual({ reminders: true }));
    expect(screen.getByRole('switch', { name: 'Afficher Travail' })).toHaveProperty('checked', true);
  });

  it('switches the reminders of a whole account, and shows its calendars as off', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/calendar');
    await user.click(await screen.findByRole('switch', { name: 'Rappels du compte Radicale' }));
    await waitFor(() =>
      expect(calendarMock.accountPatches).toEqual([{ id: expect.any(String), reminders: false }]),
    );
    await waitFor(() => expect(screen.getAllByText('Rappels coupés pour ce compte')).toHaveLength(2));
    // The other account keeps its own reminders.
    expect(screen.getAllByText('Rappels activés').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('switch', { name: 'Rappels du compte Radicale' }));
    await waitFor(() => expect(screen.queryAllByText('Rappels coupés pour ce compte')).toHaveLength(0));
  });

  it('has no reminders switch on a calendar that is not from a CalDAV account', async () => {
    calendarMock.calendars.push({
      ...(calendarMock.calendars[2] as (typeof calendarMock.calendars)[number]),
      id: '00000000-0000-4000-8000-000000005999',
      accountId: '00000000-0000-4000-8000-000000004999',
      accountName: 'Feed',
      name: 'Holidays',
      serverName: 'Holidays',
      reminders: undefined,
      accountReminders: undefined,
    });
    await renderApp('/settings/calendar');
    await screen.findByRole('list', { name: 'Agendas de Feed' });
    expect(screen.queryByRole('switch', { name: 'Rappels de Holidays' })).toBeNull();
    expect(screen.queryByRole('switch', { name: 'Rappels du compte Feed' })).toBeNull();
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

  it('turns the « À venir » tile of the mail sidebar off, on by default', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/calendar');
    const toggle = await screen.findByRole('switch', { name: 'Afficher « À venir »' });
    expect((toggle as HTMLInputElement).checked).toBe(true);
    await user.click(toggle);
    await waitFor(() => expect(preferencePatches).toEqual([{ upcomingEnabled: false }]));
  });

  it('chooses the calendar that feeds « À venir », « Tous » writing an empty id', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/calendar');
    const select = await screen.findByRole('combobox', { name: 'Agenda de « À venir »' });
    expect(within(select).getAllByRole('option')[0]?.textContent).toBe('Tous les agendas');
    const first = within(select).getAllByRole('option')[1] as HTMLOptionElement;
    await user.selectOptions(select, first.value);
    await user.selectOptions(select, '');
    await waitFor(() =>
      expect(preferencePatches).toEqual([{ upcomingCalendarId: first.value }, { upcomingCalendarId: '' }]),
    );
  });

  it('writes the default calendar to the preferences, and an empty one for « le dernier utilisé »', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/calendar');
    const select = await screen.findByRole('combobox', { name: 'Agenda par défaut' });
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
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('29 nov. – 5 déc. 2026'),
    );
  });

  it('writes the default reminder of every event, an hour until chosen, « Aucun » turning it off', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/calendar');
    const select = await screen.findByRole('combobox', { name: 'Rappel par défaut' });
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

  it('asks the browser for desktop notifications on a click, and says when it blocks them', async () => {
    const user = userEvent.setup();
    let permission: NotificationPermission = 'default';
    setNotifyEnv({
      ...browserNotifyEnv,
      supported: () => true,
      permission: () => permission,
      requestPermission: async () => {
        permission = 'denied';
        return permission;
      },
    });
    try {
      await renderApp('/settings/calendar');
      expect(await screen.findByText('Pas encore autorisées')).toBeTruthy();
      await user.click(screen.getByRole('button', { name: 'Autoriser' }));
      expect(await screen.findByText('Bloquées par le navigateur')).toBeTruthy();
      expect(await tipShows(user, /autorisez-les dans les réglages du site/)).toBe(true);
      expect(screen.queryByRole('button', { name: 'Autoriser' })).toBeNull();
    } finally {
      setNotifyEnv(browserNotifyEnv);
    }
  });
});
