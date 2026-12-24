// Team chat v2.1 on the screen, against the mock server (mocks/chat.ts): editing and deleting one's own message,
// the names in a reaction's tooltip, a search result opened with « messages around a seq », the photo and status
// of the member lists, and `calendarDnd` of chat.me.
import { route } from '@plimail/client';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { chatProfileReady, expandStatus } from '../../test/chatProfile.ts';
import { renderApp } from '../../test/renderApp.tsx';

const GENERAL = '00000000-0000-4000-8000-000000007102';
const MINE = 'C’est noté, je confirme avant ce soir.';

async function openGeneral() {
  const user = userEvent.setup();
  const view = await renderApp(`/chat?c=${GENERAL}`);
  await screen.findByRole('heading', { level: 1, name: 'général' });
  await screen.findByText(MINE);
  return { user, ...view };
}

const rowOf = (text: string | RegExp) => screen.getByText(text).closest('[data-seq]') as HTMLElement;
const mock = () =>
  (
    window as unknown as {
      __mockChat: { edit: (id: string, text: string) => void; remove: (id: string) => void };
    }
  ).__mockChat;
const idOf = async (text: string) => {
  const res = await fetch(`/api/chat/conversations/${GENERAL}/messages`);
  const { messages } = (await res.json()) as { messages: { id: string; text: string }[] };
  return messages.find((m) => m.text.startsWith(text))?.id as string;
};

