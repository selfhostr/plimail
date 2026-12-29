// The left column's own order of folders and favorites (dragging and its preview, Alt + arrows), the
// nesting drawn by the name only, and the setting that drops the account colours from the column.
import { route } from '@plimail/client';
import { act, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api, type Folder } from '../app/api.ts';
import * as fx from '../mocks/fixtures.ts';
import { preferencePatches, resetPreferences } from '../mocks/handlers.ts';
import { server } from '../mocks/server.ts';
import { endFolderDrag, FOLDER_DRAG, startFolderDrag } from '../screens/mail/folderMove.ts';
import { renderApp } from '../test/renderApp.tsx';

const perso = fx.accounts[0]?.id as string;
const asso = fx.accounts[4]?.id as string;
const assoFolders = (fx.folders[asso] ?? []) as Folder[];
const persoFolders = (fx.folders[perso] ?? []) as Folder[];

beforeEach(() => {
  localStorage.clear();
  resetPreferences();
});
afterEach(() => {
  endFolderDrag();
  localStorage.clear();
});

const nav = () => screen.getByRole('navigation', { name: 'Boîtes aux lettres' });
const lastPatch = (key: string) => [...preferencePatches].reverse().find((p) => key in p)?.[key];
// The first account is open by default and its folders arrive when they arrive: a path like INBOX is in its list too,
// so a row is looked up inside the account's own block, or the test would act on the other account's row whenever
// that list is loaded first (a busy machine).
const row = (path: string, accountId = asso) => {
  const block = nav().querySelector(`[data-account-row="${accountId}"]`);
  if (!block) throw new Error(`no account ${accountId}`);
  const el = [...block.querySelectorAll<HTMLElement>('[data-folder-drop]')].find(
    (r) => r.getAttribute('data-folder-drop') === path,
  );
  if (!el) throw new Error(`no row ${path}`);
  return el;
};
/** The order in which the column shows the folders named, by the start of their link's text. */
const previews = () => [...nav().querySelectorAll<HTMLElement>('[data-drop-preview]')];
const linkNames = (names: string[]) =>
  within(nav())
    .getAllByRole('link')
    .map((a) => names.find((x) => (a.textContent ?? '').startsWith(x)))
    .filter((n) => n !== undefined);

/** A drag event at `y` pixels from the top of a 30 px row (jsdom lays nothing out). */
function dragAt(type: 'dragOver' | 'drop', el: HTMLElement, y: number) {
  el.getBoundingClientRect = () =>
    ({ top: 0, bottom: 30, height: 30, left: 0, right: 200, width: 200 }) as DOMRect;
  const ev = createEvent[type](el, {
    dataTransfer: { types: [FOLDER_DRAG], dropEffect: 'none', getData: () => '' },
  });
  // jsdom has no DragEvent: the pointer's place is added by hand.
  Object.defineProperty(ev, 'clientX', { value: 0 });
  Object.defineProperty(ev, 'clientY', { value: y });
  fireEvent(el, ev);
}

function drag(accountId: string, list: Folder[], path: string) {
  const folder = list.find((f) => f.path === path);
  if (!folder) throw new Error(`no folder ${path}`);
  act(() => startFolderDrag({ accountId, folder, list }));
}

function noServerMove() {
  const moves: string[] = [];
  server.events.on('request:start', ({ request }) => {
    if (request.method !== 'GET' && request.url.includes('/folders')) moves.push(request.url);
  });
  return moves;
}

