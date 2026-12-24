// The table of Réglages > Notifications: one value with the menu of a conversation, the account and the calendar.
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetChat } from '../../mocks/chat.ts';
import { preferencePatches, resetPreferences } from '../../mocks/handlers.ts';
import { server } from '../../mocks/server.ts';
import { calendarHandlers, calendarMock, resetCalendarMocks } from '../../mocks/settings/calendar.ts';
import { conversationsKey } from '../../screens/chat/api.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { choiceOf, placesOf } from './SourcesTable.tsx';

beforeEach(() => {
  localStorage.clear();
  resetChat();
});

const checked = (name: string) => (screen.getByRole('switch', { name }) as HTMLInputElement).checked;
type Conversations = { conversations: { name: string; notifications?: string }[] };

describe('the notification table', () => {
  it('turns the four choices of a conversation into two switches, and back', () => {
    for (const choice of ['all', 'computer', 'phone', 'none'] as const)
      expect(choiceOf(placesOf(choice))).toBe(choice);
  });

  it('has a line per account, one for the whole chat, and nothing for what has no setting', async () => {
    await renderApp('/settings/notifications');
    const table = await screen.findByRole('table');
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(['Source', 'Ordinateur', 'Téléphone']);
    for (const name of ['Perso', 'Messagerie'])
      for (const place of ['Ordinateur', 'Téléphone'])
        expect(
          await within(table).findByRole('switch', { name: `Notifications de ${name} : ${place}` }),
        ).toBeTruthy();
    // No setting is behind a call or an invitation: no line for them.
    expect(within(table).queryByText(/Appels|Invitations/)).toBeNull();
  });

  it('changes a conversation as its own menu does, and keeps its line in sight', async () => {
    const user = userEvent.setup();
    const { queryClient } = await renderApp('/settings/notifications');
    await user.click(await screen.findByRole('button', { name: /^Toutes les conversations/ }));
    const phone = 'Notifications de général : Téléphone';
    await user.click(await screen.findByRole('switch', { name: phone }));
    const choice = () =>
      queryClient
        .getQueryData<Conversations>(conversationsKey)
        ?.conversations.find((c) => c.name === 'général')?.notifications;
    await waitFor(() => expect(choice()).toBe('computer'));
    await user.click(screen.getByRole('button', { name: /^Toutes les conversations/ }));
    expect(checked(phone)).toBe(false);
    expect(checked('Notifications de général : Ordinateur')).toBe(true);
    await user.click(screen.getByRole('switch', { name: phone }));
    await waitFor(() => expect(choice()).toBe('all'));
    // Back to normal: still there, so that a slip can be undone.
    expect(checked(phone)).toBe(true);
  });

  it('turns the reminders of a calendar account off everywhere: both switches show the one setting', async () => {
    server.use(...calendarHandlers);
    resetCalendarMocks();
    const user = userEvent.setup();
    await renderApp('/settings/notifications');
    const [computer, phone] = [
      'Notifications de Rappels de Radicale : Ordinateur',
      'Notifications de Rappels de Radicale : Téléphone',
    ] as const;
    await user.click(await screen.findByRole('switch', { name: phone }));
    await waitFor(() =>
      expect(calendarMock.accountPatches).toEqual([{ id: expect.any(String), reminders: false }]),
    );
    await waitFor(() => expect([checked(computer), checked(phone)]).toEqual([false, false]));
    // The other account keeps its own.
    expect(checked('Notifications de Rappels de Nextcloud : Ordinateur')).toBe(true);
  });

  it('turns the reminders of one calendar off and on, under its account', async () => {
    server.use(...calendarHandlers);
    resetCalendarMocks();
    const user = userEvent.setup();
    await renderApp('/settings/notifications');
    const name = 'Notifications de Rappels de Travail : Ordinateur';
    const unfold = await screen.findByRole('button', { name: 'Rappels de chaque agenda de Radicale' });
    expect(screen.queryByRole('switch', { name })).toBeNull();
    await user.click(unfold);
    await user.click(await screen.findByRole('switch', { name }));
    await waitFor(() =>
      expect(calendarMock.patches).toEqual([{ id: expect.any(String), patch: { reminders: false } }]),
    );
    await waitFor(() => expect(checked(name)).toBe(false));
    await user.click(screen.getByRole('switch', { name }));
    await waitFor(() => expect(calendarMock.patches[1]?.patch).toEqual({ reminders: true }));
  });

  it('sets the default of the whole chat', async () => {
    resetPreferences();
    const user = userEvent.setup();
    await renderApp('/settings/notifications');
    await user.click(await screen.findByRole('switch', { name: 'Notifications de Messagerie : Téléphone' }));
    await waitFor(() => expect(preferencePatches).toContainEqual({ chatNotifications: 'computer' }));
    // What does not follow it now has a line.
    expect(await screen.findByRole('switch', { name: 'Notifications de général : Téléphone' })).toBeTruthy();
  });

  it('is at its own address, which the older one leads to', async () => {
    const { router } = await renderApp('/settings/mail#notifications');
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/notifications'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Notifications' })).toBeTruthy();
  });

  it('has the two badges side by side, both on until turned off', async () => {
    await renderApp('/settings/notifications');
    await screen.findByRole('switch', { name: 'Pastille sur l’icône de l’app' });
    await waitFor(() => expect(checked('Pastille sur l’icône de l’app')).toBe(true));
    expect(checked('Pastille sur l’onglet du navigateur')).toBe(true);
  });
});
