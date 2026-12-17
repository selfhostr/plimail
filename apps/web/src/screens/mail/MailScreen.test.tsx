import { route } from '@plimail/client';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../app/api.ts';
import { accounts, id, preferences } from '../../mocks/fixtures.ts';
import { preferencePatches, resetPreferences } from '../../mocks/handlers.ts';
import * as mail from '../../mocks/mailFixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { avatarHue, resetFaviconCache } from './Favicon.tsx';
import { flushHeld } from './undo.ts';

/** Archive, move and delete wait for the undo bar; this lets them go now. */
function send() {
  act(() => flushHeld());
}

const thread = id(7001);
const bank = id(7101);
const selfhostr = accounts[1]?.id as string;

/** Every request the app sends, as "METHOD /path". */
let calls: string[] = [];

// jsdom lays nothing out: give the list's scroll box a height so that the virtualizer draws its rows.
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
  server.events.on('request:start', ({ request }) => {
    calls.push(`${request.method} ${new URL(request.url).pathname}`);
  });
});
afterEach(() => {
  resetPreferences();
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

function link(name: RegExp) {
  return within(list()).findByRole('link', { name });
}

function rowOf(el: HTMLElement): HTMLElement {
  const row = el.closest<HTMLElement>('[data-row]');
  if (!row) throw new Error('not in a row');
  return row;
}

const threadRow = /^Mathieu, moi, Re: shadow run G3, Conversation de 3 mails, 09:52/;
const bankRow = /^Banque Raiffeisen, Calendrier de l'Avent, 11:17/;

describe('message list', () => {
  it('lists every inbox by day, with sender, time and subject, and no snippet', async () => {
    await renderApp('/mail');
    expect((await link(threadRow)).getAttribute('aria-label')).toBe(
      'Mathieu, moi, Re: shadow run G3, Conversation de 3 mails, 09:52, non lu, avec pièces jointes, selfhostr', // the unified list says the account
    );
    // The paperclip of a mail with files, none on one without.
    expect(
      rowOf(await link(threadRow))
        .querySelector('[data-clip]')
        ?.getAttribute('aria-label'),
    ).toBe('Pièces jointes');
    expect(rowOf(await link(bankRow)).querySelector('[data-clip]')).toBeNull();
    expect(within(list()).getByText("Aujourd'hui")).toBeTruthy();
    expect(within(list()).getByText('Plus anciens')).toBeTruthy();
    expect(within(list()).getByText('Distribution effectuée : colis de Digitec')).toBeTruthy();
    expect(within(list()).queryByText(/Votre envoi a été distribué/)).toBeNull();
    expect(rowOf(await link(bankRow)).hasAttribute('data-unread')).toBe(true);
    expect(rowOf(await link(/^Recraft,/)).hasAttribute('data-unread')).toBe(false);
    expect(calls).toContain('GET /api/mail/messages');
  });

  it('shows the sender’s favicon, or an initial on a stable color when there is none', async () => {
    await renderApp('/mail');
    const bankImg = rowOf(await link(bankRow)).querySelector('img');
    expect(bankImg?.getAttribute('src')).toBe('/api/sender-favicons/raiffeisen.ch');
    // A person on a mail provider: no favicon asked.
    const sophie = rowOf(await link(/^Sophie Martin,/));
    expect(sophie.querySelector('img')).toBeNull();
    expect(sophie.querySelector('[data-avatar-person] svg')).toBeTruthy();
    expect(sophie.querySelector('[data-avatar-initial]')).toBeNull();
    expect(avatarHue('a@b.ch')).toBe(avatarHue(' A@B.ch '));
    expect(avatarHue('a@b.ch')).not.toBe(avatarHue('zz@other.org'));
    // A reserved domain (.test): the server would answer 400, so nothing is asked.
    expect(rowOf(await link(threadRow)).querySelector('img')).toBeNull();
    // A domain without favicon: the person once the image fails.
    const img = rowOf(await link(bankRow)).querySelector('img');
    fireEvent.error(img as HTMLImageElement);
    expect(rowOf(await link(bankRow)).querySelector('img')).toBeNull();
    expect(rowOf(await link(bankRow)).querySelector('[data-avatar-person]')).toBeTruthy();
  });

  it('shows the recipient’s favicon on a row of Envoyés, not the domain of our own mailbox', async () => {
    await renderApp(`/mail/${id(101)}/Sent`);
    const row = rowOf(await link(/^Banque Raiffeisen, Ma demande de carte/));
    expect(row.querySelector('img')?.getAttribute('src')).toBe('/api/sender-favicons/raiffeisen.ch');
  });

  it('shows a conversation as one row: its people, then the badge under the subject, nothing to unfold', async () => {
    await renderApp('/mail');
    const row = rowOf(await link(threadRow));
    expect(row.dataset.conversation).toBe('3');
    expect(within(row).getByText('Conversation de 3 mails')).toBeTruthy();
    expect(within(row).getByRole('link').textContent).toBe('Mathieu, moi');
    // No toggle, no row for the thread's other mails, no count beside the name.
    expect(within(row).queryByRole('button', { name: /fil/ })).toBeNull();
    expect(within(list()).queryByRole('link', { name: /^Moi, Re: shadow run G3/ })).toBeNull();
    expect(within(list()).queryByText(/\(3\)/)).toBeNull();
    expect(calls).not.toContain('GET /api/mail/thread');
  });

  it('lists one row per message when « Regrouper les mails par conversation » is off, and opens that message', async () => {
    const asked: URLSearchParams[] = [];
    server.events.on('request:start', ({ request }) => {
      const url = new URL(request.url);
      if (url.pathname === '/api/mail/messages') asked.push(url.searchParams);
    });
    server.use(
      http.get('*/api/auth/preferences', () =>
        HttpResponse.json({ ...preferences, groupByConversation: false }),
      ),
    );
    await renderApp('/mail');
    const newest = await link(/^Mathieu, Re: shadow run G3, 09:52/);
    expect(await link(/^Mathieu, shadow run G3, /)).toBeTruthy(); // the opener, on its own row
    expect(within(list()).queryByText(/^Conversation de/)).toBeNull();
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((q) => !q.has('threaded'))).toBe(true);
    await userEvent.click(newest);
    expect(
      await within(reading()).findByRole('heading', { level: 2, name: 'Re: shadow run G3' }),
    ).toBeTruthy();
    expect(within(reading()).getByTitle('Contenu du mail').getAttribute('src')).toContain(thread);
    // The rest of its conversation is context under it, loaded by the mail's own thread key.
    expect(await within(reading()).findByText('Autres mails de cette conversation')).toBeTruthy();
  });

  it('shows the sender address beside the display name, in the list and in the reading pane', async () => {
    await renderApp(`/mail?m=${thread}`);
    const address = await within(reading()).findByText(/^\S+@\S+$/, { selector: '[data-sender-address]' });
    expect(address.getAttribute('title')).toBe(address.textContent);
    expect(
      (await within(list()).findAllByText(/^\S+@\S+$/, { selector: '[data-sender-address]' })).length,
    ).toBeGreaterThan(0);
  });

  it('shows the display name alone when the setting is off; its title is the address and a click offers to copy it', async () => {
    await api.call(route('auth.patchPreferences'), { body: { showSenderAddress: false } });
    try {
      await renderApp(`/mail?m=${thread}`);
      const name = await within(reading()).findByText('Mathieu', { selector: '[data-sender-name]' });
      expect(name.closest('[class*="name"]')?.textContent).not.toMatch(/@/);
      expect(document.querySelector('[data-sender-address]')).toBeNull();
      expect(name.getAttribute('title') ?? '').toMatch(/^\S+@\S+$/);
      await userEvent.click(name);
      expect(await screen.findByRole('menuitem', { name: "Copier l'adresse" })).toBeTruthy();
      expect(screen.getByRole('menuitem', { name: 'Écrire à…' })).toBeTruthy();
    } finally {
      await api.call(route('auth.patchPreferences'), { body: { showSenderAddress: true } });
    }
  });

  it('says when the list cannot be loaded, and loads it again on demand', async () => {
    let fail = true;
    server.use(
      http.get('*/api/mail/messages', () =>
        fail ? HttpResponse.json({ error: 'boom' }, { status: 500 }) : undefined,
      ),
    );
    await renderApp('/mail');
    expect(await within(list()).findByRole('alert')).toHaveProperty(
      'textContent',
      'Impossible de charger les mails.',
    );
    fail = false;
    await userEvent.click(within(list()).getByRole('button', { name: 'Réessayer' }));
    expect(await link(threadRow)).toBeTruthy();
  });
});

describe('reading', () => {
  it('opens a message with its sender, recipients, date, attachments and sandboxed body, and marks it read', async () => {
    const { router } = await renderApp('/mail');
    await userEvent.click(await link(threadRow));
    expect(router.state.location.search).toEqual({ m: thread });
    const pane = reading();
    expect(await within(pane).findByRole('heading', { level: 2, name: 'Re: shadow run G3' })).toBeTruthy();
    // The open message's sender; the thread's other message from Mathieu may be folded under it too.
    expect(within(pane).getAllByText('Mathieu')[0]).toBeTruthy();
    expect(within(pane).getAllByText('noe@selfhostr.test')[0]).toBeTruthy();
    // The name alone heads the message: no initial or picture before it.
    const senderRow = pane.querySelector('[data-sender-row]');
    expect(senderRow).toBeTruthy();
    expect(senderRow?.previousElementSibling).toBeNull();
    expect(within(pane).getAllByText('09:52').length).toBeGreaterThan(0);

    // The files under the header, above the body; at the top, the paperclip and their number too.
    const files = await within(pane).findByRole('list', { name: 'Pièces jointes' });
    expect(
      within(files).getByRole('link', { name: 'Enregistrer rapport-shadow-run.pdf' }).getAttribute('href'),
    ).toBe(`/api/mail/messages/${thread}/attachments/2`);
    expect(within(files).getByRole('button', { name: 'Aperçu de capture.png, 1,2 Mo' })).toBeTruthy();
    const block = within(pane).getByRole('region', { name: '3 pièces jointes' });
    expect(within(block).getByRole('link', { name: 'Tout enregistrer' }).getAttribute('href')).toBe(
      `/api/mail/messages/${thread}/attachments.zip`,
    );
    expect(within(pane).getByRole('link', { name: '3 pièces jointes, aller aux fichiers' }).textContent).toBe(
      '3',
    );

    const frame = within(pane).getByTitle('Contenu du mail');
    // The block comes before the body in the page, not after it.
    expect(block.compareDocumentPosition(frame) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(frame.getAttribute('sandbox')).toBe(
      'allow-same-origin allow-popups allow-popups-to-escape-sandbox',
    );
    expect(frame.getAttribute('src')).toBe(`/api/mail/messages/${thread}/render?theme=dark`);

    await waitFor(() => expect(calls).toContain(`PATCH /api/mail/messages/${thread}/read`));
    const row = rowOf(
      await link(
        /^Mathieu, moi, Re: shadow run G3, Conversation de 3 mails, 09:52, avec pièces jointes(, \w+)?$/,
      ),
    );
    expect(row.hasAttribute('data-unread')).toBe(false);
    expect(row.hasAttribute('data-selected')).toBe(true);
    expect(within(row).getByRole('link').getAttribute('aria-current')).toBe('true');
  });

  it('fetches the next message of the list while the open one is read', async () => {
    const { queryClient } = await renderApp('/mail');
    await userEvent.click(await link(threadRow));
    const rows = [...list().querySelectorAll<HTMLElement>('[data-row]')].map((r) => r.dataset.row);
    const next = rows[rows.indexOf(thread) + 1];
    if (!next) throw new Error('no row after the thread');
    await waitFor(() => {
      expect(queryClient.getQueryData(['mail.getMessage', { id: next }])).toBeTruthy();
      expect(queryClient.getQueryData(['mail.getBody', { id: next }])).toBeTruthy();
    });
    // From now on the server never answers for it: opening it shows it from what was fetched ahead.
    const never = () => new Promise<Response>(() => {});
    server.use(
      http.get(`*/api/mail/messages/${next}`, never),
      http.get(`*/api/mail/messages/${next}/body`, never),
    );
    const nextLink = list().querySelector<HTMLElement>(`[data-msg-link="${next}"]`);
    if (!nextLink) throw new Error('no link to the next row');
    await userEvent.click(nextLink);
    const subject = mail.findMail(next)?.subject ?? '';
    expect(await within(reading()).findByRole('heading', { level: 2, name: subject })).toBeTruthy();
    expect(within(reading()).getByTitle('Contenu du mail').getAttribute('src')).toContain(next);
  });

  it('never renders the body outside the frame, and never lets it run scripts or forms', async () => {
    await renderApp(`/mail?m=${thread}`);
    const frame = await within(reading()).findByTitle('Contenu du mail');
    const sandbox = frame.getAttribute('sandbox') ?? '';
    expect(sandbox).not.toMatch(/allow-scripts|allow-forms|allow-top-navigation/);
    expect(within(reading()).queryByText(/J'ai relu la PR/)).toBeNull();
  });

  it('switches the body between dark and light', async () => {
    await renderApp(`/mail?m=${thread}`);
    await within(reading()).findByTitle('Contenu du mail');
    const toggle = within(reading()).getByRole('button', { name: 'Afficher ce mail en clair ou en sombre' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    // Only the mail's own frame (the card) takes its theme, with nothing nested around the body: the pane and the
    // app root keep the app's.
    const box = () => within(reading()).getByTitle('Contenu du mail').closest('[data-scheme]');
    await waitFor(() => expect(box()?.getAttribute('data-scheme')).toBe('dark'));
    await userEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(box()?.getAttribute('data-scheme')).toBe('light'));
    expect(reading().hasAttribute('data-scheme')).toBe(false);
    expect(document.documentElement.hasAttribute('data-scheme')).toBe(false);
    expect(document.body.querySelectorAll('[data-scheme]')).toHaveLength(1);
    // No second rectangle around the body, inside the frame.
    expect(document.querySelector('[data-body-box]')).toBeNull();
    expect(within(reading()).getByTitle('Contenu du mail').getAttribute('src')).toBe(
      `/api/mail/messages/${thread}/render?theme=light`,
    );
  });

  it('keeps the light or dark choice for the next messages', async () => {
    await renderApp(`/mail?m=${thread}`);
    await within(reading()).findByTitle('Contenu du mail');
    await userEvent.click(
      within(reading()).getByRole('button', { name: 'Afficher ce mail en clair ou en sombre' }),
    );
    await userEvent.click(await link(bankRow));
    await waitFor(() =>
      expect(within(reading()).getByTitle('Contenu du mail').getAttribute('src')).toBe(
        `/api/mail/messages/${bank}/render?theme=light`,
      ),
    );
    expect(localStorage.getItem('plimail.mail.readingTheme')).toBe('light');
    // On the server too, so that the other devices follow.
    expect(preferencePatches).toContainEqual({ readingTheme: 'light' });
  });

  it('puts the message back to unread and says so when marking it read fails', async () => {
    server.use(
      http.patch('*/api/mail/messages/:id/read', () => HttpResponse.json({ error: 'boom' }, { status: 500 })),
    );
    await renderApp(`/mail?m=${bank}`);
    // Open, load, mark read, fail: four round trips, slow when the whole suite runs at once.
    expect(await screen.findByRole('alert', {}, { timeout: 5000 })).toHaveProperty(
      'textContent',
      "Le mail n'a pas pu être marqué comme lu.",
    );
    expect(rowOf(await link(bankRow)).hasAttribute('data-unread')).toBe(true);
  });

  it('marks the open message unread from the menu, and it stays unread', async () => {
    await renderApp(`/mail?m=${bank}`);
    await waitFor(() => expect(calls).toContain(`PATCH /api/mail/messages/${bank}/read`));
    await userEvent.click(await within(reading()).findByRole('button', { name: "Plus d'actions" }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Marquer comme non lu' }));
    await waitFor(() =>
      expect(rowOf(screen.getByRole('link', { name: bankRow })).hasAttribute('data-unread')).toBe(true),
    );
    expect(calls.filter((c) => c === `PATCH /api/mail/messages/${bank}/read`)).toHaveLength(2);
  });

  it('says so when the open message no longer exists', async () => {
    await renderApp(`/mail?m=${id(7999)}`);
    expect(await within(reading()).findByRole('alert')).toHaveProperty(
      'textContent',
      "Ce mail n'existe plus. Il a peut-être été déplacé ou supprimé.",
    );
  });
});

describe('actions', () => {
  it('stars from the list, and takes the star back when the server refuses', async () => {
    await renderApp('/mail');
    const recraft = rowOf(await link(/^Recraft,/));
    const star = within(recraft).getByRole('button', { name: 'Suivre ce mail' });
    await userEvent.click(star);
    expect(star.getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(calls).toContain(`PATCH /api/mail/messages/${id(7103)}/star`));

    server.use(
      http.patch('*/api/mail/messages/:id/star', () => HttpResponse.json({ error: 'boom' }, { status: 500 })),
    );
    const poste = rowOf(await link(/^La Poste,/));
    await userEvent.click(within(poste).getByRole('button', { name: 'Suivre ce mail' }));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      "Le suivi n'a pas pu être changé.",
    );
    expect(
      within(rowOf(await link(/^La Poste,/)))
        .getByRole('button', { name: 'Suivre ce mail' })
        .getAttribute('aria-pressed'),
    ).toBe('false');
  });

  it('sends two quick stars of one message one after the other, in the order clicked', async () => {
    const seen: string[] = [];
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.patch('*/api/mail/messages/:id/star', async ({ request }) => {
        const { starred } = (await request.json()) as { starred: boolean };
        seen.push(`start ${starred}`);
        if (starred) await held;
        seen.push(`end ${starred}`);
        return HttpResponse.json({ ok: true, is_starred: starred });
      }),
    );
    await renderApp('/mail');
    const star = async () =>
      within(rowOf(await link(/^Recraft,/))).getByRole('button', { name: 'Suivre ce mail' });
    await userEvent.click(await star());
    await waitFor(() => expect(seen).toEqual(['start true']));
    await userEvent.click(await star());
    expect((await star()).getAttribute('aria-pressed')).toBe('false');
    // The unstar waits for the star: sent alongside, it could reach the server first and be undone by it.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(seen).toEqual(['start true']);
    release();
    await waitFor(() => expect(seen).toEqual(['start true', 'end true', 'start false', 'end false']));
  });

  it('archives the open message and closes it', async () => {
    const { router } = await renderApp(`/mail?m=${bank}`);
    await userEvent.click(await within(reading()).findByRole('button', { name: 'Archiver' }));
    await waitFor(() => expect(within(list()).queryByRole('link', { name: bankRow })).toBeNull());
    expect(router.state.location.search).toEqual({});
    expect(await within(reading()).findByText('Aucun mail ouvert')).toBeTruthy();
    expect(await screen.findByText('Mail archivé.')).toBeTruthy();
    expect(calls).not.toContain('POST /api/mail/messages/bulk-archive');
    send();
    await waitFor(() => expect(calls).toContain('POST /api/mail/messages/bulk-archive'));
    expect(mail.findMail(bank)).toBeUndefined();
  });

  it('opens the next message after archiving when the setting says so', async () => {
    server.use(
      http.get('*/api/auth/preferences', () => HttpResponse.json({ ...preferences, afterRemove: 'next' })),
    );
    const { router } = await renderApp(`/mail?m=${bank}`);
    await userEvent.click(await within(reading()).findByRole('button', { name: 'Archiver' }));
    await waitFor(() => expect(within(list()).queryByRole('link', { name: bankRow })).toBeNull());
    const open = (router.state.location.search as { m?: string }).m;
    expect(open).toBeTruthy();
    expect(open).not.toBe(bank);
    expect(within(reading()).queryByText('Aucun mail ouvert')).toBeNull();
  });

  it('opens the next message in the pane after Delete from the list, as a click on it would', async () => {
    const { router } = await renderApp(`/mail?m=${bank}`);
    await userEvent.click(await link(bankRow));
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('aria-label')).toMatch(/^Banque Raiffeisen,/),
    );
    await userEvent.keyboard('{Delete}');
    send();
    await waitFor(() => expect(within(list()).queryByRole('link', { name: bankRow })).toBeNull());
    const open = (router.state.location.search as { m?: string }).m;
    expect(open).toBeTruthy();
    expect(open).not.toBe(bank);
    expect(within(reading()).queryByText('Aucun mail ouvert')).toBeNull();
  });

  it('brings the message back and says why when the account has no archive folder', async () => {
    server.use(
      http.post('*/api/mail/messages/bulk-archive', () =>
        HttpResponse.json({ ok: true, archived: [], noArchiveFolder: [accounts[0]?.id] }),
      ),
    );
    await renderApp(`/mail?m=${bank}`);
    await userEvent.click(await within(reading()).findByRole('button', { name: 'Archiver' }));
    send();
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      "Ce compte n'a pas de dossier d'archives : le mail n'a pas été archivé.",
    );
    expect(await link(bankRow)).toBeTruthy();
  });

  it('brings a deleted message back when the server says it changed', async () => {
    server.use(
      http.delete('*/api/mail/messages/:id', () =>
        HttpResponse.json(
          { error: 'This message changed on the server and was not deleted. Refresh and try again.' },
          { status: 409 },
        ),
      ),
    );
    await renderApp(`/mail?m=${bank}`);
    await userEvent.click(await within(reading()).findByRole('button', { name: 'Supprimer' }));
    send();
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      "Ce mail a changé sur le serveur et n'a pas été supprimé. La liste a été rechargée.",
    );
    expect(await link(bankRow)).toBeTruthy();
  });
});

describe('keyboard', () => {
  it('moves with j and k, opens with Enter, stars with s, archives with e and deletes with #', async () => {
    const { router } = await renderApp('/mail');
    await link(threadRow);
    const user = userEvent.setup();
    await user.keyboard('j');
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toMatch(threadRow));
    await user.keyboard('j');
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toMatch(bankRow));
    await user.keyboard('k');
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toMatch(threadRow));
    await user.keyboard('{Enter}');
    expect(router.state.location.search).toEqual({ m: thread });

    await user.keyboard('s');
    await waitFor(() => expect(calls).toContain(`PATCH /api/mail/messages/${thread}/star`));

    await user.keyboard('j');
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toMatch(bankRow));
    await user.keyboard('e');
    send();
    await waitFor(() => expect(calls).toContain('POST /api/mail/messages/bulk-archive'));
    // The cursor moves on to the next message, which # sends to the trash.
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toMatch(/^La Poste,/));
    await user.keyboard('#');
    send();
    await waitFor(() => expect(calls).toContain(`DELETE /api/mail/messages/${id(7102)}`));
  });

  it('sends the conversation under the cursor to the trash with Delete, and marks it read with Shift+I', async () => {
    await renderApp('/mail');
    await link(threadRow);
    const user = userEvent.setup();
    await user.keyboard('j');
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toMatch(threadRow));
    await user.keyboard('{Shift>}I{/Shift}');
    await waitFor(() => expect(calls).toContain(`PATCH /api/mail/messages/${thread}/read`));
    await user.keyboard('{Delete}');
    send();
    // A conversation row: every mail of it in the inbox, by its thread, not the row's message alone.
    await waitFor(() => expect(calls).toContain('POST /api/mail/threads/trash'));
    expect(calls).not.toContain(`DELETE /api/mail/messages/${thread}`);
  });

  it('ignores the shortcuts while typing in the search field', async () => {
    await renderApp('/mail');
    await link(threadRow);
    await userEvent.type(within(list()).getByRole('searchbox', { name: 'Rechercher' }), 'jes#');
    expect(calls.filter((c) => !c.startsWith('GET'))).toEqual([]);
  });

  it('asks before deleting for good in the trash', async () => {
    server.use(
      http.get('*/api/mail/messages', () => {
        const page = mail.threadedList(new Date(), {});
        return HttpResponse.json({
          ...page,
          messages: page.messages.slice(0, 1).map((m) => ({ ...m, folder: 'Trash' })),
        });
      }),
    );
    await renderApp(`/mail/${selfhostr}/Trash`);
    await link(threadRow);
    const user = userEvent.setup();
    await user.keyboard('j');
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toMatch(threadRow));
    await user.keyboard('#');
    const dialog = await screen.findByRole('alertdialog', { name: 'Supprimer définitivement ?' });
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(calls.some((c) => c.startsWith('DELETE'))).toBe(false);

    await user.keyboard('#');
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Supprimer définitivement',
      }),
    );
    await waitFor(() => expect(calls).toContain(`DELETE /api/mail/messages/${thread}`));
  });
});
