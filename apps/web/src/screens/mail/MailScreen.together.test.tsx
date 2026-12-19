// Conversations kept together (« Garder les conversations ensemble »): a frame per conversation in the list, a row per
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

describe('with the setting off', () => {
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
    await renderApp('/settings/general');
    const toggle = await screen.findByRole('switch', { name: 'Garder les conversations ensemble' });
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
