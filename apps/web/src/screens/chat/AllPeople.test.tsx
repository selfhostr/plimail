// « Personnes » lists everyone the server shows this person (chat.members): the conversations first, then the others
// A to Z, without going through « Nouveau message ».
import { route } from '@plimail/client';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';

const get = (id: string, body: object) =>
  server.use(http.get(`*${route(id as 'chat.me').path}`, () => HttpResponse.json(body)));

const person = (id: string, name: string, more: object = {}) => ({
  id,
  username: name.toLowerCase().replace(/\s/g, ''),
  displayName: name,
  avatarColor: 1,
  role: 'member',
  online: false,
  photoUrl: null,
  status: 'offline',
  customStatus: null,
  jobTitle: null,
  ...more,
});
const uuid = (n: number) => `00000000-0000-4000-8000-${String(900000 + n).padStart(12, '0')}`;
const direct = (peer: { id: string }, name: string, more: object = {}) => ({
  id: uuid(5000 + Number(peer.id.slice(-3))),
  kind: 'direct',
  name,
  createdBy: null,
  peer,
  unread: 0,
  mentioned: false,
  lastReadSeq: '1',
  lastMessageAt: '2026-12-17T08:00:00.000Z',
  lastMessage: {
    seq: '1',
    authorId: peer.id,
    authorName: name,
    excerpt: 'Salut',
    createdAt: '2026-12-17T08:00:00.000Z',
  },
  notifications: 'all',
  hidden: false,
  hasNew: false,
  ...more,
});
const meBody = (more: object = {}) => ({
  org: { id: 'o1', name: 'Atelier Martin', role: 'member' },
  role: 'member',
  userId: fx.me.id,
  features: { gifs: false, maxAttachmentBytes: 1000, voiceTranscription: false, rooms: false, ...more },
  calendarDnd: false,
  unreadTotal: 0,
});
const names = (list: HTMLElement) =>
  within(list)
    .getAllByRole('listitem')
    .map((li) => {
      const row = li.cloneNode(true) as HTMLElement;
      // The initials of the photo are not the name.
      for (const face of row.querySelectorAll('[class*="face"]')) face.remove();
      return row.textContent?.replace(/\d+ message.*$/, '').trim();
    });

const zoe = person(uuid(1), 'Zoé Bard');
const adam = person(uuid(2), 'Adam Zeller');
const bea = person(uuid(3), 'Béa Aubert');
const eve = person(uuid(4), 'Eve Roch', { external: true });
const you = person(fx.me.id, 'Moi');

describe('the people column', () => {
  it('lists the conversations first, then everyone else A to Z, never oneself', async () => {
    get('chat.members', { members: [you, zoe, adam, bea, eve] });
    get('chat.conversations', { conversations: [direct(zoe, 'Zoé Bard')] });
    get('chat.bots', { bots: [], channelId: null });
    get('chat.me', meBody());
    await renderApp('/chat');
    const list = await screen.findByRole('list', { name: 'Personnes' });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(4));
    expect(names(list)).toEqual(['Zoé Bard', 'Adam Zeller', 'Béa Aubert', 'Eve RochExterne']);
    expect(within(list).queryByText('Moi')).toBeNull();
  });

  it('a click on someone with no conversation opens one, at once, with its message field', async () => {
    const user = userEvent.setup();
    get('chat.members', { members: [you, adam] });
    const conversations: object[] = [];
    get('chat.conversations', { conversations });
    server.use(
      http.post(`*${route('chat.openDirect').path}`, () => {
        const conversation = direct(adam, 'Adam Zeller', { lastMessage: null, lastMessageAt: null });
        conversations.push(conversation);
        return HttpResponse.json({ conversation });
      }),
    );
    get('chat.bots', { bots: [], channelId: null });
    get('chat.me', meBody());
    await renderApp('/chat');
    const list = await screen.findByRole('list', { name: 'Personnes' });
    await user.click(await within(list).findByRole('button', { name: /Adam Zeller/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Adam Zeller' })).toBeTruthy();
    expect(await screen.findByRole('textbox', { name: /Écrire/ })).toBeTruthy();
  });

  it('keeps out someone whose conversation is hidden, and finds them by the search', async () => {
    const user = userEvent.setup();
    get('chat.members', { members: [you, adam, bea] });
    get('chat.conversations', { conversations: [direct(adam, 'Adam Zeller', { hidden: true })] });
    get('chat.bots', { bots: [], channelId: null });
    get('chat.me', meBody());
    await renderApp('/chat');
    const list = await screen.findByRole('list', { name: 'Personnes' });
    await within(list).findByRole('button', { name: /Béa/ });
    expect(within(list).queryByText('Adam Zeller')).toBeNull();
    await user.type(screen.getByRole('searchbox', { name: 'Rechercher' }), 'adam');
    expect(
      await within(screen.getByRole('list', { name: 'Personnes' })).findByRole('button', { name: /Adam/ }),
    ).toBeTruthy();
  });

  it('shows the first fifty, then everyone on a button; the search finds all of them', async () => {
    const user = userEvent.setup();
    const crowd = Array.from({ length: 120 }, (_, i) =>
      person(uuid(100 + i), `Gens ${String(i).padStart(3, '0')}`),
    );
    get('chat.members', { members: [you, ...crowd] });
    get('chat.conversations', { conversations: [] });
    get('chat.bots', { bots: [], channelId: null });
    get('chat.me', meBody());
    await renderApp('/chat');
    const list = await screen.findByRole('list', { name: 'Personnes' });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(50));
    await user.type(screen.getByRole('searchbox', { name: 'Rechercher' }), 'Gens 11');
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(10));
    await user.clear(screen.getByRole('searchbox', { name: 'Rechercher' }));
    await user.click(await screen.findByRole('button', { name: 'Voir tout le monde (120)' }));
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(120));
    expect(screen.queryByRole('button', { name: /Voir tout le monde/ })).toBeNull();
  });

  it('an empty conversation that is not open is not a conversation: its person is among the others', async () => {
    get('chat.members', { members: [you, zoe, adam, bea] });
    get('chat.conversations', {
      // The first is the one that opens by itself.
      conversations: [
        direct(zoe, 'Zoé Bard'),
        direct(bea, 'Béa Aubert', { lastMessage: null, lastMessageAt: null }),
      ],
    });
    get('chat.bots', { bots: [], channelId: null });
    get('chat.me', meBody());
    await renderApp('/chat');
    const list = await screen.findByRole('list', { name: 'Personnes' });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(3));
    expect(within(list).queryAllByRole('link')).toHaveLength(1);
    expect(names(list)).toEqual(['Zoé Bard', 'Adam Zeller', 'Béa Aubert']);
  });
});
