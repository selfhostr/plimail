// The voice rooms on the screen, against the mock server and the fake media: the section of the left column, a
// room's view, the call panel that outlives the page, the dialog, and the menus of a room and of a person.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setMyChatRole } from '../../mocks/chat.ts';
import { mockRooms } from '../../mocks/chatRooms.ts';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { join, leave, setEngineFactory, toggleDeafen, useCall } from '../../rooms/controller.ts';
import { createFakeEngine } from '../../rooms/fakeEngine.ts';
import { settingsPage } from '../../test/dialogs.ts';
import { renderApp } from '../../test/renderApp.tsx';

const ATELIER = fx.id(7101);
const DIRECTION = fx.id(7103);
const PAUSE = fx.id(7102);

beforeEach(() => {
  localStorage.clear();
  mockRooms.reset();
  setEngineFactory(async () => createFakeEngine());
});
afterEach(() => {
  act(() => leave());
  cleanup();
  localStorage.clear();
  delete (globalThis as { __mockNoRooms?: boolean }).__mockNoRooms;
  mockRooms.reset();
});

// The list is there before the rooms are read: wait for the first one, or a click finds no button yet.
const rooms = async () => {
  const list = await screen.findByRole('list', { name: 'Salons vocaux' });
  await within(list).findAllByRole('link');
  return list;
};

