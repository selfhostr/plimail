// Conversations kept together (« Regrouper les mails par conversation »): a frame per conversation in the list, a row per
// mail, and every action started from a mail row touches that mail only.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { accounts, id, preferences } from '../../mocks/fixtures.ts';
import { resetPreferences } from '../../mocks/handlers.ts';
import * as mail from '../../mocks/mailFixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { resetFaviconCache } from './Favicon.tsx';
import { flushHeld } from './undo.ts';

/** Archive, move and delete wait for the undo bar; this lets them go now. */
const send = () => act(() => flushHeld());

const newest = id(7001);
const sent = id(7002);
const opener = id(7003);

let calls: string[] = [];
let bodies: Record<string, unknown[]> = {};
let asked: URLSearchParams[] = [];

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
  bodies = {};
  asked = [];
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url);
    calls.push(`${request.method} ${url.pathname}`);
    if (url.pathname === '/api/mail/messages') asked.push(url.searchParams);
    if (request.method !== 'POST') return;
    void request
      .clone()
      .json()
      .then((b) => {
        const k = `POST ${url.pathname}`;
        bodies[k] = [...(bodies[k] ?? []), b];
      })
      .catch(() => {});
  });
});
afterEach(() => {
  resetPreferences();
  server.events.removeAllListeners();
  resetFaviconCache();
  vi.useRealTimers();
});

const list = () => screen.getByRole('region', { name: 'Liste des mails' });
const reading = () => screen.getByRole('region', { name: 'Lecture' });
const nav = () => screen.getByRole('navigation', { name: 'Boîtes aux lettres' });
const rowOf = (el: HTMLElement) => el.closest<HTMLElement>('[data-row]') as HTMLElement;

/** The list row of one mail, by id. */
async function row(mailId: string) {
  return await waitFor(() => {
    const el = list().querySelector<HTMLElement>(`[data-row="${mailId}"]`);
    if (!el) throw new Error(`no row ${mailId}`);
    return el;
  });
}
const rowIds = () => [...list().querySelectorAll<HTMLElement>('[data-row]')].map((r) => r.dataset.row);

// The fixtures turn the setting off for the legacy list tests; here it is on, as for a user who never touched it.
beforeEach(() => setting(true));

const setting = (on: boolean) =>
  server.use(
    http.get('*/api/auth/preferences', () =>
      // The app's own « Regrouper » key stays off here: the flat list is what the setting off gives.
      HttpResponse.json({ ...preferences, keepConversationsTogether: on, groupByConversation: false }),
    ),
  );