describe('editing one’s own message', () => {
  it('offers « Modifier » on one’s own message only', async () => {
    await openGeneral();
    expect(within(rowOf(MINE)).getByRole('button', { name: 'Modifier' })).toBeTruthy();
    expect(within(rowOf('Pause café à 15 h ?')).queryByRole('button', { name: 'Modifier' })).toBeNull();
    // The « Plus » menu has it too, and the deletion.
    await userEvent.click(within(rowOf(MINE)).getByRole('button', { name: 'Plus' }));
    const menu = await screen.findByRole('menu');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((i) => i.textContent),
    ).toEqual(['Copier le texte', 'Modifier', 'Supprimer le message']);
  });

  it('edits in place: Enter saves, and « (modifié) » shows', async () => {
    const { user } = await openGeneral();
    expect(within(rowOf(MINE)).queryByText('(modifié)')).toBeNull();
    await user.click(within(rowOf(MINE)).getByRole('button', { name: 'Modifier' }));
    const field = (await screen.findByRole('textbox', {
      name: 'Modifier le message',
    })) as HTMLTextAreaElement;
    expect(field.value).toBe(MINE);
    await user.clear(field);
    await user.type(field, 'Confirmé pour ce soir.{Enter}');
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Modifier le message' })).toBeNull());
    const row = rowOf('Confirmé pour ce soir.');
    expect(within(row).getByText('(modifié)')).toBeTruthy();
    expect(screen.queryByText(MINE)).toBeNull();
  });

  it('leaves the text as it was on Escape, and sends nothing', async () => {
    const asked: string[] = [];
    server.use(
      http.patch(`*${route('chat.editMessage').path}`, () => {
        asked.push('patch');
        return HttpResponse.json({}, { status: 500 });
      }),
    );
    const { user } = await openGeneral();
    await user.click(within(rowOf(MINE)).getByRole('button', { name: 'Modifier' }));
    const field = await screen.findByRole('textbox', { name: 'Modifier le message' });
    await user.type(field, ' en plus{Escape}');
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Modifier le message' })).toBeNull());
    expect(screen.getByText(MINE)).toBeTruthy();
    expect(within(rowOf(MINE)).queryByText('(modifié)')).toBeNull();
    expect(asked).toEqual([]);
  });

  it('sends nothing when the text did not change, and refuses an empty text', async () => {
    const asked: string[] = [];
    server.use(
      http.patch(`*${route('chat.editMessage').path}`, () => {
        asked.push('patch');
        return HttpResponse.json({}, { status: 500 });
      }),
    );
    const { user } = await openGeneral();
    await user.click(within(rowOf(MINE)).getByRole('button', { name: 'Modifier' }));
    await user.type(await screen.findByRole('textbox', { name: 'Modifier le message' }), '{Enter}');
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Modifier le message' })).toBeNull());
    await user.click(within(rowOf(MINE)).getByRole('button', { name: 'Modifier' }));
    const field = await screen.findByRole('textbox', { name: 'Modifier le message' });
    await user.clear(field);
    await user.type(field, '{Enter}');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Un message sans fichier ne peut pas être vide.',
    );
    expect(asked).toEqual([]);
  });

  it('says that it was too much at once when the server answers 429, and keeps what was typed', async () => {
    const slow = () =>
      HttpResponse.json(
        { error: 'Too many requests', code: 'rate_limited' },
        { status: 429, headers: { 'Retry-After': '30' } },
      );
    server.use(
      http.patch(`*${route('chat.editMessage').path}`, slow),
      http.post(`*${route('chat.send').path}`, slow),
    );
    const text = 'Trop d’actions à la suite, réessayez dans un instant.';
    const { user } = await openGeneral();
    const field = screen.getByRole('textbox', { name: /^Message/ });
    await user.type(field, 'encore{Enter}');
    expect((await screen.findByRole('alert')).textContent).toBe(text);
    expect((field as HTMLTextAreaElement).value).toBe('encore');
    await user.click(within(rowOf(MINE)).getByRole('button', { name: 'Modifier' }));
    await user.type(await screen.findByRole('textbox', { name: 'Modifier le message' }), ' ok{Enter}');
    await waitFor(() => expect(screen.getAllByText(text)).toHaveLength(2));
  });

  it('says so when the server refuses the edit', async () => {
    server.use(
      http.patch(`*${route('chat.editMessage').path}`, () =>
        HttpResponse.json({ error: 'Gone', code: 'chat_message_deleted' }, { status: 409 }),
      ),
    );
    const { user } = await openGeneral();
    await user.click(within(rowOf(MINE)).getByRole('button', { name: 'Modifier' }));
    await user.type(await screen.findByRole('textbox', { name: 'Modifier le message' }), ' ok{Enter}');
    expect((await screen.findByRole('alert')).textContent).toBe('Ce message a été supprimé.');
    // The editor stays open with the text, to copy it.
    expect(screen.getByRole('textbox', { name: 'Modifier le message' })).toBeTruthy();
  });

  it('shows « (modifié) » on a message edited before, and follows an edit pushed on the socket', async () => {
    await openGeneral();
    expect(within(rowOf('Pause café à 15 h ?')).getByText('(modifié)')).toBeTruthy();
    mock().edit(await idOf('Pause café'), 'Pause café à 16 h ?');
    await waitFor(() => expect(screen.getByText('Pause café à 16 h ?')).toBeTruthy());
    expect(screen.queryByText('Pause café à 15 h ?')).toBeNull();
  });
});

describe('deleting one’s own message', () => {
  it('asks to confirm, then replaces the message with « Message supprimé »', async () => {
    const { user } = await openGeneral();
    await user.click(within(rowOf(MINE)).getByRole('button', { name: 'Plus' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Supprimer le message' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Supprimer ce message ?' });
    // Cancelling leaves it.
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.getByText(MINE)).toBeTruthy();
    await user.click(within(rowOf(MINE)).getByRole('button', { name: 'Plus' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Supprimer le message' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Supprimer' }),
    );
    await waitFor(() => expect(screen.queryByText(MINE)).toBeNull());
    // The seeded deleted message and this one.
    expect(screen.getAllByText('Message supprimé')).toHaveLength(2);
  });

  it('shows a message deleted before as « Message supprimé », without tools, and follows a deletion pushed on the socket', async () => {
    await openGeneral();
    const gone = screen.getAllByText('Message supprimé')[0]?.closest('[data-seq]') as HTMLElement;
    expect(within(gone).queryByRole('toolbar')).toBeNull();
    expect(screen.queryByText(/Oups, ce message/)).toBeNull();
    mock().remove(await idOf('Pause café'));
    await waitFor(() => expect(screen.getAllByText('Message supprimé')).toHaveLength(2));
    expect(screen.queryByText(/Pause café/)).toBeNull();
  });
});