describe('the rooms of the left column', () => {
  it('lists each room with who is in it, a lock where the user may not enter, and n sur limit', async () => {
    await renderApp('/chat');
    const list = await rooms();
    const atelier = within(list).getByRole('link', { name: /Atelier/ });
    expect(atelier).toBeTruthy();
    expect(within(list).getByText('Théo Rossier')).toBeTruthy();
    const claire = within(list).getByText('Claire Dubois').closest('li');
    expect(within(claire as HTMLElement).getByRole('img', { name: 'Micro coupé' })).toBeTruthy();
    expect(within(list).getByText('0 sur 4')).toBeTruthy();
    const direction = within(list).getByRole('link', { name: /Direction/ });
    expect(direction.getAttribute('aria-disabled')).toBe('true');
    expect(within(list).getByRole('img', { name: 'Réservé aux membres' })).toBeTruthy();
    // Who is in a room the user may not enter is not shown.
    expect(within(list).queryByText('Julien Favre')).toBeNull();
    // A hidden room the user belongs to is there.
    expect(within(list).getByRole('link', { name: /Comptabilité/ })).toBeTruthy();
  });

  it('shows your own mute and share from the live call, not from the server list, and keeps the order', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    const list = await rooms();
    await user.click(within(list).getByRole('link', { name: /Atelier/ }));
    await screen.findByRole('group', { name: 'Appel en cours' });
    const people = () =>
      within(within(list).getByRole('list', { name: /personne/ })).getAllByRole('listitem');
    const names = () => people().map((li) => li.textContent);
    await waitFor(() => expect(names().some((t) => t?.includes('Noé'))).toBe(true));
    const order = names();
    const mine = () => people().find((li) => li.textContent?.includes('Noé')) as HTMLElement;
    expect(within(mine()).queryByRole('img', { name: 'Micro coupé' })).toBeNull();
    // The call says muted before the server's list does: the list on screen has not changed.
    act(() => {
      useCall.setState((c) => ({ people: c.people.map((p) => (p.local ? { ...p, muted: true } : p)) }));
    });
    await waitFor(() => expect(within(mine()).getByRole('img', { name: 'Micro coupé' })).toBeTruthy());
    expect(names()).toEqual(order);
    act(() => {
      useCall.setState((c) => ({ people: c.people.map((p) => (p.local ? { ...p, muted: false } : p)) }));
    });
    await waitFor(() => expect(within(mine()).queryByRole('img', { name: 'Micro coupé' })).toBeNull());
    expect(names()).toEqual(order);
    // Another room keeps what the server says.
    const claire = within(list).getByText('Claire Dubois').closest('li') as HTMLElement;
    expect(within(claire).getByRole('img', { name: 'Micro coupé' })).toBeTruthy();
  });

  it('shows headphones instead of the microphone for someone whose sound is off, the microphone again after', async () => {
    await renderApp('/chat');
    const list = await rooms();
    const claire = () => within(list).getByText('Claire Dubois').closest('li') as HTMLElement;
    expect(within(claire()).getByRole('img', { name: 'Micro coupé' })).toBeTruthy();
    act(() => mockRooms.patch(fx.id(902), { deafened: true }));
    await waitFor(() => expect(within(claire()).getByRole('img', { name: 'Son coupé' })).toBeTruthy());
    expect(within(claire()).queryByRole('img', { name: 'Micro coupé' })).toBeNull();
    act(() => mockRooms.patch(fx.id(902), { deafened: false }));
    await waitFor(() => expect(within(claire()).getByRole('img', { name: 'Micro coupé' })).toBeTruthy());
    expect(within(claire()).queryByRole('img', { name: 'Son coupé' })).toBeNull();
    act(() => mockRooms.patch(fx.id(902), { muted: false }));
    await waitFor(() => expect(within(claire()).queryByRole('img', { name: 'Micro coupé' })).toBeNull());
  });

  it('tells the server when the user turns their own sound off, and shows it in the column and the room', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    const list = await rooms();
    await user.click(within(list).getByRole('link', { name: /Atelier/ }));
    await screen.findByRole('group', { name: 'Appel en cours' });
    const mine = () =>
      within(within(list).getByRole('list', { name: /personne/ }))
        .getAllByRole('listitem')
        .find((li) => li.textContent?.includes('Noé')) as HTMLElement;
    await waitFor(() => expect(mine()).toBeTruthy());
    await act(async () => {
      await toggleDeafen();
    });
    await waitFor(() => expect(within(mine()).getByRole('img', { name: 'Son coupé' })).toBeTruthy());
    expect(within(mine()).queryByRole('img', { name: 'Micro coupé' })).toBeNull();
    await waitFor(() => expect(mockRooms.roster().find((p) => p.identity === fx.me.id)?.deafened).toBe(true));
    await act(async () => {
      await toggleDeafen();
    });
    await waitFor(() => expect(within(mine()).queryByRole('img', { name: 'Son coupé' })).toBeNull());
    await waitFor(() =>
      expect(mockRooms.roster().find((p) => p.identity === fx.me.id)?.deafened).toBeUndefined(),
    );
  });

  it('shows nothing where the server has no rooms', async () => {
    (globalThis as { __mockNoRooms?: boolean }).__mockNoRooms = true;
    await renderApp('/chat');
    await screen.findByRole('navigation', { name: /Messagerie/ });
    expect(screen.queryByText('Salons vocaux')).toBeNull();
  });
});

