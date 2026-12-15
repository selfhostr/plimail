// Selection and bulk actions, undo, moves (menu and drag and drop), folders, the whole thread, remote
// images, previews, the original, unsubscribe, snooze and scheduled sends, against the MSW mailbox.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { accounts, id } from '../../mocks/fixtures.ts';
import * as mail from '../../mocks/mailFixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { resetFaviconCache } from './Favicon.tsx';
import { flushHeld } from './undo.ts';

const thread = id(7001);
const bank = id(7101);
const poste = id(7102);
const recraft = id(7103);
const perso = accounts[0]?.id as string;
const selfhostr = accounts[1]?.id as string;

/** Every request the app sends, as "METHOD /path", and the JSON bodies of the writes. */
let calls: string[] = [];
let bodies: { call: string; body: unknown }[] = [];

const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 900 });
  Element.prototype.scrollTo ??= () => {};
});
afterAll(() => {
  if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 30, 12, 0)); // Monday 30 November 2026, noon
  calls = [];
  bodies = [];
  server.events.on('request:start', async ({ request }) => {
    const call = `${request.method} ${new URL(request.url).pathname}`;
    calls.push(call);
    if (request.method !== 'GET') {
      const text = await request.clone().text();
      bodies.push({ call, body: text ? JSON.parse(text) : null });
    }
  });
});
afterEach(() => {
  server.events.removeAllListeners();
  resetFaviconCache();
  vi.useRealTimers();
});

function list() {
  return screen.getByRole('region', { name: 'Liste des mails' });
}

function reading() {
  return screen.getByRole('region', { name: 'Lecture' });
}

function nav() {
  return screen.getByRole('navigation', { name: 'Boîtes aux lettres' });
}

function link(name: RegExp) {
  return within(list()).findByRole('link', { name });
}

function send() {
  act(() => flushHeld());
}

function bodyOf(call: string): unknown {
  return bodies.find((b) => b.call === call)?.body;
}

const bankRow = /^Banque Raiffeisen, Calendrier de l'Avent/;
const posteRow = /^La Poste,/;
const recraftRow = /^Recraft,/;

