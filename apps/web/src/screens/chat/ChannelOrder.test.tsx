// The Messagerie column's own order of teams and voice rooms: Alt + arrows, dragging, the room's menu, what a new or
// a deleted channel does, and the way back when the server refuses.
import { act, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { preferencePatches, resetPreferences } from '../../mocks/handlers.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';

const SUPPORT = fx.id(7101);
const GENERAL = fx.id(7102);

beforeEach(() => {
  localStorage.clear();
  resetPreferences();
});

const names = (list: HTMLElement) =>
  within(list)
    .getAllByRole('link')
    .map((a) => (a.textContent ?? '').replace(/\d+.*$/, '').trim());
const teams = () => screen.getByRole('list', { name: 'Salons' });
const lastPatch = () => [...preferencePatches].reverse().find((p) => 'chatOrder' in p)?.chatOrder;
const withOrder = (chatOrder: unknown) =>
  server.use(http.get('*/api/auth/preferences', () => HttpResponse.json({ ...fx.preferences, chatOrder })));

describe('the order of the teams', () => {
  it('keeps the default order until the user arranges it', async () => {
    await renderApp('/chat');
    await within(await screen.findByRole('list', { name: 'Salons' })).findByRole('link', { name: /général/ });
    expect(names(teams())).toEqual(['général', 'support']);
  });

  it('moves a team with Alt + arrow, keeps it moved and keeps the focus on it', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    const link = await within(await screen.findByRole('list', { name: 'Salons' })).findByRole('link', {
      name: /général/,
    });
    link.focus();
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
    await waitFor(() => expect(names(teams())).toEqual(['support', 'général']));
    expect(lastPatch()).toEqual({ teams: [SUPPORT, GENERAL], rooms: [] });
    await waitFor(() =>
      expect(document.activeElement).toBe(within(teams()).getByRole('link', { name: /général/ })),
    );
  });

  it('shows the order saved in the preferences, a team never arranged at the end', async () => {
    withOrder({ teams: [SUPPORT] });
    await renderApp('/chat');
    await within(await screen.findByRole('list', { name: 'Salons' })).findByRole('link', { name: /général/ });
    expect(names(teams())).toEqual(['support', 'général']);
  });

  it('forgets a team that is gone, without an error', async () => {
    withOrder({ teams: ['00000000-0000-4000-8000-00000000dead', GENERAL, SUPPORT] });
    await renderApp('/chat');
    await within(await screen.findByRole('list', { name: 'Salons' })).findByRole('link', { name: /support/ });
    expect(names(teams())).toEqual(['général', 'support']);
  });

  it('drops a team in the gap under another one', async () => {
    await renderApp('/chat');
    const first = (
      await within(await screen.findByRole('list', { name: 'Salons' })).findByRole('link', {
        name: /général/,
      })
    ).closest('li') as HTMLElement;
    const second = within(teams())
      .getByRole('link', { name: /support/ })
      .closest('li') as HTMLElement;
    const type = 'application/x-plimail-chat-teams';
    const dt = { types: [type], effectAllowed: 'none', setData: () => {}, getData: () => GENERAL };
    act(() => {
      fireEvent(first, createEvent.dragStart(first, { dataTransfer: dt }));
    });
    second.getBoundingClientRect = () =>
      ({ top: 0, bottom: 30, height: 30, left: 0, right: 200, width: 200 }) as DOMRect;
    const over = createEvent.dragOver(second, { dataTransfer: dt });
    Object.defineProperty(over, 'clientY', { value: 25 });
    fireEvent(second, over);
    expect(second.getAttribute('data-drop')).toBe('after');
    fireEvent(second, createEvent.drop(second, { dataTransfer: dt }));
    await waitFor(() => expect(names(teams())).toEqual(['support', 'général']));
    expect(lastPatch()).toEqual({ teams: [SUPPORT, GENERAL], rooms: [] });
  });

  it('goes back when the server refuses the new order', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    const link = await within(await screen.findByRole('list', { name: 'Salons' })).findByRole('link', {
      name: /général/,
    });
    server.use(
      http.patch('*/api/auth/preferences', () => HttpResponse.json({ error: 'no' }, { status: 500 })),
    );
    link.focus();
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
    await waitFor(() => expect(names(teams())).toEqual(['général', 'support']));
  });

  it('does not move anything while a search filters the list', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    await within(await screen.findByRole('list', { name: 'Salons' })).findByRole('link', { name: /général/ });
    await user.type(screen.getByRole('searchbox', { name: 'Rechercher' }), 'g');
    const li = within(teams())
      .getByRole('link', { name: /général/ })
      .closest('li') as HTMLElement;
    expect(li.getAttribute('draggable')).toBeNull();
  });
});

describe('the order of the voice rooms', () => {
  it('moves a room with "Descendre" in its menu, and offers no "Monter" on the first', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    const list = await screen.findByRole('list', { name: 'Salons vocaux' });
    await within(list).findByRole('link', { name: /Atelier/ });
    const before = names(list);
    fireEvent.contextMenu(within(list).getByRole('link', { name: new RegExp(`^${before[0]}`) }), {
      clientX: 20,
      clientY: 20,
    });
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: 'Monter' })).toBeNull();
    await user.click(within(menu).getByRole('menuitem', { name: 'Descendre' }));
    await waitFor(() => expect(names(list)[1]).toBe(before[0]));
    expect((lastPatch() as { rooms: string[] }).rooms).toHaveLength(before.length);
  });
});