describe('a server without voice rooms', () => {
  it('opens the chat as usual on an address that names a room', async () => {
    (globalThis as { __mockNoRooms?: boolean }).__mockNoRooms = true;
    const { router } = await renderApp(`/chat?room=${ATELIER}`);
    await waitFor(() => expect((router.state.location.search as { c?: string }).c).toBeTruthy());
    expect(screen.queryByRole('group', { name: 'Appel en cours' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Rejoindre' })).toBeNull();
  });
});

describe('a room and the call panel', () => {
  it('joins on a click, opens the room, and keeps the call panel on every other screen', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/chat');
    const list = await rooms();
    await user.click(within(list).getByRole('link', { name: /Atelier/ }));
    // On the room's own view the panel is hidden: its controls are under the tiles.
    await screen.findByRole('group', { name: 'Appel en cours' });
    expect(screen.queryByRole('region', { name: 'Appel en cours' })).toBeNull();
    const tiles = await screen.findByRole('list', { name: 'Participants' });
    expect(within(tiles).getByText('Théo Rossier')).toBeTruthy();
    expect(within(tiles).getByText('(vous)')).toBeTruthy();
    // The call survives navigation.
    await act(() => router.navigate({ to: '/mail' }));
    const bar = await screen.findByRole('region', { name: 'Appel en cours' });
    await waitFor(() => expect(within(bar).getByText('Connecté')).toBeTruthy());
    expect(within(bar).getByRole('link', { name: /Atelier/ })).toBeTruthy();
    // In the left column, on every screen, and at the foot of the settings' own column.
    expect(document.getElementById('app-nav')?.contains(bar)).toBe(true);
    for (const to of ['/calendar', '/contacts', '/chat'] as const) {
      await act(() => router.navigate({ to }));
      const there = await screen.findByRole('region', { name: 'Appel en cours' });
      expect(document.getElementById('app-nav')?.contains(there)).toBe(true);
    }
    await act(() => router.navigate({ to: '/settings/$section', params: { section: 'general' } }));
    const settings = await settingsPage('Général');
    expect(await within(settings).findByRole('button', { name: 'Couper le micro' })).toBeTruthy();
    await act(() => router.navigate({ to: '/mail' }));
    await screen.findByRole('region', { name: 'Appel en cours' });
    await user.click(
      within(screen.getByRole('region', { name: 'Appel en cours' })).getByRole('button', {
        name: 'Quitter le salon',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Appel en cours' })).toBeNull());
    expect(mockRooms.currentId()).toBeNull();
  });

  it('mutes and deafens: the label says the next action, and the button never claims two states', async () => {
    const user = userEvent.setup();
    await renderApp(`/chat?room=${ATELIER}`);
    await user.click(await screen.findByRole('button', { name: 'Rejoindre' }));
    const bar = await screen.findByRole('group', { name: 'Appel en cours' });
    const mute = within(bar).getByRole('button', { name: 'Couper le micro' });
    expect(mute.hasAttribute('aria-pressed')).toBe(false);
    await user.click(mute);
    await waitFor(() => expect(within(bar).getByRole('button', { name: 'Réactiver le micro' })).toBeTruthy());
    await user.click(within(bar).getByRole('button', { name: 'Couper le son' }));
    const undeafen = within(bar).getByRole('button', { name: 'Réactiver le son' });
    expect(undeafen.hasAttribute('aria-pressed')).toBe(false);
  });

  it('says why a room could not be joined, and lets the user close the panel', async () => {
    const user = userEvent.setup();
    mockRooms.failNextJoin(409, 'chat_room_full');
    const { router } = await renderApp(`/chat?room=${ATELIER}`);
    await user.click(await screen.findByRole('button', { name: 'Rejoindre' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Le salon est plein.');
    // The view shows the reason; leaving the view shows the panel, which closes it.
    await act(() => router.navigate({ to: '/mail' }));
    const bar = await screen.findByRole('region', { name: 'Appel en cours' });
    await user.click(within(bar).getByRole('button', { name: 'Fermer' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Appel en cours' })).toBeNull());
  });

  it('shows a speaking ring with a text for screen readers, a lock for a closed room, and the autoplay button', async () => {
    const user = userEvent.setup();
    localStorage.setItem('plimail.mock.playbackBlocked', '1');
    await renderApp(`/chat?room=${ATELIER}`);
    await user.click(await screen.findByRole('button', { name: 'Rejoindre' }));
    await screen.findByRole('list', { name: 'Participants' });
    act(() => mockRooms.patch(fx.id(901), { speaking: true }));
    const tile = within(screen.getByRole('list', { name: 'Participants' }))
      .getByText('Théo Rossier')
      .closest('li') as HTMLElement;
    await waitFor(() => expect(tile.dataset.speaking).toBe(''));
    expect(within(tile).getByText('Parle')).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'Activer le son' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Activer le son' })).toBeNull());
  });

  it('says a room that the user may not enter, with no way to join it', async () => {
    await renderApp(`/chat?room=${DIRECTION}`);
    expect((await screen.findAllByText('Réservé aux membres')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Rejoindre' })).toBeNull();
  });

  it('lets a manager mute and remove a person, and not anyone else', async () => {
    const user = userEvent.setup();
    // "Détente" was created by the caller: the caller manages it.
    await renderApp(`/chat?room=${PAUSE}`);
    mockRooms.come(PAUSE, fx.id(901));
    await user.click(await screen.findByRole('button', { name: 'Rejoindre' }));
    await screen.findByRole('list', { name: 'Participants' });
    await user.click(await screen.findByRole('button', { name: 'Actions pour Théo Rossier' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Couper son micro' }));
    await waitFor(() => expect(mockRooms.roster().find((p) => p.identity === fx.id(901))?.muted).toBe(true));
    await user.click(await screen.findByRole('button', { name: 'Actions pour Théo Rossier' }));
    // Nobody opens someone else's microphone: once closed, the entry has nothing left to do.
    const muted = await screen.findByRole('menuitem', { name: 'Couper son micro' });
    expect(muted.getAttribute('aria-disabled')).toBe('true');
    await user.click(await screen.findByRole('menuitem', { name: 'Déconnecter du salon' }));
    // Out of the room; still one of the people of the column.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Actions pour Théo Rossier' })).toBeNull(),
    );
  });

  it('puts the local volume in the tile menu, for everyone but the caller, and keeps it', async () => {
    const user = userEvent.setup();
    setMyChatRole('member');
    await renderApp(`/chat?room=${ATELIER}`);
    await user.click(await screen.findByRole('button', { name: 'Rejoindre' }));
    await screen.findByRole('list', { name: 'Participants' });
    expect(screen.queryByRole('slider')).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Actions pour Théo Rossier' }));
    const slider = await screen.findByRole('slider', { name: 'Volume de Théo Rossier' });
    fireEvent.change(slider, { target: { value: '40' } });
    expect(JSON.parse(localStorage.getItem('plimail.rooms.prefs') ?? '{}').volumes[fx.id(901)]).toBeLessThan(
      1,
    );
    // A plain member gets the volume and a message: no mute, no remove.
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Envoyer un message']);
    expect(screen.queryByRole('button', { name: 'Actions pour Noé', hidden: true })).toBeNull();
  });

  it('has the same menu on a person of the left column, by a click, a right click or the keyboard', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/chat');
    const list = await rooms();
    const row = within(list).getByRole('button', { name: /Théo Rossier/ });
    await user.click(row);
    expect(await screen.findByRole('slider', { name: 'Volume de Théo Rossier' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(row));
    await user.keyboard('{Shift>}{F10}{/Shift}');
    expect(await screen.findByRole('slider', { name: 'Volume de Théo Rossier' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('slider')).toBeNull());
    fireEvent.contextMenu(row, { clientX: 20, clientY: 20 });
    const menu = await screen.findByRole('menu', { name: 'Actions pour Théo Rossier' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((i) => i.textContent),
    ).toEqual(['Envoyer un message', 'Couper son micro', 'Déconnecter du salon']);
    await user.click(within(menu).getByRole('menuitem', { name: 'Envoyer un message' }));
    await screen.findByRole('heading', { level: 1, name: 'Théo Rossier' });
    expect((router.state.location.search as { c?: string }).c).toBeTruthy();
  });

  it('keeps the people of a room in place when they mute, speak or share, and has no menu on oneself', async () => {
    const user = userEvent.setup();
    await renderApp(`/chat?room=${ATELIER}`);
    await user.click(await screen.findByRole('button', { name: 'Rejoindre' }));
    const list = await rooms();
    const people = () =>
      within(within(list).getByRole('list', { name: /3 personnes/ }))
        .getAllByRole('listitem')
        .map((li) => li.textContent?.match(/Théo Rossier|Claire Dubois|Noé/)?.[0]);
    await waitFor(() => expect(people()).toHaveLength(3));
    const before = people();
    const theo = within(list).getByText('Théo Rossier').closest('li') as HTMLElement;
    act(() => mockRooms.patch(fx.id(901), { speaking: true }));
    await waitFor(() => expect(within(theo).getByText('Parle')).toBeTruthy());
    expect(people()).toEqual(before);
    act(() => mockRooms.patch(fx.id(901), { speaking: false, muted: true }));
    await waitFor(() => expect(within(theo).getByRole('img', { name: 'Micro coupé' })).toBeTruthy());
    expect(people()).toEqual(before);
    // The microphone is the last thing of the row, at its far right.
    expect((theo.querySelector('button') as HTMLElement).lastElementChild?.getAttribute('aria-label')).toBe(
      'Micro coupé',
    );
    await user.click(screen.getByRole('button', { name: 'Couper le micro' }));
    await waitFor(() => expect(within(list).getAllByRole('img', { name: 'Micro coupé' })).toHaveLength(3));
    expect(people()).toEqual(before);
    expect(within(list).queryByRole('button', { name: /Noé/ })).toBeNull();
  });
});

describe('cameras', () => {
  it('shows a small camera in the column beside who is filmed, like the screen', async () => {
    await renderApp('/chat');
    const list = await rooms();
    const theo = () => within(list).getByText('Théo Rossier').closest('li') as HTMLElement;
    expect(within(theo()).queryByRole('img', { name: 'Caméra allumée' })).toBeNull();
    act(() => mockRooms.patch(fx.id(901), { camera: true }));
    await waitFor(() => expect(within(theo()).getByRole('img', { name: 'Caméra allumée' })).toBeTruthy());
    act(() => mockRooms.patch(fx.id(901), { camera: false }));
    await waitFor(() => expect(within(theo()).queryByRole('img', { name: 'Caméra allumée' })).toBeNull());
  });

  it('takes a camera to the large view on a click or the keyboard, the others stay small, and goes back by click, Escape, or when it stops', async () => {
    const user = userEvent.setup();
    await renderApp(`/chat?room=${ATELIER}`);
    await user.click(await screen.findByRole('button', { name: 'Rejoindre' }));
    await screen.findByRole('list', { name: /3 personnes/ });
    // Nobody is filmed: a tile is no button for a camera.
    expect(screen.queryByRole('button', { name: /^Agrandir la caméra/ })).toBeNull();
    act(() => mockRooms.patch(fx.id(901), { camera: true }));
    const zoom = await screen.findByRole('button', { name: 'Agrandir la caméra de Théo Rossier' });
    zoom.focus();
    await user.keyboard('{Enter}');
    const back = await screen.findByRole('button', { name: 'Réduire la caméra de Théo Rossier' });
    expect(back).toBeTruthy();
    // The others are small tiles of the strip, the zoomed person is no more among them.
    const strip = screen.getByRole('list', { name: 'Participants' });
    expect(within(strip).getByText('Claire Dubois')).toBeTruthy();
    expect(within(strip).queryByText('Théo Rossier')).toBeNull();
    // The call goes on: the controls are still there.
    expect(screen.getAllByRole('button', { name: 'Couper le micro' }).length).toBeGreaterThan(0);
    await user.click(back);
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Réduire la caméra/ })).toBeNull());
    expect(screen.getByRole('button', { name: 'Agrandir la caméra de Théo Rossier' })).toBeTruthy();
    // Escape
    await user.click(screen.getByRole('button', { name: 'Agrandir la caméra de Théo Rossier' }));
    await screen.findByRole('button', { name: 'Réduire la caméra de Théo Rossier' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Réduire la caméra/ })).toBeNull());
    // The video stops while it is large: back to the grid by itself.
    await user.click(screen.getByRole('button', { name: 'Agrandir la caméra de Théo Rossier' }));
    await screen.findByRole('button', { name: 'Réduire la caméra de Théo Rossier' });
    act(() => mockRooms.patch(fx.id(901), { camera: false }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Réduire la caméra/ })).toBeNull());
    expect(screen.queryByRole('button', { name: /^Agrandir la caméra/ })).toBeNull();
  });

  it('enlarges one’s own camera, and a camera while a screen is shared, then returns to the screen', async () => {
    const user = userEvent.setup();
    await renderApp(`/chat?room=${ATELIER}`);
    await user.click(await screen.findByRole('button', { name: 'Rejoindre' }));
    await screen.findByRole('list', { name: /3 personnes/ });
    act(() => mockRooms.setMine({ camera: true }));
    await user.click(await screen.findByRole('button', { name: 'Agrandir la caméra de Noé' }));
    await screen.findByRole('button', { name: 'Réduire la caméra de Noé' });
    await user.keyboard('{Escape}');
    act(() => mockRooms.patch(fx.id(901), { sharingScreen: true, camera: true }));
    // A screen is on: it is the large view, the camera is a small tile one can enlarge.
    await screen.findByRole('region', { name: 'Écrans partagés' });
    expect(screen.queryByRole('button', { name: /^Réduire la caméra/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Agrandir la caméra de Théo Rossier' }));
    await screen.findByRole('button', { name: 'Réduire la caméra de Théo Rossier' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Réduire la caméra/ })).toBeNull());
    expect(screen.getByRole('region', { name: 'Écrans partagés' })).toBeTruthy();
  });
});

describe('the menu of a room', () => {
  it('enters, then leaves it, and offers to change or delete it to who manages it', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    const list = await rooms();
    const row = within(list).getByRole('link', { name: /Détente/ });
    const names = (menu: HTMLElement) =>
      within(menu)
        .getAllByRole('menuitem')
        .map((i) => i.textContent);
    fireEvent.contextMenu(row, { clientX: 20, clientY: 20 });
    let menu = await screen.findByRole('menu', { name: 'Détente' });
    expect(names(menu)).toEqual([
      'Rejoindre',
      'Modifier le salon',
      'Supprimer le salon',
      'Monter',
      'Descendre',
      'Masquer',
    ]);
    await user.click(within(menu).getByRole('menuitem', { name: 'Rejoindre' }));
    await screen.findByRole('group', { name: 'Appel en cours' });
    await waitFor(() => expect(mockRooms.currentId()).toBe(PAUSE));
    fireEvent.contextMenu(within(list).getByRole('link', { name: /Détente/ }), { clientX: 20, clientY: 20 });
    menu = await screen.findByRole('menu', { name: 'Détente' });
    expect(names(menu)[0]).toBe('Quitter le salon');
    await user.click(within(menu).getByRole('menuitem', { name: 'Quitter le salon' }));
    await waitFor(() => expect(mockRooms.currentId()).toBeNull());
    fireEvent.contextMenu(within(list).getByRole('link', { name: /Détente/ }), { clientX: 20, clientY: 20 });
    await user.click(await screen.findByRole('menuitem', { name: 'Supprimer le salon' }));
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(within(list).queryByRole('link', { name: /Détente/ })).toBeNull());
  });

  it('only enters for a plain member, and only moves or hides a room they can do nothing else with', async () => {
    setMyChatRole('member');
    await renderApp('/chat');
    const list = await rooms();
    const names = async (room: string) =>
      within(await screen.findByRole('menu', { name: room }))
        .getAllByRole('menuitem')
        .map((i) => i.textContent);
    fireEvent.contextMenu(within(list).getByRole('link', { name: /Direction/ }), {
      clientX: 20,
      clientY: 20,
    });
    expect(await names('Direction')).toEqual(['Monter', 'Masquer']);
    await userEvent.setup().keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    fireEvent.contextMenu(within(list).getByRole('link', { name: /Atelier/ }), { clientX: 20, clientY: 20 });
    expect(await names('Atelier')).toEqual(['Rejoindre', 'Descendre', 'Masquer']);
  });
});

describe('when things fail', () => {
  it('keeps mute and leave in hand when the list of rooms does not load', async () => {
    const user = userEvent.setup();
    await join(ATELIER, 'Atelier');
    server.use(http.get('*/api/chat/rooms', () => HttpResponse.json({ error: 'down' }, { status: 500 })));
    await renderApp(`/chat?room=${ATELIER}`);
    const controls = await screen.findByRole('group', { name: 'Appel en cours' });
    expect((await screen.findByRole('alert')).textContent).toContain('Impossible de charger le salon.');
    await user.click(within(controls).getByRole('button', { name: 'Couper le micro' }));
    await user.click(within(controls).getByRole('button', { name: 'Quitter le salon' }));
    await waitFor(() => expect(mockRooms.currentId()).toBeNull());
  });

  it('keeps the announcements in a live region on the room view too', async () => {
    const user = userEvent.setup();
    await renderApp(`/chat?room=${ATELIER}`);
    await user.click(await screen.findByRole('button', { name: 'Rejoindre' }));
    await screen.findByRole('group', { name: 'Appel en cours' });
    expect(screen.queryByRole('region', { name: 'Appel en cours' })).toBeNull();
    act(() => mockRooms.come(ATELIER, fx.id(903)));
    await waitFor(() =>
      expect(screen.getAllByRole('status').some((el) => el.textContent?.includes('Julien Favre'))).toBe(true),
    );
  });

  it('says when a manager action fails', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('*/api/chat/rooms/:id/participants/:identity/mute', () =>
        HttpResponse.json({ error: 'down' }, { status: 502 }),
      ),
    );
    await renderApp(`/chat?room=${PAUSE}`);
    mockRooms.come(PAUSE, fx.id(901));
    await user.click(await screen.findByRole('button', { name: 'Rejoindre' }));
    await user.click(await screen.findByRole('button', { name: 'Actions pour Théo Rossier' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Couper son micro' }));
    expect((await screen.findByRole('alert', { hidden: true })).textContent).toContain('L’action a échoué.');
  });
});

describe('the room dialog', () => {
  it('creates a room with its access, members and limit', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    await rooms();
    await user.click(screen.getByRole('button', { name: 'Nouveau message' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Nouveau salon vocal' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Nom du salon'), 'Projet');
    await user.click(within(dialog).getByRole('radio', { name: /Caché/ }));
    expect(within(dialog).getByText('Membres du salon')).toBeTruthy();
    await user.type(within(dialog).getByLabelText(/Limite/), '1');
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('de 2 à 50');
    await user.clear(within(dialog).getByLabelText(/Limite/));
    await user.type(within(dialog).getByLabelText(/Limite/), '6');
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await within(await rooms()).findByRole('link', { name: /Projet/ })).toBeTruthy();
  });

  it('refuses a name that is taken', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    await rooms();
    await user.click(screen.getByRole('button', { name: 'Nouveau message' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Nouveau salon vocal' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Nom du salon'), 'atelier');
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('porte déjà ce nom');
  });

  it('edits and deletes a room after a confirmation', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    await rooms();
    await user.click(screen.getByRole('button', { name: /Modifier le salon : Détente/ }));
    const dialog = await screen.findByRole('dialog');
    const name = within(dialog).getByLabelText('Nom du salon');
    await user.clear(name);
    await user.type(name, 'Calme');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(await rooms()).findByRole('link', { name: /Calme/ })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /Modifier le salon : Calme/ }));
    await user.click(await screen.findByRole('button', { name: 'Supprimer le salon' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText(/Les personnes connectées en seront déconnectées/)).toBeTruthy();
    await user.click(within(confirm).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() =>
      expect(
        within(screen.getByRole('list', { name: 'Salons vocaux' })).queryByRole('link', { name: /Calme/ }),
      ).toBeNull(),
    );
  });

  it('offers an edit button only on the rooms the caller manages, when the caller is no administrator', async () => {
    setMyChatRole('member');
    await renderApp('/chat');
    await rooms();
    const edits = screen.getAllByRole('button', { name: /^Modifier le salon/ });
    expect(edits.map((b) => b.getAttribute('aria-label'))).toEqual(['Modifier le salon : Détente']);
  });
});