describe('a conversation kept together', () => {
  it('is a frame: a header with the subject and the size, then one row per mail, the sent reply marked', async () => {
    await renderApp('/mail');
    const first = await row(newest);
    // The conversation icon, subject and count head the frame; its rows follow in order, newest first.
    const head = list().querySelector<HTMLElement>('[data-frame="head"]') as HTMLElement;
    expect(head.textContent).toContain('shadow run G3');
    expect(head.textContent).toContain('3 mails');
    const ids = rowIds();
    expect(ids.slice(ids.indexOf(newest), ids.indexOf(newest) + 3)).toEqual([newest, sent, opener]);
    expect(first.dataset.frame).toBe('mid');
    expect((await row(opener)).dataset.frame).toBe('foot');
    expect((await row(sent)).textContent).toContain('Envoyé');
    expect((await row(sent)).textContent).toContain('Moi');
    // One request for the page: the conversations come with it.
    expect(asked.every((q) => q.get('conversations') === 'true' && !q.has('threaded'))).toBe(true);
  });

  it('opens a conversation in the pane: all its mails in the list order, the open one expanded where it is', async () => {
    const { router } = await renderApp(`/mail?m=${opener}`);
    expect(await within(reading()).findByText('Conversation de 3 mails entre vous et Mathieu')).toBeTruthy();
    expect(within(reading()).getByRole('button', { name: 'Transférer les 3 mails' })).toBeTruthy();
    // The two other mails are folded lines above the open one, newest first: opening another does not reorder them.
    const lines = await within(reading()).findAllByRole('button', { expanded: false });
    expect(lines.filter((b) => b.id.startsWith('mail-')).map((b) => b.id)).toEqual([
      `mail-${newest}`,
      `mail-${sent}`,
    ]);
    await userEvent.click(lines.find((b) => b.id === `mail-${newest}`) as HTMLElement);
    await waitFor(() => expect(router.state.location.search).toMatchObject({ m: newest }));
    await waitFor(() => expect(reading().querySelector(`#mail-${newest} [data-sender-row]`)).toBeTruthy());
    const after = [...reading().querySelectorAll('[id^="mail-"]')].map((e) => e.id);
    expect(after.filter((i) => !i.endsWith('-older'))).toEqual([
      `mail-${newest}`,
      `mail-${sent}`,
      `mail-${opener}`,
    ]);
  });

  it('archives ONE mail of the conversation: that id only, never the thread, and the other two stay', async () => {
    await renderApp(`/mail?m=${newest}`);
    await userEvent.click(await within(reading()).findByRole('button', { name: 'Archiver' }));
    await waitFor(() => expect(rowIds()).not.toContain(newest));
    // The list header counts the rows of its frame (the pane keeps the whole conversation: next test).
    expect(list().querySelector('[data-frame="head"]')?.textContent).toContain('2 mails');
    // The other mails keep their rows, in the frame.
    expect(rowIds()).toContain(opener);
    expect(rowIds()).toContain(sent);
    send();
    await waitFor(() => expect(calls).toContain('POST /api/mail/messages/bulk-archive'));
    expect(bodies['POST /api/mail/messages/bulk-archive']).toEqual([{ ids: [newest] }]);
    expect(calls.filter((c) => /thread/i.test(c) && c.startsWith('POST'))).toEqual([]);
    expect(mail.findMail(opener)?.folder).toBe('INBOX');
    expect(mail.findMail(sent)?.folder).toBe('Sent');
  });

  it('archives one mail from its own line in the pane: the archived mail stays readable there, under its folder', async () => {
    await renderApp(`/mail?m=${opener}`);
    // The list has to have answered: the pane shows the conversation together only once it knows the open mail's group.
    await within(reading()).findByText('Conversation de 3 mails entre vous et Mathieu');
    const line = await within(reading()).findByRole('button', { name: /J'ai relu la PR/ });
    const wrap = line.parentElement as HTMLElement;
    fireEvent.focusIn(line);
    await userEvent.click(within(wrap).getByRole('button', { name: 'Archiver ce mail' }));
    await waitFor(() => expect(rowIds()).not.toContain(newest));
    // Still in the pane, with where it is now.
    const kept = reading().querySelector(`#mail-${newest}`) as HTMLElement;
    expect(kept).toBeTruthy();
    await waitFor(() => expect(kept.textContent).toContain('Archives'));
    send();
    await waitFor(() => expect(bodies['POST /api/mail/messages/bulk-archive']).toEqual([{ ids: [newest] }]));
  });

  it('puts the mail back when the archive is undone, and sends nothing', async () => {
    await renderApp(`/mail?m=${newest}`);
    await userEvent.click(await within(reading()).findByRole('button', { name: 'Archiver' }));
    await waitFor(() => expect(rowIds()).not.toContain(newest));
    await userEvent.click(await screen.findByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(rowIds()).toContain(newest));
    send();
    expect(calls).not.toContain('POST /api/mail/messages/bulk-archive');
    expect(mail.findMail(newest)?.folder).toBe('INBOX');
  });

  it('drags ONE mail onto a folder: that mail moves, its conversation stays', async () => {
    await renderApp('/mail');
    const r = await row(opener);
    const archive = await within(nav()).findByRole('link', { name: 'Archives' });
    const data = new Map<string, string>();
    const dt = {
      setDragImage: () => {},
      clearData: () => data.clear(),
      setData: (k: string, v: string) => data.set(k, v),
      getData: (k: string) => data.get(k) ?? '',
      effectAllowed: 'all',
      dropEffect: 'none',
      types: [] as string[],
    };
    fireEvent.dragStart(r, { dataTransfer: dt });
    // The dragged mail is selected first, alone: its conversation is not.
    await waitFor(() => expect(r.hasAttribute('data-checked')).toBe(true));
    expect(list().querySelectorAll('[data-checked]')).toHaveLength(1);
    const target = archive.parentElement as HTMLElement;
    fireEvent.dragOver(target, { dataTransfer: dt });
    fireEvent.drop(target, { dataTransfer: dt });
    fireEvent.dragEnd(r, { dataTransfer: dt });
    // The first account's Archives takes a mail of the second: a move across accounts, for this mail's id alone.
    expect(await screen.findByText('Mail déplacé vers Perso › Archives.')).toBeTruthy();
    send();
    await waitFor(() =>
      expect(bodies['POST /api/mail/messages/bulk-move-to-account']).toEqual([
        { ids: [opener], accountId: accounts[0]?.id, folder: 'Archive' },
      ]),
    );
    expect(rowIds()).toContain(newest);
    expect(rowIds()).not.toContain(opener);
  });

  it('acts on the whole conversation only from its header, and never takes the sent reply', async () => {
    const user = userEvent.setup({ advanceTimers: () => {} });
    await renderApp('/mail');
    await row(newest);
    await user.click(
      await within(list()).findByRole('button', {
        name: /^Sélectionner les 2 mails de la conversation shadow run G3/,
      }),
    );
    await waitFor(() =>
      expect(
        (list().querySelector(`[data-row="${newest}"]`) as HTMLElement).hasAttribute('data-checked'),
      ).toBe(true),
    );
    expect(list().querySelector(`[data-row="${opener}"]`)?.hasAttribute('data-checked')).toBe(true);
    expect(list().querySelector(`[data-row="${sent}"]`)?.hasAttribute('data-checked')).toBe(false);
    await user.click(await within(list()).findByRole('button', { name: 'Archiver la sélection' }));
    send();
    await waitFor(() => expect(bodies['POST /api/mail/messages/bulk-archive']).toBeDefined());
    const body = bodies['POST /api/mail/messages/bulk-archive']?.[0] as { ids: string[] } | undefined;
    const ids = [...(body?.ids ?? [])].sort();
    expect(ids).toEqual([newest, opener].sort());
    expect(ids).not.toContain(sent);
    expect(mail.findMail(sent)?.folder).toBe('Sent');
  });

  it('leaves the sent reply out of « select all » and of a range', async () => {
    const user = userEvent.setup({ advanceTimers: () => {} });
    await renderApp('/mail');
    await row(newest);
    await user.click(within(rowOf(await row(newest))).getByRole('button', { name: /^Sélectionner/ }));
    await user.keyboard('{Shift>}');
    await user.click(within(rowOf(await row(opener))).getByRole('button', { name: /^Sélectionner/ }));
    await user.keyboard('{/Shift}');
    expect((await row(sent)).hasAttribute('data-checked')).toBe(false);
  });
});

describe('a gesture takes the mails it says, and no other', () => {
  // Nine mails of « Exemples », the third oldest unread: 7939 to 7935 and 7933 show, three sit behind one row.
  const long = (n: number) => id(7930 + n);
  const folder = `/mail/${accounts[1]?.id}/Exemples`;
  const checkedIds = () =>
    [...list().querySelectorAll<HTMLElement>('[data-row][data-checked]')].map((r) => r.dataset.row);
  const square = (name: RegExp) => within(list()).findByRole('button', { name });
  const user = () => userEvent.setup({ advanceTimers: () => {} });
  const archived = async () => {
    send();
    await waitFor(() => expect(bodies['POST /api/mail/messages/bulk-archive']).toBeDefined());
    return (bodies['POST /api/mail/messages/bulk-archive'] as { ids: string[] }[]).flatMap((b) => b.ids);
  };

  it('the header takes the mails behind « Voir les N autres » too, and opens them to show it', async () => {
    const u = user();
    await renderApp(folder);
    await row(long(9));
    expect(rowIds()).not.toContain(long(1));
    const pick = await square(/^Sélectionner les 9 mails de la conversation Budget/);
    await u.click(pick);
    const nine = [9, 8, 7, 6, 5, 4, 3, 2, 1].map(long);
    await waitFor(() => expect(checkedIds()).toEqual(nine));
    expect(pick.getAttribute('aria-pressed')).toBe('true');
    await u.click(await square(/^Archiver la sélection$/));
    expect((await archived()).sort()).toEqual(nine.toSorted());
  });

  it('« select all » takes them too', async () => {
    await renderApp(folder);
    const link = (await row(long(9))).querySelector('[data-msg-link]') as HTMLElement;
    act(() => link.focus());
    fireEvent.keyDown(link, { key: 'a', ctrlKey: true });
    await waitFor(() => expect(checkedIds()).toContain(long(1)));
    expect(checkedIds()).toHaveLength(rowIds().length);
  });

  it('« Voir les N autres » opens the rest and moves the focus to the first mail it shows', async () => {
    const u = user();
    await renderApp(folder);
    await row(long(9));
    await u.click(await square(/^Voir les 3 autres$/));
    const first = await row(long(4));
    await waitFor(() => expect(first.contains(document.activeElement)).toBe(true));
  });

  it('a sent reply that is only open joins neither the header nor another mail', async () => {
    const u = user();
    await renderApp(`/mail?m=${sent}`);
    await u.click(within(await row(sent)).getByRole('link'));
    const pick = await square(/^Sélectionner les 2 mails de la conversation shadow run G3/);
    await u.click(pick);
    await waitFor(() => expect(checkedIds()).toEqual([newest, opener]));
    await u.click(pick);
    await waitFor(() => expect(checkedIds()).toEqual([]));
    await u.click(within(await row(sent)).getByRole('link'));
    await u.click(within(await row(opener)).getByRole('button', { name: /^Sélectionner/ }));
    await waitFor(() => expect(checkedIds()).toEqual([opener]));
  });

  it('after an archive the next mail is one of the folder, never the sent reply', async () => {
    server.use(
      http.get('*/api/auth/preferences', () =>
        HttpResponse.json({ ...preferences, keepConversationsTogether: true, afterRemove: 'next' }),
      ),
    );
    const { router } = await renderApp(`/mail?m=${newest}`);
    await row(sent);
    await userEvent.click(await within(reading()).findByRole('button', { name: 'Archiver' }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ m: opener }));
  });

  it('a mail deleted from the conversation does not come back in the pane when the thread is read again', async () => {
    const { queryClient } = await renderApp(`/mail?m=${opener}`);
    await within(reading()).findByText('Conversation de 3 mails entre vous et Mathieu');
    const line = await within(reading()).findByRole('button', { name: /J'ai relu la PR/ });
    fireEvent.focusIn(line);
    const wrap = line.parentElement as HTMLElement;
    await userEvent.click(within(wrap).getByRole('button', { name: "Plus d'actions" }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Supprimer' }));
    await waitFor(() => expect(reading().querySelector(`#mail-${newest}`)).toBeNull());
    await act(() => queryClient.invalidateQueries({ queryKey: ['mail.getThread'] }));
    expect(reading().querySelector(`#mail-${newest}`)).toBeNull();
    expect(reading().querySelector(`#mail-${sent}`)).toBeTruthy();
  });
});

describe("the menu of a conversation's header", () => {
  const openMenu = async () => {
    await row(newest);
    fireEvent.contextMenu(list().querySelector('[data-frame="head"]') as HTMLElement);
    return await screen.findByRole('menu', { name: 'Actions sur ce mail' });
  };

  it('mutes the whole thread at once, and offers to unmute it', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.patch('*/api/mail/threads/:id/mute', async () => {
        await gate;
        return HttpResponse.json({ ok: true, muted: true });
      }),
    );
    await renderApp('/mail');
    const menu = await openMenu();
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(2);
    await userEvent.click(within(menu).getByRole('menuitem', { name: /Couper le son du fil/ }));
    await waitFor(() =>
      expect(calls.some((c) => /^PATCH \/api\/mail\/threads\/.*\/mute$/.test(c))).toBe(true),
    );
    // Before the server answers: every mail of the conversation shows it, and the menu says the opposite.
    for (const mailId of [newest, sent, opener])
      await waitFor(async () =>
        expect((await row(mailId)).querySelector('[data-msg-link]')?.getAttribute('aria-label')).toMatch(
          /Fil muet/,
        ),
      );
    expect(within(await openMenu()).getByRole('menuitem', { name: /Réactiver le fil/ })).toBeTruthy();
    release();
  });

  it('prints the whole conversation, and opens from the keyboard', async () => {
    await renderApp('/mail');
    await row(newest);
    const pick = await within(list()).findByRole('button', { name: /^Sélectionner les 2 mails/ });
    fireEvent.keyDown(pick, { key: 'F10', shiftKey: true });
    const menu = await screen.findByRole('menu', { name: 'Actions sur ce mail' });
    await userEvent.click(within(menu).getByRole('menuitem', { name: /Imprimer toute la conversation/ }));
    // The print sheet is a chunk of its own: its first import can be slow.
    await waitFor(() => expect(calls).toContain('GET /api/mail/thread'), { timeout: 10_000 });
  });
});

describe('with the setting off', () => {
  it('puts several mails back in their order when an archive is undone', async () => {
    setting(false);
    const u = userEvent.setup({ advanceTimers: () => {} });
    await renderApp('/mail');
    await row(newest);
    const before = rowIds();
    for (const mailId of before.slice(1, 4))
      await u.click(within(await row(mailId as string)).getByRole('button', { name: /^Sélectionner/ }));
    await u.click(within(list()).getByRole('button', { name: 'Archiver la sélection' }));
    await waitFor(() => expect(rowIds()).not.toContain(before[1]));
    await u.click(await screen.findByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(rowIds()).toHaveLength(before.length));
    expect(rowIds()).toEqual(before);
  });

  it("is today's flat list: one row per mail of the folder by date, no frame, no conversations asked for", async () => {
    setting(false);
    await renderApp('/mail');
    await row(newest);
    expect(list().querySelector('[data-frame]')).toBeNull();
    expect(rowIds()).toContain(opener);
    expect(rowIds()).not.toContain(sent);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((q) => !q.has('conversations') && !q.has('threaded'))).toBe(true);
  });

  it('is a switch in the settings, on by default, that writes keepConversationsTogether', async () => {
    const { preferencePatches } = await import('../../mocks/handlers.ts');
    const { keepConversationsTogether: _k, ...unset } = preferences;
    server.use(http.get('*/api/auth/preferences', () => HttpResponse.json(unset)));
    await renderApp('/settings/mail');
    const toggle = await screen.findByRole('switch', { name: 'Regrouper les mails par conversation' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await userEvent.click(toggle);
    await waitFor(() => expect(preferencePatches).toContainEqual({ keepConversationsTogether: false }));
  });
});

describe('the lists that stay flat', () => {
  it('asks no conversations in a search', async () => {
    await renderApp('/mail?q=shadow');
    await waitFor(() =>
      expect(calls.some((c) => c.includes('/api/mail/search') || c.includes('search'))).toBe(true),
    );
    expect(asked.every((q) => !q.has('conversations'))).toBe(true);
  });
});