describe('selection and bulk actions', () => {
  it('picks with Ctrl click, Shift click and x, and clears with Escape', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    await user.keyboard('{Control>}');
    await user.click(await link(bankRow));
    await user.keyboard('{/Control}');
    expect(within(list()).getByRole('toolbar', { name: 'Actions sur la sélection' })).toBeTruthy();
    expect(within(list()).getByText('1 sélectionné')).toBeTruthy();
    await user.keyboard('{Shift>}');
    await user.click(await link(recraftRow));
    await user.keyboard('{/Shift}');
    expect(within(list()).getByText('3 sélectionnés')).toBeTruthy();
    expect((await link(posteRow)).getAttribute('aria-label')).toMatch(/sélectionné$/);
    // Ctrl click did not open anything.
    expect(within(reading()).getByText('Aucun mail ouvert')).toBeTruthy();

    await user.keyboard('{Escape}');
    expect(within(list()).queryByRole('toolbar')).toBeNull();

    await user.keyboard('j');
    await user.keyboard('x');
    expect(within(list()).getByText('1 sélectionné')).toBeTruthy();
    await user.click(within(list()).getByRole('button', { name: 'Tout désélectionner' }));
    expect(within(list()).getByRole('searchbox', { name: 'Rechercher' })).toBeTruthy();
  });

  it('archives the selection, holds it for the undo bar, and Annuler brings it back unsent', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    await user.click(
      within((await link(bankRow)).closest('[data-row]') as HTMLElement).getByRole('button', {
        name: /^Sélectionner/,
      }),
    );
    await user.click(
      within((await link(posteRow)).closest('[data-row]') as HTMLElement).getByRole('button', {
        name: /^Sélectionner/,
      }),
    );
    await user.click(within(list()).getByRole('button', { name: 'Archiver la sélection' }));
    await waitFor(() => expect(within(list()).queryByRole('link', { name: bankRow })).toBeNull());
    expect(within(list()).queryByRole('link', { name: posteRow })).toBeNull();
    expect(await screen.findByText('2 mails archivés.')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(await link(bankRow)).toBeTruthy();
    expect(await link(posteRow)).toBeTruthy();
    send();
    expect(calls).not.toContain('POST /api/mail/messages/bulk-archive');
  });

  it('sends the held archive in one request once the bar lets it go', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    await user.keyboard('{Control>}');
    await user.click(await link(bankRow));
    await user.click(await link(posteRow));
    await user.keyboard('{/Control}');
    await user.keyboard('e');
    send();
    await waitFor(() => expect(calls).toContain('POST /api/mail/messages/bulk-archive'));
    expect(bodyOf('POST /api/mail/messages/bulk-archive')).toEqual({ ids: [bank, poste] });
    expect(mail.findMail(bank)).toBeUndefined();
  });

  describe('a conversation row', () => {
    const G3 = '<g3@selfhostr.test>';
    const g3Row = /shadow run G3/;
    /** A list asked for after `call`: the conversation had its chance to come back. */
    const listedAfter = (call: string) =>
      waitFor(() => expect(calls.slice(calls.indexOf(call)).includes('GET /api/mail/messages')).toBe(true));
    const folderOf = (n: number) => {
      const m = mail.findMail(id(n));
      return m ? mail.folderOf(m) : undefined;
    };

    it('archives every mail of it in the folder, found by its thread and folder, and only those', async () => {
      await renderApp('/mail');
      const user = userEvent.setup();
      const row = await link(/^Mathieu, moi, Re: shadow run G3/);
      await user.click(
        within(row.closest('[data-row]') as HTMLElement).getByRole('button', { name: /^Sélectionner/ }),
      );
      await user.click(within(list()).getByRole('button', { name: 'Archiver la sélection' }));
      await waitFor(() => expect(within(list()).queryByRole('link', { name: g3Row })).toBeNull());
      send();
      await waitFor(() => expect(calls).toContain('POST /api/mail/threads/archive'));
      expect(bodyOf('POST /api/mail/threads/archive')).toEqual({
        threads: [{ threadId: G3, folder: 'INBOX' }],
      });
      expect(calls).not.toContain('POST /api/mail/messages/bulk-archive');
      // Both mails of the inbox, not the reply in Sent.
      expect([folderOf(7001), folderOf(7003), folderOf(7002)]).toEqual(['Archive', 'Archive', 'Sent']);
      await listedAfter('POST /api/mail/threads/archive');
      expect(within(list()).queryByRole('link', { name: g3Row })).toBeNull();
    });

    it('moves every mail of it to the folder picked, never for good, found by its thread and folder', async () => {
      await renderApp('/mail');
      const user = userEvent.setup();
      const row = await link(/^Mathieu, moi, Re: shadow run G3/);
      await user.click(
        within(row.closest('[data-row]') as HTMLElement).getByRole('button', { name: /^Sélectionner/ }),
      );
      await user.click(within(list()).getByRole('button', { name: 'Déplacer vers un dossier' }));
      const menu = await screen.findByRole('menu', { name: 'Dossiers' });
      const group = await within(menu).findByRole('group', { name: 'selfhostr' });
      await user.click(within(group).getByRole('menuitem', { name: /Archive/ }));
      await waitFor(() => expect(within(list()).queryByRole('link', { name: g3Row })).toBeNull());
      send();
      await waitFor(() => expect(calls).toContain('POST /api/mail/threads/move'));
      expect(bodyOf('POST /api/mail/threads/move')).toEqual({
        threads: [{ threadId: G3, folder: 'INBOX' }],
        folder: 'Archive',
      });
      expect(calls).not.toContain('POST /api/mail/messages/bulk-move');
      expect([folderOf(7001), folderOf(7003), folderOf(7002)]).toEqual(['Archive', 'Archive', 'Sent']);
    });

    it('goes whole to the trash, never for good, and Annuler first brings it back unsent', async () => {
      await renderApp(`/mail/${selfhostr}/INBOX?m=${thread}`);
      const user = userEvent.setup();
      await user.click(await within(reading()).findByRole('button', { name: 'Supprimer' }));
      await waitFor(() => expect(within(list()).queryByRole('link', { name: g3Row })).toBeNull());
      await user.click(await screen.findByRole('button', { name: 'Annuler' }));
      expect(await link(g3Row)).toBeTruthy();
      send();
      expect(calls).not.toContain('POST /api/mail/threads/trash');

      await user.click(await link(g3Row));
      await user.click(await within(reading()).findByRole('button', { name: 'Supprimer' }));
      send();
      await waitFor(() => expect(calls).toContain('POST /api/mail/threads/trash'));
      expect(bodyOf('POST /api/mail/threads/trash')).toEqual({
        threads: [{ threadId: G3, folder: 'INBOX', accountId: selfhostr }],
      });
      expect(calls.some((c) => c.startsWith('DELETE') || c.endsWith('/bulk-delete'))).toBe(false);
      expect([folderOf(7001), folderOf(7003), folderOf(7002)]).toEqual(['Trash', 'Trash', 'Sent']);
      await listedAfter('POST /api/mail/threads/trash');
      expect(within(list()).queryByRole('link', { name: g3Row })).toBeNull();
    });
  });

  it('takes a held delete back with Ctrl+Z', async () => {
    await renderApp(`/mail?m=${bank}`);
    const user = userEvent.setup();
    await user.click(await within(reading()).findByRole('button', { name: 'Supprimer' }));
    expect(await screen.findByText('Mail mis à la corbeille.')).toBeTruthy();
    await user.keyboard('{Control>}z{/Control}');
    expect(await link(bankRow)).toBeTruthy();
    send();
    expect(calls.some((c) => c.startsWith('DELETE'))).toBe(false);
  });

  it('marks the selection read in one request, and Annuler puts each back as it was', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    await user.keyboard('{Control>}');
    await user.click(await link(bankRow));
    await user.click(await link(recraftRow));
    await user.keyboard('{/Control}');
    // One of the two is unread: the bar marks them read.
    await user.click(within(list()).getByRole('button', { name: 'Marquer comme lus' }));
    await waitFor(() => expect(calls).toContain('POST /api/mail/messages/bulk-read'));
    expect(bodyOf('POST /api/mail/messages/bulk-read')).toEqual({ ids: [bank, recraft], read: true });
    expect(await screen.findByText('2 mails marqués comme lus.')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    // The bank message was unread, Recraft was read: only the bank goes back to unread.
    await waitFor(() => expect(calls).toContain(`PATCH /api/mail/messages/${bank}/read`));
    expect(calls).not.toContain(`PATCH /api/mail/messages/${recraft}/read`);
    await waitFor(async () =>
      expect((await link(bankRow)).closest('[data-row]')?.hasAttribute('data-unread')).toBe(true),
    );
  });

  it('puts back only what the server did not delete, and says why', async () => {
    server.use(
      http.post('*/api/mail/messages/bulk-delete', async ({ request }) => {
        const { ids } = (await request.json()) as { ids: string[] };
        mail.removeMail(ids[0] as string);
        return HttpResponse.json({
          ok: true,
          deleted: [ids[0]],
          failed: [{ id: ids[1], reason: 'changed' }],
        });
      }),
    );
    await renderApp('/mail');
    const user = userEvent.setup();
    await user.keyboard('{Control>}');
    await user.click(await link(bankRow));
    await user.click(await link(posteRow));
    await user.keyboard('{/Control}');
    await user.click(within(list()).getByRole('button', { name: 'Supprimer la sélection' }));
    send();
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      "Ce mail a changé sur le serveur et n'a pas été supprimé. La liste a été rechargée.",
    );
    expect(await link(posteRow)).toBeTruthy();
    await waitFor(() => expect(within(list()).queryByRole('link', { name: bankRow })).toBeNull());
  });

  it('asks before deleting for good when part of the selection is in the trash', async () => {
    server.use(
      http.get('*/api/mail/messages', () => {
        const page = mail.threadedList(new Date(), {});
        return HttpResponse.json({
          ...page,
          messages: page.messages.map((m) => (m.id === bank ? { ...m, folder: 'Trash' } : m)),
        });
      }),
    );
    await renderApp('/mail');
    const user = userEvent.setup();
    await user.keyboard('{Control>}');
    await user.click(await link(bankRow));
    await user.click(await link(posteRow));
    await user.keyboard('{/Control}');
    await user.click(within(list()).getByRole('button', { name: 'Supprimer la sélection' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Supprimer définitivement 2 mails ?' });
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(calls.some((c) => c.includes('bulk-delete'))).toBe(false);
    expect(await link(bankRow)).toBeTruthy();
  });

  it('moves the selection to a folder picked from the menu', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    await user.keyboard('{Control>}');
    await user.click(await link(bankRow));
    await user.keyboard('{/Control}');
    await user.click(within(list()).getByRole('button', { name: 'Déplacer vers un dossier' }));
    const field = await screen.findByRole('searchbox', { name: 'Chercher un dossier' });
    const menu = screen.getByRole('menu', { name: 'Dossiers' });
    // Every account, its own first, then the left column's order; where the message is now is not offered.
    await waitFor(() => expect(within(menu).getAllByRole('group')).toHaveLength(accounts.length));
    expect(
      within(menu)
        .getAllByRole('group')
        .map((g) => g.querySelector('header')?.textContent),
    ).toEqual(['Perso', 'selfhostr', 'Gmail', 'Proton', 'Association', 'Factures']);
    const perso = within(menu).getByRole('group', { name: 'Perso' });
    expect(within(perso).queryByRole('menuitem', { name: 'Réception' })).toBeNull();
    expect(
      within(within(menu).getByRole('group', { name: 'Gmail' })).getByRole('menuitem', {
        name: 'Réception',
      }),
    ).toBeTruthy();
    // The filter works across the groups.
    await user.type(field, 'arch');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((m) => m.textContent),
    ).toEqual(Array(accounts.length).fill('Archives'));
    await user.click(
      within(within(menu).getByRole('group', { name: 'Perso' })).getByRole('menuitem', { name: 'Archives' }),
    );
    expect(await screen.findByText('Mail déplacé dans « Archives ».')).toBeTruthy();
    send();
    await waitFor(() => expect(calls).toContain('POST /api/mail/messages/bulk-move'));
    expect(bodyOf('POST /api/mail/messages/bulk-move')).toEqual({ ids: [bank], folder: 'Archive' });
  });

  it('moves a selection of two accounts to a folder of one of them: a move there, a copy from the other', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    await user.keyboard('{Control>}');
    await user.click(await link(bankRow));
    await user.click(await link(posteRow));
    await user.keyboard('{/Control}');
    const button = within(list()).getByRole('button', { name: 'Déplacer vers un dossier' });
    expect(button.hasAttribute('disabled')).toBe(false);
    await user.click(button);
    const menu = await screen.findByRole('menu', { name: 'Dossiers' });
    const target = await within(menu).findByRole('group', { name: 'Perso' });
    await user.click(within(target).getByRole('menuitem', { name: 'Archives' }));
    // La Poste is Gmail's: it goes across at once, the count then the result in one notice.
    expect(await screen.findByText('Mail déplacé vers Perso › Archives.')).toBeTruthy();
    expect(bodyOf('POST /api/mail/messages/bulk-move-to-account')).toEqual({
      ids: [poste],
      accountId: perso,
      folder: 'Archive',
    });
    expect(within(list()).queryByRole('link', { name: posteRow })).toBeNull();
    // The bank message is Perso's: an IMAP move, held for the undo bar as before.
    expect(calls).not.toContain('POST /api/mail/messages/bulk-move');
    send();
    await waitFor(() =>
      expect(bodyOf('POST /api/mail/messages/bulk-move')).toEqual({ ids: [bank], folder: 'Archive' }),
    );
  });

  it('puts back and names what did not move to the other account', async () => {
    server.use(
      http.post('/api/mail/messages/bulk-move-to-account', async ({ request }) => {
        const { ids } = (await request.json()) as { ids: string[] };
        return HttpResponse.json({
          ok: true,
          moved: [],
          failed: ids.map((id) => ({ id, reason: 'source_kept' })),
        });
      }),
    );
    await renderApp('/mail');
    const user = userEvent.setup();
    await user.click(
      within((await link(posteRow)).closest('[data-row]') as HTMLElement).getByRole('button', {
        name: /^Sélectionner/,
      }),
    );
    await user.click(within(list()).getByRole('button', { name: 'Déplacer vers un dossier' }));
    const menu = await screen.findByRole('menu', { name: 'Dossiers' });
    await user.click(
      within(await within(menu).findByRole('group', { name: 'Perso' })).getByRole('menuitem', {
        name: 'Archives',
      }),
    );
    expect(
      await screen.findByText(
        "1 mail est maintenant dans les deux comptes : la copie est arrivée, mais l'original n'a pas pu être retiré.",
      ),
    ).toBeTruthy();
    expect(await link(posteRow)).toBeTruthy();
  });
});

