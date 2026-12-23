// The table of Réglages > Notifications: one value with the menu of a conversation, the account and the calendar.
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetChat } from '../../mocks/chat.ts';
import { preferencePatches, resetPreferences } from '../../mocks/handlers.ts';
import { server } from '../../mocks/server.ts';
import { calendarHandlers } from '../../mocks/settings/calendar.ts';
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
    await user.click(screen.getByRole('button', { name: 'Seulement celles qui diffèrent' }));
    expect(checked(phone)).toBe(false);
    expect(checked('Notifications de général : Ordinateur')).toBe(true);
    await user.click(screen.getByRole('switch', { name: phone }));
    await waitFor(() => expect(choice()).toBe('all'));
    // Back to normal: still there, so that a slip can be undone.
    expect(checked(phone)).toBe(true);
  });

  it('has one switch for the reminders of a calendar account', async () => {
    server.use(...calendarHandlers);
    await renderApp('/settings/notifications');
    expect(await screen.findByRole('switch', { name: 'Rappels de Radicale' })).toBeTruthy();
    // Theirs are the computer and the phone together: no switch for one of them.
    expect(screen.queryByRole('switch', { name: /Radicale : / })).toBeNull();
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
    expect(checked('Pastille de l’onglet')).toBe(true);
  });
});