describe('who reacted', () => {
  it('names them in the tooltip, the user last, and counts the ones the server did not name', async () => {
    await openGeneral();
    const chips = screen.getAllByRole('button').filter((b) => b.getAttribute('aria-pressed') !== null);
    const titles = chips.map((c) => (c as HTMLElement).title);
    expect(titles).toContain('Julien Favre et Claire Dubois');
    expect(titles).toContain('Théo Rossier, Claire Dubois et vous');
    expect(titles).toContain('Vous');
  });
});

describe('search results', () => {
  it('opens a result with one « around » request, without reading the pages one by one', async () => {
    const queries: URLSearchParams[] = [];
    server.events.on('request:start', ({ request }) => {
      const u = new URL(request.url);
      if (u.pathname.endsWith(`/conversations/${GENERAL}/messages`)) queries.push(u.searchParams);
    });
    const user = userEvent.setup();
    await renderApp('/chat');
    await screen.findByRole('heading', { level: 1, name: /support|général/ });
    await user.type(screen.getByRole('searchbox', { name: 'Rechercher dans les messages' }), 'planning');
    await user.click(await screen.findByRole('button', { name: /noe tu peux valider le planning/ }));
    await waitFor(() => expect(rowOf(/valider le planning/).className).toMatch(/flash/));
    const around = queries.filter((q) => q.has('around'));
    expect(around).toHaveLength(1);
    expect(queries.filter((q) => q.has('before'))).toEqual([]);
    // A view on older messages says so, and goes back to the latest.
    expect(screen.getByRole('button', { name: 'Revenir au dernier message' })).toBeTruthy();
    server.events.removeAllListeners();
  });

  it('is not in a view of older messages when the page reaches the newest one', async () => {
    const user = userEvent.setup();
    await renderApp('/chat');
    await screen.findByRole('heading', { level: 1, name: /support|général/ });
    await user.type(screen.getByRole('searchbox', { name: 'Rechercher dans les messages' }), 'planning');
    await user.click(await screen.findByRole('button', { name: /noe tu peux valider le planning/ }));
    await screen.findByText(/valider le planning/);
    await user.click(await screen.findByRole('button', { name: 'Revenir au dernier message' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Revenir au dernier message' })).toBeNull(),
    );
  });
});

describe('photos and statuses of the member lists', () => {
  it('draws the avatars from chat.members and the peer, without chat.presence nor chat.profiles', async () => {
    const asked: string[] = [];
    server.events.on('request:start', ({ request }) => {
      const path = new URL(request.url).pathname;
      if (/\/api\/chat\/(presence|profiles)$/.test(path)) asked.push(path);
    });
    await renderApp('/chat');
    const nav = await screen.findByRole('navigation', { name: 'Messagerie de l’organisation' });
    const claire = await within(nav).findByRole('link', { name: /Claire Dubois/ });
    await waitFor(() => expect(within(claire).getByRole('img', { name: 'Absent' })).toBeTruthy());
    await waitFor(() => expect(document.querySelector('img[src^="/api/chat/photos/"]')).toBeTruthy());
    expect(asked).toEqual([]);
    server.events.removeAllListeners();
  });

  it('reads « do not disturb during my events » from chat.me', async () => {
    server.use(
      http.get(`*${route('chat.me').path}`, () =>
        HttpResponse.json({
          org: { id: fx.id(7000), name: 'Atelier Martin' },
          role: 'admin',
          userId: fx.me.id,
          features: { gifs: true, maxAttachmentBytes: 1000 },
          unreadTotal: 0,
          calendarDnd: false,
        }),
      ),
      http.get(`*${route('chat.presenceSettings').path}`, () => HttpResponse.json({}, { status: 500 })),
    );
    await renderApp('/chat');
    await chatProfileReady();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^Noé ?Profil et réglages$/ }));
    await expandStatus(user);
    const item = await screen.findByRole('menuitemcheckbox', {
      name: 'Ne pas déranger pendant mes événements',
    });
    expect(item.getAttribute('aria-checked')).toBe('false');
  });
});