describe('folder order in the left column', () => {
  it('drops a folder in the gap above a sibling: the order changes in the column only', async () => {
    const moves = noServerMove();
    await renderApp(`/mail/${asso}/INBOX`);
    await within(nav()).findByRole('link', { name: /^Rénovation/ });
    drag(asso, assoFolders, 'Projets/Rénovation');
    const target = row('Projets/Copropriété');
    dragAt('dragOver', target, 3);
    expect(target.getAttribute('data-drop-zone')).toBe('before');
    dragAt('drop', target, 3);
    await waitFor(() =>
      expect(lastPatch('folderOrder')).toEqual({ [asso]: ['Projets/Rénovation', 'Projets/Copropriété'] }),
    );
    await waitFor(() =>
      expect(linkNames(['Copropriété', 'Rénovation'])).toEqual(['Rénovation', 'Copropriété']),
    );
    expect(moves).toEqual([]);
  });

  it('still moves a folder under the row when dropped in its middle', async () => {
    await renderApp(`/mail/${asso}/INBOX`);
    await within(nav()).findByRole('link', { name: /^Rénovation/ });
    drag(asso, assoFolders, 'Projets/Rénovation');
    const target = row('Projets/Copropriété');
    dragAt('dragOver', target, 15);
    expect(target.getAttribute('data-drop-zone')).toBe('into');
  });

  it('lets a special folder be placed among its siblings but never moved under another', async () => {
    await renderApp(`/mail/${asso}/INBOX`);
    await within(nav()).findByRole('link', { name: /^Rénovation/ });
    drag(asso, assoFolders, 'Sent');
    const inbox = row('INBOX');
    expect(inbox.hasAttribute('data-drop-refused')).toBe(false);
    dragAt('dragOver', inbox, 15);
    expect(inbox.getAttribute('data-drop-zone')).toBe('before');
    // Not a sibling: nowhere to go, as before.
    expect(row('Projets/Copropriété').hasAttribute('data-drop-refused')).toBe(true);
    dragAt('drop', inbox, 15);
    await waitFor(() =>
      expect(lastPatch('folderOrder')).toEqual({
        [asso]: ['Sent', 'INBOX', 'Drafts', 'Archive', 'Trash', 'Projets'],
      }),
    );
  });

  it('moves a folder down with Alt + arrow down and says where it went', async () => {
    const user = userEvent.setup();
    const moves = noServerMove();
    await renderApp(`/mail/${asso}/INBOX`);
    const inbox = await within(nav()).findByRole('link', { name: /^Réception/ });
    inbox.focus();
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
    await waitFor(() =>
      expect(lastPatch('folderOrder')).toEqual({
        [asso]: ['Sent', 'INBOX', 'Drafts', 'Archive', 'Trash', 'Projets'],
      }),
    );
    expect(await within(nav()).findByText('« Réception » en position 2 sur 6.')).toBeTruthy();
    // The row moved in the page: the focus stays on it.
    await waitFor(() => expect(document.activeElement).toBe(inbox));
    expect(moves).toEqual([]);
  });

  it('has no "Monter" nor "Descendre" in the folder menu', async () => {
    await renderApp(`/mail/${asso}/INBOX`);
    fireEvent.contextMenu(await within(nav()).findByRole('link', { name: /^Copropriété/ }));
    await screen.findByRole('menu');
    expect(screen.queryByRole('menuitem', { name: 'Monter' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Descendre' })).toBeNull();
  });

  it('shows the order saved in the preferences', async () => {
    server.use(
      http.get('*/api/auth/preferences', () =>
        HttpResponse.json({ ...fx.preferences, folderOrder: { [perso]: ['Trash', 'Archive'] } }),
      ),
    );
    await renderApp(`/mail/${perso}/INBOX`);
    await within(nav()).findByRole('link', { name: /^Corbeille/ });
    expect(linkNames(['Corbeille', 'Archives', 'Réception', 'Envoyés'])).toEqual([
      'Corbeille',
      'Archives',
      'Réception',
      'Envoyés',
    ]);
  });

  it('steps in the whole row of a subfolder, icon and name together', async () => {
    await renderApp(`/mail/${asso}/INBOX`);
    await within(nav()).findByRole('link', { name: /^Banque/ });
    // The row steps in by its own padding (28 px a level), so its background keeps the full width; nothing inside it is indented on its own.
    for (const path of ['Archive', 'Archive/2025', 'Archive/2025/Banque', 'Projets', 'Projets/Rénovation'])
      expect(row(path).querySelector('[style*="padding-left"], [style*="margin-left"]')).toBeNull();
    expect(row('Archive').dataset.indent).toBeUndefined();
    expect(row('Archive/2025').dataset.indent).toBe('1');
    expect(row('Archive/2025').style.paddingLeft).toBe('28px');
    expect(row('Archive/2025/Banque').dataset.indent).toBe('2');
    expect(row('Archive/2025/Banque').style.paddingLeft).toBe('56px');
    // The unselectable Projets and its subfolders step in the same way.
    expect(row('Projets').dataset.indent).toBeUndefined();
    expect(row('Projets/Rénovation').dataset.indent).toBe('1');
  });
});

describe('favorites', () => {
  const favorites = [`${perso}:INBOX`, `${asso}:INBOX`];
  const withFavorites = () =>
    server.use(
      http.get('*/api/auth/preferences', () =>
        HttpResponse.json({ ...fx.preferences, favoriteFolders: favorites }),
      ),
    );
  const section = () => within(nav()).getByRole('region', { name: 'Favoris' });

  it('takes a folder dropped on a favorite at that place', async () => {
    withFavorites();
    await renderApp('/mail');
    const rows = await waitFor(() => {
      const found = within(section()).getAllByRole('link', { name: /^Réception/ });
      if (found.length < 2) throw new Error('not loaded');
      return found;
    });
    drag(perso, persoFolders, 'Archive');
    const second = rows[1]?.closest('[draggable]') as HTMLElement;
    dragAt('dragOver', second, 3);
    dragAt('drop', second, 3);
    await waitFor(() =>
      expect(lastPatch('favoriteFolders')).toEqual([`${perso}:INBOX`, `${perso}:Archive`, `${asso}:INBOX`]),
    );
  });

  it('moves a favorite with Alt + arrow down, says where, and its menu has no "Descendre"', async () => {
    withFavorites();
    const user = userEvent.setup();
    await renderApp('/mail');
    const first = await waitFor(() => {
      const found = within(section()).getAllByRole('link', { name: /^Réception/ });
      if (found.length < 2) throw new Error('not loaded');
      return found[0] as HTMLElement;
    });
    fireEvent.contextMenu(first);
    await screen.findByRole('menu');
    expect(screen.queryByRole('menuitem', { name: 'Descendre' })).toBeNull();
    await user.keyboard('{Escape}');
    first.focus();
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
    await waitFor(() => expect(lastPatch('favoriteFolders')).toEqual([`${asso}:INBOX`, `${perso}:INBOX`]));
    expect(await within(section()).findByText('« Réception » en position 2 sur 2.')).toBeTruthy();
  });

  it('opens a row where a favorite held over another would land', async () => {
    withFavorites();
    await renderApp('/mail');
    const rows = await waitFor(() => {
      const found = within(section()).getAllByRole('link', { name: /^Réception/ });
      if (found.length < 2) throw new Error('not loaded');
      return found;
    });
    drag(perso, persoFolders, 'Archive');
    dragAt('dragOver', rows[1]?.closest('[draggable]') as HTMLElement, 3);
    const shown = previews();
    expect(shown).toHaveLength(1);
    expect(shown[0]?.textContent).toContain('Archives');
    expect(shown[0]?.nextElementSibling).toBe(rows[1]?.closest('[draggable]'));
    act(() => endFolderDrag());
    expect(previews()).toHaveLength(0);
  });
});

describe('the preview of a dragged folder', () => {
  const copro = 'Projets/Copropriété';
  const reno = 'Projets/Rénovation';
  const start = async () => {
    await renderApp(`/mail/${asso}/INBOX`);
    await within(nav()).findByRole('link', { name: /^Rénovation/ });
    drag(asso, assoFolders, reno);
  };

  it('opens above the row in its top third, at the level of its siblings, and lights nothing', async () => {
    await start();
    dragAt('dragOver', row(copro), 3);
    const [shown] = previews();
    expect(previews()).toHaveLength(1);
    expect(shown?.textContent).toBe('Rénovation');
    expect(shown?.getAttribute('data-indent')).toBe('1');
    expect(shown?.nextElementSibling).toBe(row(copro));
    expect(nav().querySelectorAll('[data-drop-zone="into"]')).toHaveLength(0);
    expect(row(reno).className).toMatch(/dragSource/);
  });

  it('opens one level deeper, under the folder that would take it', async () => {
    await start();
    dragAt('dragOver', row(copro), 15);
    const [shown] = previews();
    expect(shown?.getAttribute('data-indent')).toBe('2');
    expect(shown?.previousElementSibling).toBe(row(copro));
    expect(row(copro).getAttribute('data-drop-zone')).toBe('into');
  });

  it('does not change place under a pointer that did not move', async () => {
    await start();
    dragAt('dragOver', row(copro), 15);
    // The same point, another row come under it: what is shown stays, and the drop does what is shown.
    dragAt('dragOver', row('INBOX'), 15);
    expect(previews()[0]?.previousElementSibling).toBe(row(copro));
  });

  it('closes on a place that takes nothing, and when the pointer leaves the column', async () => {
    await start();
    dragAt('dragOver', row(copro), 15);
    dragAt('dragOver', row(reno), 3);
    expect(previews()).toHaveLength(0);
    dragAt('dragOver', row(copro), 25);
    dragAt('dragOver', row(copro), 15);
    expect(previews()).toHaveLength(1);
    fireEvent.dragLeave(nav(), { relatedTarget: document.body });
    expect(previews()).toHaveLength(0);
  });
});

describe('account colours in the left column', () => {
  // The message list is virtual: it draws rows only for a height jsdom does not have.
  const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 900 });
    Element.prototype.scrollTo ??= () => {};
  });
  afterAll(() => {
    if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
  });

  it('shows a dot before each mailbox by default', async () => {
    await renderApp('/mail');
    await within(nav()).findByRole('button', { name: /^Perso/ });
    expect(nav().querySelectorAll('[data-account-dot]').length).toBe(fx.accounts.length);
  });

  it('drops the dots from the column when the setting is off, and the list keeps its own', async () => {
    await api.call(route('auth.patchPreferences'), { body: { sidebarAccountColors: false } });
    await renderApp('/mail');
    await within(nav()).findByRole('button', { name: /^Perso/ });
    expect(nav().querySelectorAll('[data-account-dot]').length).toBe(0);
    const list = await screen.findByRole('region', { name: 'Liste des mails' });
    await within(list).findAllByRole('link', { name: /Perso|selfhostr|Gmail/ });
    expect(list.querySelector('[data-account-mark] [data-account-dot]')).not.toBeNull();
  });
});
