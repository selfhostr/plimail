// Muting and hiding from the left column (specs/api/chat.md#mute-and-hide), against the mock server: the menu of a row
// by a right click, the keyboard and its « … », how a muted row looks, the badge, and the hidden ones at the foot.
import { applyEvent } from '@plimail/client';
import { WsServerEvent } from '@plimail/contract';
import { act, configure, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setChatBroadcaster } from '../../mocks/chat.ts';
import { mockRooms } from '../../mocks/chatRooms.ts';
import * as fx from '../../mocks/fixtures.ts';
import { resetPreferences } from '../../mocks/handlers.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';

const SUPPORT = fx.id(7101);
const GENERAL = fx.id(7102);
const CLAIRE = fx.id(7201);

const patch = (id: string, body: object) =>
  fetch(`/api/chat/conversations/${id}/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const teams = async () => {
  const list = await screen.findByRole('list', { name: 'Salons' });
  await within(list).findAllByRole('link');
  return list;
};
const people = async () => {
  const list = await screen.findByRole('list', { name: 'Personnes' });
  await within(list).findByRole('link', { name: /Claire/ });
  return list;
};
const chatIcon = () =>
  within(screen.getByRole('navigation', { name: 'Applications' })).getByRole('link', {
    name: /^Messagerie/,
  });
const unreadOf = (label: string) => Number(/(\d+) message/.exec(label)?.[1] ?? 0);
const badge = () => unreadOf(chatIcon().getAttribute('aria-label') ?? '');
const unread = async () => {
  const res = await fetch('/api/chat/conversations');
  const { conversations } = (await res.json()) as { conversations: { id: string; unread: number }[] };
  return new Map(conversations.map((c) => [c.id, c.unread]));
};
const incoming = (id: string, text: string) =>
  act(() =>
    (
      window as unknown as { __mockChat: { incoming(id: string, text: string, who?: string): void } }
    ).__mockChat.incoming(id, text, 'claire'),
  );

/** The chat, with the events of the mock server applied as the socket would. */
async function openChat(id: string) {
  const app = await renderApp(`/chat?c=${id}`);
  setChatBroadcaster((message) => {
    // No `act`: one left running would hold back every later render of the file.
    void applyEvent(app.queryClient, WsServerEvent.parse(JSON.parse(message)));
  });
  return app;
}

// Each step waits for the server and for a menu to open: a busy runner takes more than the second given by default.
configure({ asyncUtilTimeout: 10_000 });
// Its code comes with the first menu opened: on a busy runner that import outlasts the wait for the menu.
beforeAll(() => import('./ConversationMenu.tsx'));
beforeEach(() => {
  mockRooms.reset();
  resetPreferences();
});
afterEach(() => setChatBroadcaster(() => {}));

describe('muting', () => {
  it('chooses where a team notifies from its menu, the current choice checked', async () => {
    const user = userEvent.setup();
    await openChat(SUPPORT);
    const list = await teams();
    fireEvent.contextMenu(within(list).getByRole('link', { name: /général/ }), { clientX: 9, clientY: 9 });
    let menu = await screen.findByRole('menu', { name: 'Actions pour général' });
    const group = within(menu).getByRole('group', { name: 'Notifications' });
    const choices = () =>
      within(screen.getByRole('menu'))
        .getAllByRole('menuitemradio')
        .map((i) => [i.textContent, i.getAttribute('aria-checked')]);
    expect(within(group).getAllByRole('menuitemradio')).toHaveLength(4);
    expect(choices()).toEqual([
      ['Ordinateur et téléphone', 'true'],
      ['Ordinateur seulement', 'false'],
      ['Téléphone seulement', 'false'],
      ['Aucune', 'false'],
    ]);
    expect(within(menu).getByRole('menuitem', { name: 'Masquer' })).toBeTruthy();
    await user.click(within(menu).getByRole('menuitemradio', { name: 'Téléphone seulement' }));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    // One kind of device only: the row does not change.
    expect(within(list).queryByRole('img', { name: 'Notifications coupées' })).toBeNull();
    fireEvent.contextMenu(within(list).getByRole('link', { name: /général/ }), { clientX: 9, clientY: 9 });
    menu = await screen.findByRole('menu', { name: 'Actions pour général' });
    expect(choices()[2]).toEqual(['Téléphone seulement', 'true']);
  });

  it('greys a muted team, with a dot instead of its count, and takes it out of the badge', async () => {
    const user = userEvent.setup();
    await openChat(CLAIRE);
    const list = await teams();
    const row = () => within(list).getByRole('link', { name: /support/ });
    await waitFor(() => expect(row().textContent).toMatch(/non lu/));
    // The open conversation is read first: the badge does not move on its own after that.
    await waitFor(async () => expect((await unread()).get(CLAIRE)).toBe(0));
    const counts = await unread();
    const before = [...counts.values()].reduce((n, u) => n + u, 0);
    const mine = counts.get(SUPPORT) ?? 0;
    expect(mine).toBeGreaterThan(0);
    await waitFor(() => expect(badge()).toBe(before));
    act(() => row().focus());
    await user.keyboard('{Shift>}{F10}{/Shift}');
    const menu = await screen.findByRole('menu', { name: 'Actions pour support' });
    await user.click(within(menu).getByRole('menuitemradio', { name: 'Aucune' }));
    expect(await within(row()).findByRole('img', { name: 'Notifications coupées' })).toBeTruthy();
    expect(within(row()).getByRole('img', { name: 'Nouveaux messages' })).toBeTruthy();
    expect(row().textContent).not.toMatch(/non lu/);
    await waitFor(() => expect(badge()).toBe(before - mine));
    await user.click(within(list).getByRole('button', { name: 'Actions pour support' }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Ordinateur et téléphone' }));
    await waitFor(() => expect(badge()).toBe(before));
    expect(within(row()).queryByRole('img', { name: 'Notifications coupées' })).toBeNull();
  });

  it('has the same entries on a person, after the message', async () => {
    const user = userEvent.setup();
    await openChat(GENERAL);
    const list = await people();
    await user.click(within(list).getByRole('button', { name: 'Actions pour Claire Dubois' }));
    const menu = await screen.findByRole('menu', { name: 'Actions pour Claire Dubois' });
    await user.click(within(menu).getByRole('menuitemradio', { name: 'Aucune' }));
    const row = () => within(list).getByRole('link', { name: /Claire/ });
    expect(await within(row()).findByRole('img', { name: 'Notifications coupées' })).toBeTruthy();
  });

  it('follows a choice made in another tab', async () => {
    await openChat(GENERAL);
    const list = await teams();
    await patch(SUPPORT, { notifications: 'none' });
    expect(await within(list).findByRole('img', { name: 'Notifications coupées' })).toBeTruthy();
    await patch(SUPPORT, { hidden: true });
    await waitFor(() => expect(within(list).queryByRole('link', { name: /support/ })).toBeNull());
  });

  it('puts the row back and says so when the server refuses', async () => {
    const user = userEvent.setup();
    server.use(
      http.patch('*/api/chat/conversations/:id/settings', () => HttpResponse.json({}, { status: 500 })),
    );
    await openChat(GENERAL);
    const list = await teams();
    await user.click(within(list).getByRole('button', { name: 'Actions pour support' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Masquer' }));
    expect(await screen.findByText('L’action a échoué.')).toBeTruthy();
    expect(await within(list).findByRole('link', { name: /support/ })).toBeTruthy();
  });
});

describe('hiding', () => {
  it('takes the open team off the list, opens another, and shows it again from the foot', async () => {
    const user = userEvent.setup();
    const { router } = await openChat(SUPPORT);
    const list = await teams();
    expect(screen.queryByRole('button', { name: /Salons masqués/ })).toBeNull();
    await user.click(within(list).getByRole('button', { name: 'Actions pour support' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Masquer' }));
    await waitFor(() => expect(within(list).queryByRole('link', { name: /support/ })).toBeNull());
    await waitFor(() => {
      const c = (router.state.location.search as { c?: string }).c;
      expect(c).toBeTruthy();
      expect(c).not.toBe(SUPPORT);
    });
    const fold = await screen.findByRole('button', { name: 'Salons masqués (1)' });
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Afficher support' })).toBeNull();
    await user.click(fold);
    await user.click(await screen.findByRole('button', { name: 'Afficher support' }));
    expect(await within(list).findByRole('link', { name: /support/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Salons masqués/ })).toBeNull();
  });

  it('brings a hidden person back with their next message, and not a team', async () => {
    await openChat(GENERAL);
    const list = await people();
    const channels = await teams();
    await patch(CLAIRE, { hidden: true });
    await patch(SUPPORT, { hidden: true });
    await screen.findByRole('button', { name: 'Salons masqués (2)' });
    expect(within(list).queryByRole('link', { name: /Claire/ })).toBeNull();
    incoming(SUPPORT, 'encore');
    incoming(CLAIRE, 'coucou');
    expect(await within(list).findByRole('link', { name: /Claire.*non lu/ })).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Salons masqués (1)' })).toBeTruthy();
    expect(within(channels).queryByRole('link', { name: /support/ })).toBeNull();
  });

  it('finds a hidden person in the search, and writing to them shows them again', async () => {
    const user = userEvent.setup();
    await openChat(GENERAL);
    const list = await people();
    await patch(CLAIRE, { hidden: true });
    await waitFor(() => expect(within(list).queryByRole('link', { name: /Claire/ })).toBeNull());
    await user.type(screen.getByRole('searchbox', { name: 'Rechercher' }), 'claire');
    await user.click(await within(list).findByRole('button', { name: /Claire/ }));
    expect(await within(list).findByRole('link', { name: /Claire/ })).toBeTruthy();
  });

  it('moves a team from the same menu, and one that comes back is where it was', async () => {
    const user = userEvent.setup();
    await openChat(GENERAL);
    const list = await teams();
    const order = () =>
      within(list)
        .getAllByRole('link')
        .map((a) => /général|support|zone/.exec(a.textContent ?? '')?.[0]);
    const res = await fetch('/api/chat/teams', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'zone', memberIds: [fx.me.id] }),
    });
    expect(res.ok).toBe(true);
    await waitFor(() => expect(order()).toEqual(['général', 'support', 'zone']));
    await patch(SUPPORT, { hidden: true });
    await waitFor(() => expect(order()).toEqual(['général', 'zone']));
    await user.click(within(list).getByRole('button', { name: 'Actions pour général' }));
    const menu = await screen.findByRole('menu', { name: 'Actions pour général' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((i) => i.textContent),
    ).toEqual(['Marquer comme non lu', 'Descendre', 'Masquer', 'Supprimer le salon']);
    expect(within(menu).getAllByRole('menuitemradio')).toHaveLength(4);
    await user.click(within(menu).getByRole('menuitem', { name: 'Descendre' }));
    await waitFor(() => expect(order()).toEqual(['zone', 'général']));
    await patch(SUPPORT, { hidden: false });
    await waitFor(() => expect(order()).toEqual(['zone', 'support', 'général']));
  });

  it('hides a voice room, with no choice of notifications', async () => {
    const user = userEvent.setup();
    await openChat(GENERAL);
    const rooms = await screen.findByRole('list', { name: 'Salons vocaux' });
    await user.click(await within(rooms).findByRole('button', { name: 'Actions pour Atelier' }));
    const menu = await screen.findByRole('menu', { name: 'Atelier' });
    expect(within(menu).queryByRole('menuitemradio')).toBeNull();
    await user.click(within(menu).getByRole('menuitem', { name: 'Masquer' }));
    await waitFor(() => expect(within(rooms).queryByRole('link', { name: /Atelier/ })).toBeNull());
    await user.click(await screen.findByRole('button', { name: 'Salons masqués (1)' }));
    await user.click(await screen.findByRole('button', { name: 'Afficher Atelier' }));
    expect(await within(rooms).findByRole('link', { name: /Atelier/ })).toBeTruthy();
  });
});