const images: Element[] = [];

describe('drag and drop', () => {
  function dataTransfer() {
    const data = new Map<string, string>();
    return {
      setDragImage: (el: Element) => images.push(el),
      clearData: () => data.clear(),
      setData: (k: string, v: string) => data.set(k, v),
      getData: (k: string) => data.get(k) ?? '',
      effectAllowed: 'all',
      dropEffect: 'none',
      types: [] as string[],
    };
  }

  it('moves a message dropped on a folder of its account, and one of another account across', async () => {
    await renderApp('/mail');
    const row = (await link(bankRow)).closest('[data-row]') as HTMLElement;
    const archive = await within(nav()).findByRole('link', { name: 'Archives' });
    const dt = dataTransfer();

    // Perso's folders are open; the bank message is Perso's.
    images.length = 0;
    dt.setData('text/uri-list', 'http://localhost/favicon.png');
    fireEvent.dragStart(row, { dataTransfer: dt });
    expect(dt.getData('text/uri-list')).toBe('');
    // The image is the whole row; a message that was not selected is selected first.
    expect(images).toHaveLength(1);
    expect(images[0]?.textContent).toBe(row.textContent);
    // At the row's size: the padding is inside the width, not added to it.
    expect((images[0] as HTMLElement).style.boxSizing).toBe('border-box');
    await waitFor(() => expect(row.hasAttribute('data-checked')).toBe(true));
    const target = archive.parentElement as HTMLElement;
    const over = fireEvent.dragOver(target, { dataTransfer: dt });
    expect(over).toBe(false); // accepted: the default was prevented
    fireEvent.drop(target, { dataTransfer: dt });
    fireEvent.dragEnd(row, { dataTransfer: dt });
    expect(await screen.findByText('Mail déplacé dans « Archives ».')).toBeTruthy();
    send();
    await waitFor(() =>
      expect(bodyOf('POST /api/mail/messages/bulk-move')).toEqual({ ids: [bank], folder: 'Archive' }),
    );

    // La Poste is Gmail's: Perso's Archives takes it too, as a move across accounts.
    const other = (await link(posteRow)).closest('[data-row]') as HTMLElement;
    fireEvent.dragStart(other, { dataTransfer: dt });
    expect(fireEvent.dragOver(target, { dataTransfer: dt })).toBe(false);
    fireEvent.drop(target, { dataTransfer: dt });
    fireEvent.dragEnd(other, { dataTransfer: dt });
    expect(await screen.findByText('Mail déplacé vers Perso › Archives.')).toBeTruthy();
    expect(bodyOf('POST /api/mail/messages/bulk-move-to-account')).toEqual({
      ids: [poste],
      accountId: perso,
      folder: 'Archive',
    });
    expect(calls.filter((c) => c === 'POST /api/mail/messages/bulk-move')).toHaveLength(1);
  });
});

