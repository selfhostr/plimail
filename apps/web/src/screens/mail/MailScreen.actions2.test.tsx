// The second round of mail actions against the MSW mailbox: the context menu, categories and their filter,
// pin, mute, junk, block, "create a rule", and what happens when the server refuses.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { id } from '../../mocks/fixtures.ts';
import { resetMailMock } from '../../mocks/mailFixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { takeRuleSeed } from './actions/ruleSeed.ts';
import { resetFaviconCache } from './Favicon.tsx';
import { resetNotices } from './Notices.tsx';
import { flushHeld, resetUndo } from './undo.ts';

const bankRow = /^Banque Raiffeisen, Calendrier de l'Avent/;
const posteRow = /^La Poste,/;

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
  vi.setSystemTime(new Date(2026, 10, 30, 12, 0));
  calls = [];
  bodies = [];
  resetMailMock();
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
  resetNotices();
  resetUndo();
  takeRuleSeed();
  vi.useRealTimers();
});

const list = () => screen.getByRole('region', { name: 'Liste des mails' });
const link = (name: RegExp) => within(list()).findByRole('link', { name });
const bodyOf = (call: string) => bodies.find((b) => b.call === call)?.body;

async function contextMenuOn(name: RegExp) {
  const row = (await link(name)).closest('[data-row]') as HTMLElement;
  fireEvent.contextMenu(row);
  return screen.findByRole('menu', { name: 'Actions sur ce mail' });
}

describe('context menu', () => {
  it('opens on a right click with every action', async () => {
    await renderApp('/mail');
    const menu = await contextMenuOn(bankRow);
    for (const name of [
      /Épingler en haut/,
      /Catégorie/,
      /Bloquer l'expéditeur/,
      /Signaler comme indésirable/,
      /Imprimer$/,
      /Imprimer toute la conversation/,
    ]) {
      expect(within(menu).getByRole('menuitem', { name })).toBeTruthy();
    }
  });

  it('also opens from the keyboard with Shift+F10', async () => {
    await renderApp('/mail');
    const row = (await link(bankRow)).closest('[data-row]') as HTMLElement;
    fireEvent.keyDown(row, { key: 'F10', shiftKey: true });
    expect(await screen.findByRole('menu', { name: 'Actions sur ce mail' })).toBeTruthy();
  });
});

describe('forward as an attachment', () => {
  it('opens a new message with the whole mail attached as an .eml file', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    const menu = await contextMenuOn(bankRow);
    await user.click(within(menu).getByRole('menuitem', { name: 'Transférer en pièce jointe' }));
    expect(await screen.findByText("Calendrier de l'Avent.eml")).toBeTruthy();
    expect(screen.getByDisplayValue("Fwd: Calendrier de l'Avent")).toBeTruthy();
    expect(calls.some((c) => c.startsWith('GET /api/mail/messages/') && c.endsWith('/raw.eml'))).toBe(true);
  });
});

describe('read state in the context menu', () => {
  it('offers the opposite of the current state, and applies it', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    const readMenu = await contextMenuOn(/^Recraft,/);
    expect(within(readMenu).getByRole('menuitem', { name: 'Marquer comme non lu' })).toBeTruthy();
    await user.keyboard('{Escape}');
    const menu = await contextMenuOn(bankRow);
    await user.click(within(menu).getByRole('menuitem', { name: 'Marquer comme lu' }));
    await waitFor(async () =>
      expect(
        ((await link(/^Banque Raiffeisen/)).closest('[data-row]') as HTMLElement).hasAttribute('data-unread'),
      ).toBe(false),
    );
  });
});

describe('pin', () => {
  it('pins at once, sends it, and shows the mark', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    const menu = await contextMenuOn(posteRow);
    await user.click(within(menu).getByRole('menuitem', { name: /Épingler en haut/ }));
    await waitFor(() => expect(calls.some((c) => /^PATCH .*\/pin$/.test(c))).toBe(true));
    expect(bodyOf(calls.find((c) => /\/pin$/.test(c)) ?? '')).toEqual({ pinned: true });
    await waitFor(async () => expect((await link(posteRow)).getAttribute('aria-label')).toMatch(/Épinglé/));
  });

  it('puts the mark back and says so when the server refuses', async () => {
    server.use(
      http.patch('*/api/mail/messages/:id/pin', () => HttpResponse.json({ error: 'boom' }, { status: 500 })),
    );
    await renderApp('/mail');
    const user = userEvent.setup();
    const menu = await contextMenuOn(posteRow);
    await user.click(within(menu).getByRole('menuitem', { name: /Épingler en haut/ }));
    expect(await screen.findByText(/n'a pas pu être épinglé/)).toBeTruthy();
    expect((await link(posteRow)).getAttribute('aria-label')).not.toMatch(/Épinglé/);
  });

  it('says the server cannot do it yet when the route is missing', async () => {
    server.use(
      http.patch('*/api/mail/messages/:id/pin', () =>
        HttpResponse.json({ error: 'Not Found' }, { status: 404 }),
      ),
    );
    await renderApp('/mail');
    const user = userEvent.setup();
    const menu = await contextMenuOn(posteRow);
    await user.click(within(menu).getByRole('menuitem', { name: /Épingler en haut/ }));
    expect(await screen.findByText(/ne sait pas encore faire cette action/)).toBeTruthy();
  });
});

describe('categories', () => {
  it('sets a category from the submenu and marks the row; failure rolls back', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    const menu = await contextMenuOn(bankRow);
    await user.click(within(menu).getByRole('menuitem', { name: /Catégorie/ }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Promotions' }));
    await waitFor(() => expect(calls).toContain(`PATCH /api/mail/messages/${id(7101)}/category`));
    expect(bodyOf(`PATCH /api/mail/messages/${id(7101)}/category`)).toEqual({ category: 'promotion' });
    await waitFor(async () =>
      expect((await link(bankRow)).getAttribute('aria-label')).toMatch(/Promotions$/),
    );
  });

  it('rolls the category back when the server refuses', async () => {
    server.use(
      http.patch('*/api/mail/messages/:id/category', () =>
        HttpResponse.json({ error: 'x' }, { status: 500 }),
      ),
    );
    await renderApp('/mail');
    const user = userEvent.setup();
    const menu = await contextMenuOn(bankRow);
    await user.click(within(menu).getByRole('menuitem', { name: /Catégorie/ }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Promotions' }));
    expect(await screen.findByText(/catégorie n'a pas pu être changée/)).toBeTruthy();
    expect((await link(bankRow)).getAttribute('aria-label')).not.toMatch(/Promotions/);
  });

  it('offers the category filter in the search field only once some mail has a category', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    await link(bankRow);
    // No mail has a category: the chip would filter nothing.
    expect(screen.queryByRole('button', { name: 'Catégorie' })).toBeNull();
    const menu = await contextMenuOn(bankRow);
    await user.click(within(menu).getByRole('menuitem', { name: /Catégorie/ }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Promotions' }));
    expect(await screen.findByRole('button', { name: 'Catégorie' })).toBeTruthy();
  });

  it('filters the list by category', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    const menu = await contextMenuOn(bankRow);
    await user.click(within(menu).getByRole('menuitem', { name: /Catégorie/ }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Promotions' }));
    await waitFor(async () => expect((await link(bankRow)).getAttribute('aria-label')).toMatch(/Promotions/));
    // The filter lives in the search field now, not in the list header.
    await user.click(await screen.findByRole('button', { name: 'Catégorie' }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Promotions' }));
    await waitFor(() => expect(within(list()).queryByRole('link', { name: posteRow })).toBeNull());
    expect(await link(bankRow)).toBeTruthy();
  });
});

describe('junk', () => {
  it('holds the move for the undo bar, then sends it with the message id', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    const menu = await contextMenuOn(posteRow);
    await user.click(within(menu).getByRole('menuitem', { name: /Signaler comme indésirable/ }));
    await waitFor(() => expect(within(list()).queryByRole('link', { name: posteRow })).toBeNull());
    expect(calls.some((c) => c.endsWith('/spam'))).toBe(false);
    act(() => flushHeld());
    await waitFor(() => expect(calls).toContain(`POST /api/mail/messages/${id(7102)}/spam`));
  });

  it('puts the message back and says so when the server refuses', async () => {
    server.use(
      http.post('*/api/mail/messages/:id/spam', () =>
        HttpResponse.json({ error: 'No spam folder' }, { status: 422 }),
      ),
    );
    await renderApp('/mail');
    const user = userEvent.setup();
    const menu = await contextMenuOn(posteRow);
    await user.click(within(menu).getByRole('menuitem', { name: /Signaler comme indésirable/ }));
    act(() => flushHeld());
    expect(await screen.findByText(/pas de dossier Indésirables/)).toBeTruthy();
    expect(await link(posteRow)).toBeTruthy();
  });
});

describe('block and rule', () => {
  it('asks before blocking the sender, then adds the address', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    const menu = await contextMenuOn(bankRow);
    await user.click(within(menu).getByRole('menuitem', { name: /Bloquer l'expéditeur/ }));
    const dialog = await screen.findByRole('alertdialog');
    expect(calls.some((c) => c.includes('block-list'))).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Bloquer' }));
    await waitFor(() => expect(calls).toContain('POST /api/block-list'));
    expect(bodyOf('POST /api/block-list')).toEqual({ emailAddress: 'info@raiffeisen.ch' });
    expect(await screen.findByText(/est bloqué/)).toBeTruthy();
  });

  it('says so when blocking fails', async () => {
    server.use(http.post('*/api/block-list', () => HttpResponse.json({ error: 'x' }, { status: 500 })));
    await renderApp('/mail');
    const user = userEvent.setup();
    const menu = await contextMenuOn(bankRow);
    await user.click(within(menu).getByRole('menuitem', { name: /Bloquer l'expéditeur/ }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Bloquer' }));
    expect(await screen.findByText(/n'a pas pu être bloqué/)).toBeTruthy();
  });

  it('offers the sender, the subject and the list, and hands the choice to the rules page', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    await user.click(await link(bankRow));
    await user.click(await screen.findByRole('button', { name: "Plus d'actions" }));
    await user.click(
      within(await screen.findByRole('menu')).getByRole('menuitem', { name: /Créer une règle/ }),
    );
    const dialog = await screen.findByRole('dialog');
    const from = within(dialog).getByRole('checkbox', { name: /Expéditeur/ }) as HTMLInputElement;
    expect(from.checked).toBe(true);
    await user.click(within(dialog).getByRole('checkbox', { name: /Objet/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Continuer' }));
    // Réglages › Règles et filtres opens « Nouvelle règle » with those conditions, for that account.
    const form = await screen.findByRole('dialog', { name: 'Nouvelle règle' });
    const value = (n: number) =>
      (within(form).getByRole('textbox', { name: `Valeur de la condition ${n}` }) as HTMLInputElement).value;
    expect([value(1), value(2)]).toEqual(['info@raiffeisen.ch', "Calendrier de l'Avent"]);
    expect(takeRuleSeed()).toBeNull();
  });
});

describe('mute', () => {
  it('mutes the thread and shows the mark', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    const menu = await contextMenuOn(bankRow);
    await user.click(within(menu).getByRole('menuitem', { name: /Couper le son du fil/ }));
    await waitFor(() => expect(calls.some((c) => /\/api\/mail\/threads\/.*\/mute$/.test(c))).toBe(true));
    await waitFor(async () => expect((await link(bankRow)).getAttribute('aria-label')).toMatch(/Fil muet/));
  });
});

describe('context menu', () => {
  it("starts with reply, reply all and forward, and leaves the open message's menu its own items", async () => {
    await renderApp('/mail');
    const menu = await contextMenuOn(bankRow);
    const names = within(menu)
      .getAllByRole('menuitem')
      .map((i) => i.textContent);
    expect(names.slice(0, 3)).toEqual(['Répondre', 'Répondre à tous', 'Transférer']);
    // An icon on every entry, and Imprimer among the first.
    const items = within(menu).getAllByRole('menuitem');
    expect(items.every((item) => item.querySelector('svg[data-menu-icon]'))).toBe(true);
    expect(names.findIndex((n) => /^Imprimer$/.test(n ?? ''))).toBeLessThan(7);
    for (const gone of [/Créer une règle/, /Afficher la source/, /Télécharger/])
      expect(within(menu).queryByRole('menuitem', { name: gone })).toBeNull();
  });
});

describe('a row has no hover actions of its own', () => {
  it('keeps only the favourite star, so nothing sits under the context menu', async () => {
    await renderApp('/mail');
    const row = (await link(bankRow)).closest('[data-row]') as HTMLElement;
    for (const name of ['Archiver', 'Supprimer', 'Marquer comme lu', 'Marquer comme non lu'])
      expect(within(row).queryByRole('button', { name })).toBeNull();
    expect(within(row).getByRole('button', { name: 'Suivre ce mail' })).toBeTruthy();
  });

  it('answers from the right click without touching the read state', async () => {
    const user = userEvent.setup();
    await renderApp('/mail');
    const row = (await link(bankRow)).closest('[data-row]') as HTMLElement;
    const wasUnread = row.hasAttribute('data-unread');
    const menu = await contextMenuOn(bankRow);
    await user.click(within(menu).getByRole('menuitem', { name: 'Répondre' }));
    expect(await screen.findByRole('region', { name: 'Réponse' })).toBeTruthy();
    expect(row.hasAttribute('data-unread')).toBe(wasUnread);
    expect(calls.some((c) => c.startsWith('PATCH') && /read|flags/.test(c))).toBe(false);
  });
});

describe('copy actions', () => {
  it('copies the sender address and the subject from the right click menu', async () => {
    const user = userEvent.setup();
    await renderApp('/mail');
    const menu = await contextMenuOn(bankRow);
    await user.click(within(menu).getByRole('menuitem', { name: /Copier l.objet/ }));
    expect(await navigator.clipboard.readText()).toMatch(/\S/);
    expect(await screen.findByText('Objet copié.')).toBeTruthy();
    const again = await contextMenuOn(bankRow);
    await user.click(within(again).getByRole('menuitem', { name: /Copier l.adresse/ }));
    expect(await navigator.clipboard.readText()).toMatch(/@/);
  });
});

describe('reading pane reply button', () => {
  it('is one Répondre button whose menu offers reply, reply all and forward', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    await user.click(await link(bankRow));
    const reading = await screen.findByRole('article');
    expect(within(reading).queryByRole('button', { name: 'Répondre à tous' })).toBeNull();
    expect(within(reading).queryByRole('button', { name: 'Transférer' })).toBeNull();
    const replyButton = await within(reading).findByRole('button', { name: 'Répondre' });
    // Icon and chevron only: the name is the accessible name, not visible text.
    expect(replyButton.textContent?.trim()).toBe('');
    await user.click(replyButton);
    const menu = await screen.findByRole('menu', { name: 'Répondre' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((i) => i.textContent),
    ).toEqual(['Répondre', 'Répondre à tous', 'Transférer']);
    await user.click(within(menu).getByRole('menuitem', { name: 'Transférer' }));
    expect(await screen.findByDisplayValue("Fwd: Calendrier de l'Avent")).toBeTruthy();
  });
});

describe('reading pane menu', () => {
  it('has the same actions in the "…" menu', async () => {
    await renderApp('/mail');
    const user = userEvent.setup();
    await user.click(await link(bankRow));
    await user.click(await screen.findByRole('button', { name: "Plus d'actions" }));
    const menu = await screen.findByRole('menu');
    const items = within(menu).getAllByRole('menuitem');
    expect(items.every((item) => item.querySelector('svg[data-menu-icon]'))).toBe(true);
    // Print is one of the first entries, right under move.
    const names = items.map((item) => item.textContent ?? '');
    expect(names.findIndex((n) => /^Imprimer$/.test(n))).toBeLessThan(5);
    expect(within(menu).getByRole('menuitem', { name: /Imprimer/ })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: /Télécharger \(\.eml\)/ })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: /Créer une règle/ })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: /Afficher la source/ })).toBeTruthy();
    await user.click(within(menu).getByRole('menuitem', { name: /Afficher la source/ }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByLabelText('Source du message')).toBeTruthy();
  });
});