describe('folders', () => {
  async function folderMenu(user: ReturnType<typeof userEvent.setup>, name: string) {
    await user.click(await within(nav()).findByRole('button', { name: `Actions du dossier ${name}` }));
    return screen.findByRole('menu');
  }

  it('creates a subfolder as parent/name, then opens it', async () => {
    const { router } = await renderApp('/mail');
    const user = userEvent.setup();
    const menu = await folderMenu(user, 'Archives');
    await user.click(within(menu).getByRole('menuitem', { name: 'Nouveau sous-dossier…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau dossier dans « Archives »' });
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    expect(within(dialog).getByRole('alert').textContent).toBe('Donnez un nom au dossier.');
    await user.type(within(dialog).getByRole('textbox', { name: 'Nom' }), '2026');
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(calls).toContain('POST /api/mail/folders'));
    expect(bodyOf('POST /api/mail/folders')).toEqual({
      accountId: perso,
      name: '2026',
      parentPath: 'Archive',
    });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/mail/${perso}/${encodeURIComponent('Archive/2026')}`),
    );
    expect(await within(nav()).findByRole('link', { name: '2026' })).toBeTruthy();
  });

  it('hides a folder from its menu and finds it again under "Dossiers masqués"', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    const menu = await folderMenu(user, 'Archives');
    await user.click(within(menu).getByRole('menuitem', { name: 'Masquer' }));
    await waitFor(() => expect(within(nav()).queryByRole('link', { name: 'Archives' })).toBeNull());
    await user.click(await within(nav()).findByRole('button', { name: 'Dossiers masqués (1)' }));
    expect(await within(nav()).findByRole('link', { name: 'Archives' })).toBeTruthy();
    const again = await folderMenu(user, 'Archives');
    await user.click(within(again).getByRole('menuitem', { name: 'Réafficher' }));
    await waitFor(() =>
      expect(within(nav()).queryByRole('button', { name: /^Dossiers masqués/ })).toBeNull(),
    );
    expect(await within(nav()).findByRole('link', { name: 'Archives' })).toBeTruthy();
  });

  it('creates a folder at the top of an account from its menu', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    await user.click(await within(nav()).findByRole('button', { name: 'Actions du compte Perso' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Nouveau dossier…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau dossier dans Perso' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Nom' }), 'Factures{Enter}');
    await waitFor(() =>
      expect(bodyOf('POST /api/mail/folders')).toEqual({
        accountId: perso,
        name: 'Factures',
        parentPath: null,
      }),
    );
  });

  it('renames and deletes a folder of its own, after asking', async () => {
    const user = userEvent.setup();
    await renderApp('/mail');
    let menu = await folderMenu(user, 'Archives');
    // Special folders cannot be renamed or deleted.
    expect(within(menu).queryByRole('menuitem', { name: 'Renommer' })).toBeNull();
    expect(within(menu).queryByRole('menuitem', { name: 'Déplacer vers…' })).toBeNull();
    await user.keyboard('{Escape}');

    await user.click(await within(nav()).findByRole('button', { name: 'Actions du compte Perso' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Nouveau dossier…' }));
    await user.type(await screen.findByRole('textbox', { name: 'Nom' }), 'Vieux{Enter}');
    await within(nav()).findByRole('link', { name: 'Vieux' });

    // Renamed in place: the name becomes a field in its row.
    menu = await folderMenu(user, 'Vieux');
    await user.click(within(menu).getByRole('menuitem', { name: 'Renommer' }));
    const field = await within(nav()).findByRole('textbox', { name: /^Nouveau nom de « Vieux »/ });
    await user.clear(field);
    await user.type(field, 'Ancien{Enter}');
    await waitFor(() =>
      expect(bodyOf('POST /api/mail/folders/rename')).toEqual({
        accountId: perso,
        oldPath: 'Vieux',
        newName: 'Ancien',
      }),
    );

    menu = await folderMenu(user, 'Ancien');
    await user.click(within(menu).getByRole('menuitem', { name: 'Supprimer le dossier…' }));
    let confirm = await screen.findByRole('alertdialog', { name: 'Supprimer le dossier « Ancien » ?' });
    await user.click(within(confirm).getByRole('button', { name: 'Annuler' }));
    expect(calls).not.toContain('POST /api/mail/folders/delete');

    menu = await folderMenu(user, 'Ancien');
    await user.click(within(menu).getByRole('menuitem', { name: 'Supprimer le dossier…' }));
    confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Supprimer le dossier' }));
    await waitFor(() =>
      expect(bodyOf('POST /api/mail/folders/delete')).toEqual({ accountId: perso, path: 'Ancien' }),
    );
    await waitFor(() => expect(within(nav()).queryByRole('link', { name: 'Ancien' })).toBeNull());
  });

  const asso = accounts[4]?.id as string;
  const assoInbox = `/mail/${asso}/INBOX`;

  it('gives every entry of a folder menu an icon, and the whole set to a folder of its own', async () => {
    await renderApp(assoInbox);
    const user = userEvent.setup();
    const menu = await folderMenu(user, 'Copropriété');
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual([
      'Nouveau sous-dossier…',
      'Renommer',
      'Déplacer vers…',
      'Monter',
      'Descendre',
      'Marquer tout comme lu',
      'Ajouter aux favoris',
      'Masquer',
      'Supprimer le dossier…',
    ]);
    for (const item of items) expect(item.querySelector('svg[data-menu-icon]')).not.toBeNull();
  });

  it('renames with F2 and cancels with Escape', async () => {
    await renderApp(assoInbox);
    const user = userEvent.setup();
    const folder = await within(nav()).findByRole('link', { name: 'Rénovation' });
    act(() => folder.focus());
    await user.keyboard('{F2}');
    const field = await within(nav()).findByRole('textbox', { name: /^Nouveau nom de « Rénovation »/ });
    expect(document.activeElement).toBe(field);
    await user.keyboard('{Escape}');
    expect(await within(nav()).findByRole('link', { name: 'Rénovation' })).toBeTruthy();
    expect(calls).not.toContain('POST /api/mail/folders/rename');
    // The menu key opens the same menu as a right click.
    act(() => within(nav()).getByRole('link', { name: 'Rénovation' }).focus());
    await user.keyboard('{Shift>}{F10}{/Shift}');
    expect(await screen.findByRole('menu', { name: 'Actions du dossier Rénovation' })).toBeTruthy();
  });

  it('moves a folder with "Déplacer vers…" and takes it back with "Annuler"', async () => {
    await renderApp(assoInbox);
    const user = userEvent.setup();
    const menu = await folderMenu(user, 'Rénovation');
    await user.click(within(menu).getByRole('menuitem', { name: 'Déplacer vers…' }));
    const picker = await screen.findByRole('menu', { name: 'Déplacer « Rénovation » vers' });
    // Neither where it is now, nor itself: the top of the account, Copropriété, and the special folders.
    expect(within(picker).queryByRole('menuitem', { name: 'Projets' })).toBeNull();
    expect(within(picker).queryByRole('menuitem', { name: 'Projets / Rénovation' })).toBeNull();
    await user.type(screen.getByRole('searchbox', { name: 'Filtrer les dossiers' }), 'racine');
    await user.click(within(picker).getByRole('menuitem', { name: 'Racine de Association' }));
    await waitFor(() =>
      expect(bodyOf('POST /api/mail/folders/move')).toEqual({
        accountId: asso,
        path: 'Projets/Rénovation',
        parentPath: null,
      }),
    );
    expect(await screen.findByText('« Rénovation » remonté à la racine.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    await waitFor(() =>
      expect(bodies.filter((b) => b.call === 'POST /api/mail/folders/move').map((b) => b.body)).toEqual([
        { accountId: asso, path: 'Projets/Rénovation', parentPath: null },
        { accountId: asso, path: 'Rénovation', parentPath: 'Projets' },
      ]),
    );
  });

  it('marks a whole folder read from its menu', async () => {
    await renderApp(assoInbox);
    const user = userEvent.setup();
    const menu = await folderMenu(user, 'Copropriété');
    await user.click(within(menu).getByRole('menuitem', { name: 'Marquer tout comme lu' }));
    await waitFor(() =>
      expect(bodyOf('POST /api/mail/mark-all-read')).toEqual({
        accountId: asso,
        folder: 'Projets/Copropriété',
      }),
    );
    expect(await screen.findByText('Tous les mails de « Copropriété » sont lus.')).toBeTruthy();
  });

  it('says how many mails and subfolders a delete takes before asking', async () => {
    await renderApp(assoInbox);
    const user = userEvent.setup();
    const menu = await folderMenu(user, 'Rénovation');
    await user.click(within(menu).getByRole('menuitem', { name: 'Supprimer le dossier…' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Supprimer le dossier « Rénovation » ?' });
    expect(
      within(confirm).getByText(/^« Rénovation » contient 48 mails\. Le dossier et ses mails/),
    ).toBeTruthy();
    await user.click(within(confirm).getByRole('button', { name: 'Annuler' }));
    expect(calls).not.toContain('POST /api/mail/folders/delete');
  });

  describe('dragging a folder', () => {
    function dataTransfer() {
      // As a browser starting a drag on a link: its URL is already there.
      const data = new Map<string, string>([['text/uri-list', 'http://localhost/mail/x']]);
      return {
        images: [] as Element[],
        setData: (k: string, v: string) => data.set(k, v),
        getData: (k: string) => data.get(k) ?? '',
        clearData: () => data.clear(),
        setDragImage(el: Element) {
          this.images.push(el);
        },
        effectAllowed: 'all',
        dropEffect: 'none',
        get types() {
          return [...data.keys()];
        },
      };
    }
    const row = (name: string | RegExp) =>
      within(nav()).getByRole('link', { name }).closest('[data-folder-drop]') as HTMLElement;

    it('makes it a subfolder of the folder it is dropped on, greying what would refuse it', async () => {
      await renderApp(assoInbox);
      await within(nav()).findByRole('link', { name: 'Rénovation' });
      const dt = dataTransfer();
      const inbox = (accountId: string) =>
        nav()
          .querySelector(`a[href="/mail/${accountId}/INBOX"]`)
          ?.closest('[data-folder-drop]') as HTMLElement;
      // Special folders are picked up too, to change their place in the column or star them; never to go
      // under another folder (shell/folderOrder.render.test.tsx).
      expect(inbox(asso).getAttribute('draggable')).toBe('true');
      fireEvent.dragStart(row(/^Copropriété/), { dataTransfer: dt });
      // Moved onto a folder, copied onto Favoris: Chrome drops nothing whose effect the source did not allow.
      expect(dt.effectAllowed).toBe('copyMove');
      // Its own preview (icon and name), not the link's: no URL travels with it.
      expect(dt.images).toHaveLength(1);
      expect(dt.images[0]?.getAttribute('data-drag-preview')).toBe('folder');
      expect(dt.images[0]?.textContent).toBe('Copropriété');
      expect(dt.types).not.toContain('text/uri-list');
      // Itself, another account's folders, and the folder it is already in are refused.
      await waitFor(() => expect(row(/^Copropriété/).hasAttribute('data-drop-refused')).toBe(true));
      expect(inbox(perso).hasAttribute('data-drop-refused')).toBe(true);
      expect(inbox(asso).hasAttribute('data-drop-refused')).toBe(false);
      expect(
        within(nav())
          .getByRole('button', { name: /^Projets/ })
          .closest('[data-folder-drop]'),
      ).toHaveProperty('dataset.dropRefused', 'true');
      const target = row('Rénovation');
      expect(fireEvent.dragOver(row(/^Copropriété/), { dataTransfer: dt })).toBe(true); // refused: no preventDefault
      expect(fireEvent.dragOver(target, { dataTransfer: dt })).toBe(false); // accepted
      fireEvent.drop(target, { dataTransfer: dt });
      fireEvent.dragEnd(row(/^Copropriété/), { dataTransfer: dt });
      await waitFor(() =>
        expect(bodyOf('POST /api/mail/folders/move')).toEqual({
          accountId: asso,
          path: 'Projets/Copropriété',
          parentPath: 'Projets/Rénovation',
        }),
      );
      expect(await screen.findByText('« Copropriété » déplacé dans « Rénovation ».')).toBeTruthy();
      await waitFor(() => expect(row('Rénovation').hasAttribute('data-drop-refused')).toBe(false));
    });

    it("dropped on its account's header, it goes back to the top; another account refuses it", async () => {
      await renderApp(assoInbox);
      await within(nav()).findByRole('link', { name: 'Rénovation' });
      const dt = dataTransfer();
      fireEvent.dragStart(row('Rénovation'), { dataTransfer: dt });
      const header = (name: string) =>
        within(nav())
          .getByRole('button', { name: new RegExp(`^${name}`) })
          .closest('[data-folder-drop=""]') as HTMLElement;
      expect(fireEvent.dragOver(header('Perso'), { dataTransfer: dt })).toBe(true);
      expect(header('Perso').hasAttribute('data-drop-refused')).toBe(true);
      expect(fireEvent.dragOver(header('Association'), { dataTransfer: dt })).toBe(false);
      fireEvent.drop(header('Association'), { dataTransfer: dt });
      fireEvent.dragEnd(row('Rénovation'), { dataTransfer: dt });
      await waitFor(() =>
        expect(bodyOf('POST /api/mail/folders/move')).toEqual({
          accountId: asso,
          path: 'Projets/Rénovation',
          parentPath: null,
        }),
      );
    });

    it('opens a folded folder after hovering it a moment', async () => {
      await renderApp(assoInbox);
      const fold = await within(nav()).findByRole('button', { name: 'Replier Projets' });
      act(() => fold.click());
      expect(within(nav()).queryByRole('link', { name: 'Rénovation' })).toBeNull();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      try {
        const dt = dataTransfer();
        dt.setData('application/x-plimail-messages', '{}');
        const projets = fold.closest('[data-folder-drop]') as HTMLElement;
        fireEvent.dragOver(projets, { dataTransfer: dt });
        act(() => vi.advanceTimersByTime(300));
        expect(within(nav()).queryByRole('link', { name: 'Rénovation' })).toBeNull();
        act(() => vi.advanceTimersByTime(400));
        expect(within(nav()).getByRole('link', { name: 'Rénovation' })).toBeTruthy();
      } finally {
        vi.useFakeTimers({ toFake: ['Date'] });
      }
    });
  });

  it('empties the trash only after asking', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    const menu = await folderMenu(user, 'Corbeille');
    await user.click(within(menu).getByRole('menuitem', { name: 'Vider « Corbeille »…' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Vider « Corbeille » ?' });
    expect(within(confirm).getByText(/Les 45 mails de ce dossier seront effacés/)).toBeTruthy();
    await user.click(within(confirm).getByRole('button', { name: 'Vider' }));
    await waitFor(() =>
      expect(bodyOf('POST /api/mail/folders/empty')).toEqual({ accountId: perso, path: 'Trash' }),
    );
    expect(await screen.findByText('« Corbeille » est en train d’être vidé.')).toBeTruthy();
  });
});

describe('reading', () => {
  it('shows the rest of the thread folded under the open message, and opens one in place', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    await user.click(await link(/^Mathieu, moi, Re: shadow run G3/));
    const others = await within(reading()).findByRole('region', {
      name: '2 mails plus anciens de la conversation',
    });
    const folded = within(others).getAllByRole('button', { expanded: false });
    expect(folded.map((b) => b.textContent)).toEqual([
      'MMoiJe regarde ce matin.08:15',
      'MMathieuVoici la PR du shadow run pour G3.Hier',
    ]);
    expect(within(reading()).getAllByTitle('Contenu du mail')).toHaveLength(1);
    await user.click(folded[1] as HTMLElement);
    await waitFor(() => expect(within(reading()).getAllByTitle('Contenu du mail')).toHaveLength(2));
    expect(within(reading()).getAllByTitle('Contenu du mail')[1]?.getAttribute('src')).toBe(
      `/api/mail/messages/${id(7003)}/render?theme=dark`,
    );
    await user.click(within(others).getByRole('button', { expanded: true }));
    expect(within(reading()).getAllByTitle('Contenu du mail')).toHaveLength(1);
  });

  it('a conversation of four mails: its timeline newest first, the newest in a card, the unread one open', async () => {
    const newest = id(7974);
    await renderApp(`/mail/${selfhostr}/Exemples?m=${newest}`);
    const user = userEvent.setup();
    const row = await link(
      /^Claire, moi, Marc, Re: Réservation de la salle polyvalente, 14 janvier, Conversation de 4 mails/,
    );
    expect(row).toBeTruthy();

    // No strip of one chip per mail: the other mails are the folded rows under the open one.
    await within(reading()).findByRole('region', { name: '3 mails plus anciens de la conversation' });
    expect(within(reading()).queryByRole('navigation')).toBeNull();
    expect(within(reading()).queryByText(/Cette conversation contient/)).toBeNull();

    // The newest mail's files under its own body; the older ones behind the separator.
    expect(
      within(reading()).getByRole('link', { name: 'Enregistrer contrat-location-signe.pdf' }),
    ).toBeTruthy();
    const older = within(reading()).getByRole('region', { name: '3 mails plus anciens de la conversation' });
    // Marc's mail was unread: open from the start, and read now.
    await waitFor(() => expect(within(reading()).getAllByTitle('Contenu du mail')).toHaveLength(2));
    expect(within(older).getByTitle('Contenu du mail').getAttribute('src')).toBe(
      `/api/mail/messages/${id(7973)}/render?theme=dark`,
    );
    await waitFor(() => expect(calls).toContain(`PATCH /api/mail/messages/${id(7973)}/read`));
    for (const folded of [/Oui, elle est libre/, /La salle polyvalente est-elle/])
      expect(within(older).getByRole('button', { name: folded }).getAttribute('aria-expanded')).toBe('false');

    // The oldest: it opens in place, with its file.
    await user.click(within(older).getByRole('button', { name: /La salle polyvalente est-elle/ }));
    await waitFor(() => expect(within(reading()).getAllByTitle('Contenu du mail')).toHaveLength(3));
    expect(within(older).getByRole('link', { name: 'Enregistrer plan-de-salle.pdf' })).toBeTruthy();
  });

  it('a long conversation shows its farthest and nearest mails and folds the rest behind one row', async () => {
    const base = mail.mails.find((m) => m.id === id(7971)) as mail.Mail;
    const long = Array.from({ length: 10 }, (_, i) => ({
      ...base,
      id: id(7990 + i),
      threadId: '<long@vergers-coop.test>',
      messageId: `<long-${i}@vergers-coop.test>`,
      subject: 'Fil très long',
      read: true,
      attachments: undefined,
      snippet: `Message numéro ${i + 1}`,
      when: [-20 + i, 9, 0] as [number, number, number],
    }));
    mail.mails.push(...long);
    try {
      await renderApp(`/mail/${selfhostr}/Exemples?m=${id(7999)}`);
      const user = userEvent.setup();
      // The newest is open; the 9 others are older: the two nearest, the oldest, and one row for the 6 between.
      const more = await within(reading()).findByRole('button', { name: '6 mails plus anciens' });
      expect(more.getAttribute('aria-expanded')).toBe('false');
      expect(within(reading()).queryByRole('navigation')).toBeNull();
      const shown = () =>
        within(reading())
          .getAllByRole('button', { expanded: false })
          .map((b) => b.textContent);
      expect(shown().filter((t) => t?.includes('Message numéro'))).toHaveLength(3);
      expect(within(reading()).queryByText('Message numéro 5')).toBeNull();
      await user.click(more);
      expect(within(reading()).queryByRole('button', { name: '6 mails plus anciens' })).toBeNull();
      expect(shown().filter((t) => t?.includes('Message numéro'))).toHaveLength(9);
      expect(within(reading()).getByText('Message numéro 5')).toBeTruthy();
    } finally {
      for (const m of long) mail.mails.splice(mail.mails.indexOf(m), 1);
    }
  });

  it('says remote images are blocked, shows them once, or always for the sender', async () => {
    await renderApp(`/mail?m=${recraft}`);
    const user = userEvent.setup();
    expect(
      await within(reading()).findByText(
        'Pour votre sécurité, nous avons bloqué certains contenus de ce message.',
      ),
    ).toBeTruthy();
    await user.keyboard('i');
    await waitFor(() =>
      expect(within(reading()).getByTitle('Contenu du mail').getAttribute('src')).toBe(
        `/api/mail/messages/${recraft}/render?theme=dark&remoteImages=1`,
      ),
    );
    expect(
      within(reading()).queryByText(
        'Pour votre sécurité, nous avons bloqué certains contenus de ce message.',
      ),
    ).toBeNull();
    expect(calls).not.toContain('POST /api/auth/preferences/whitelist-add');
  });

  it('offers « Afficher le contenu » and « Toujours afficher pour cet expéditeur », nothing else', async () => {
    await renderApp(`/mail?m=${recraft}`);
    const band = await within(reading()).findByRole('region', { name: 'Contenu bloqué' });
    expect(
      within(band).getByText('Pour votre sécurité, nous avons bloqué certains contenus de ce message.'),
    ).toBeTruthy();
    expect(
      within(band)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Afficher le contenu', 'Toujours afficher pour cet expéditeur']);
  });

  it('adds the sender to the trusted senders with « Toujours afficher pour cet expéditeur »', async () => {
    await renderApp(`/mail?m=${recraft}`);
    const user = userEvent.setup();
    await user.click(
      await within(reading()).findByRole('button', { name: 'Toujours afficher pour cet expéditeur' }),
    );
    await waitFor(() =>
      expect(bodyOf('POST /api/auth/preferences/whitelist-add')).toEqual({
        type: 'address',
        value: 'hello@recraft.ai',
      }),
    );
    expect(await screen.findByText("Le contenu de hello@recraft.ai s'affichera toujours.")).toBeTruthy();
    expect(within(reading()).getByTitle('Contenu du mail').getAttribute('src')).toContain('remoteImages=1');
    expect(within(reading()).queryByRole('region', { name: 'Contenu bloqué' })).toBeNull();
  });

  it('previews an image and a PDF from their tiles', async () => {
    await renderApp(`/mail?m=${thread}`);
    const user = userEvent.setup();
    const files = await within(reading()).findByRole('list', { name: 'Pièces jointes' });
    await user.click(within(files).getByRole('button', { name: /^Aperçu de capture\.png/ }));
    let dialog = await screen.findByRole('dialog', { name: 'capture.png' });
    expect(within(dialog).getByRole('img', { name: 'capture.png' }).getAttribute('src')).toBe(
      `/api/mail/messages/${thread}/attachments/4`,
    );
    await user.click(within(dialog).getByRole('button', { name: 'Fermer' }));

    await user.click(within(files).getByRole('button', { name: /^Aperçu de rapport-shadow-run\.pdf/ }));
    dialog = await screen.findByRole('dialog', { name: 'rapport-shadow-run.pdf' });
    // The header's link, and a second one in the body once jsdom fails to draw the PDF.
    for (const link of within(dialog).getAllByRole('link', { name: 'Télécharger' })) {
      expect(link.getAttribute('href')).toBe(`/api/mail/messages/${thread}/attachments/2`);
    }
  });

  it('shows the original headers, with the .eml to download', async () => {
    await renderApp(`/mail?m=${bank}`);
    const user = userEvent.setup();
    await user.click(await within(reading()).findByRole('button', { name: "Plus d'actions" }));
    await user.click(await screen.findByRole('menuitem', { name: "Afficher l'original" }));
    const dialog = await screen.findByRole('dialog', { name: 'Original du mail' });
    expect(await within(dialog).findByText(/From: Banque Raiffeisen <info@raiffeisen\.ch>/)).toBeTruthy();
    expect(within(dialog).getByRole('link', { name: 'Télécharger le .eml' }).getAttribute('href')).toBe(
      `/api/mail/messages/${bank}/raw.eml`,
    );
  });

  it('unsubscribes after asking, only where the sender offers it', async () => {
    await renderApp(`/mail?m=${bank}`);
    const user = userEvent.setup();
    await user.click(await within(reading()).findByRole('button', { name: "Plus d'actions" }));
    expect(screen.queryByRole('menuitem', { name: 'Se désinscrire' })).toBeNull();
    await user.keyboard('{Escape}');

    await user.click(await link(recraftRow));
    await within(reading()).findByRole('heading', { name: 'Get to know Recraft Studio' });
    await user.click(within(reading()).getByRole('button', { name: "Plus d'actions" }));
    await user.click(await screen.findByRole('menuitem', { name: 'Se désinscrire' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Se désinscrire de cette liste ?' });
    await user.click(within(confirm).getByRole('button', { name: 'Se désinscrire' }));
    await waitFor(() => expect(calls).toContain(`POST /api/mail/messages/${recraft}/unsubscribe`));
    expect(await screen.findByText('Désinscription envoyée.')).toBeTruthy();
  });
});

describe('snooze', () => {
  it('sets a message aside until tomorrow 08:00, lists it in Plus tard, and wakes it', async () => {
    const { router } = await renderApp(`/mail?m=${bank}`);
    const user = userEvent.setup();
    await user.click(await within(reading()).findByRole('button', { name: "Plus d'actions" }));
    await user.click(await screen.findByRole('menuitem', { name: 'Plus tard…' }));
    await user.click(await screen.findByRole('menuitem', { name: /^Demain/ }));
    await waitFor(() => expect(calls).toContain(`POST /api/mail/messages/${bank}/snooze`));
    expect(bodyOf(`POST /api/mail/messages/${bank}/snooze`)).toEqual({
      until: new Date(2026, 11, 1, 8, 0).toISOString(),
    });
    await waitFor(() => expect(within(list()).queryByRole('link', { name: bankRow })).toBeNull());
    expect(router.state.location.search).toEqual({});

    await user.click(await within(nav()).findByRole('link', { name: /^Plus tard/ }));
    const row = await link(/^Banque Raiffeisen, Calendrier de l'Avent, jusqu'à mar\. 1 déc\./);
    await user.click(row);
    await user.click(await within(reading()).findByRole('button', { name: "Plus d'actions" }));
    await user.click(await screen.findByRole('menuitem', { name: 'Remettre dans la boîte maintenant' }));
    await waitFor(() => expect(calls).toContain(`POST /api/mail/messages/${bank}/unsnooze`));
    expect(await screen.findByText('Mail remis dans sa boîte.')).toBeTruthy();
  });
});

describe('scheduled sends', () => {
  it('lists them, sends one now with an undo, and cancels one', async () => {
    await renderApp('/mail/scheduled');
    const user = userEvent.setup();
    const items = await screen.findByRole('list', { name: 'Programmés' });
    expect(within(items).getByText('Point shadow run')).toBeTruthy();
    expect(within(items).getByText('Échec. 550 Mailbox unavailable')).toBeTruthy();

    await user.click(within(items).getByRole('button', { name: 'Envoyer maintenant : Point shadow run' }));
    expect(await screen.findByText('Envoi dans 10 secondes.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(calls).toContain(`POST /api/mail/scheduled/${id(8001)}/send-now/undo`));
    expect(bodyOf(`POST /api/mail/scheduled/${id(8001)}/send-now/undo`)).toEqual({
      undoToken: `undo-${id(8001)}`,
    });

    await user.click(within(items).getByRole('button', { name: "Annuler l'envoi : Facture novembre" }));
    await waitFor(() => expect(calls).toContain(`POST /api/mail/scheduled/${id(8002)}/cancel`));
    expect(await within(items).findByRole('button', { name: 'Rétablir : Facture novembre' })).toBeTruthy();
  });

  it('asks before sending one whose last attempt may have gone out', async () => {
    let confirmed: unknown = null;
    server.use(
      http.post('*/api/mail/scheduled/:id/send-now', async ({ request }) => {
        const body = (await request.json()) as { confirm?: boolean };
        if (!body.confirm)
          return HttpResponse.json({ error: 'confirm', code: 'confirm_uncertain' }, { status: 409 });
        confirmed = body;
        return HttpResponse.json({
          status: 'scheduled',
          sendAt: new Date().toISOString(),
          undoToken: 't',
          undoUntil: new Date().toISOString(),
        });
      }),
    );
    await renderApp('/mail/scheduled');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Envoyer maintenant : Facture novembre' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Envoyer quand même ?' });
    await user.click(within(dialog).getByRole('button', { name: 'Envoyer maintenant' }));
    await waitFor(() => expect(confirmed).toEqual({ confirm: true }));
  });
});
