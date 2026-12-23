// External people (specs/api/chat.md#external-people): what the members see of them, and what they see themselves.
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
  username: name.toLowerCase(),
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
const ID = '00000000-0000-4000-8000-0000000000e1';
const DIRECT = '00000000-0000-4000-8000-0000000000d1';
const direct = (peer: object, name: string) => ({
  id: DIRECT,
  kind: 'direct',
  name,
  createdBy: null,
  peer,
  unread: 0,
  mentioned: false,
  lastReadSeq: '0',
  lastMessageAt: null,
  lastMessage: null,
});
const me = (role: 'admin' | 'member', more: object = {}) => ({
  org: { id: 'o1', name: 'Atelier Martin', role },
  role,
  userId: fx.me.id,
  features: { gifs: false, maxAttachmentBytes: 1000, voiceTranscription: false, rooms: false, ...more },
  calendarDnd: false,
  unreadTotal: 0,
});

describe('external people', () => {
  it('are marked in the people and in the head of their conversation', async () => {
    const visitor = person(ID, 'Visiteur', { external: true });
    get('chat.members', { members: [person(fx.me.id, 'Moi'), visitor] });
    get('chat.conversations', { conversations: [direct(visitor, 'Visiteur')] });
    get('chat.me', me('member'));
    await renderApp('/chat');
    const title = await screen.findByRole('heading', { level: 1, name: 'Visiteur' });
    expect(within(title.parentElement as HTMLElement).getByText('Externe')).toBeTruthy();
    const people = screen.getByRole('list', { name: 'Personnes' });
    expect(within(people).getByText('Externe')).toBeTruthy();
  });

  it('are not proposed for a team by someone who is not an organisation admin', async () => {
    const visitor = person(ID, 'Visiteur', { external: true });
    get('chat.members', { members: [person(fx.me.id, 'Moi'), person('m2', 'Collègue'), visitor] });
    get('chat.conversations', { conversations: [direct(visitor, 'Visiteur')] });
    get('chat.me', me('member'));
    const user = userEvent.setup();
    await renderApp('/chat');
    await screen.findByRole('heading', { level: 1, name: 'Visiteur' });
    await user.click(document.querySelector('[data-create]') as HTMLElement);
    await user.click(await screen.findByRole('menuitem', { name: 'Nouvelle équipe' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('combobox'));
    expect(await within(dialog).findByRole('option', { name: /Collègue/ })).toBeTruthy();
    expect(within(dialog).queryByRole('option', { name: /Visiteur/ })).toBeNull();
  });

  it('see a chat without teams or rooms, may write to the members, and read nothing that names what they are', async () => {
    get('chat.members', { members: [person(fx.me.id, 'Moi'), person('m2', 'Collègue')] });
    get('chat.conversations', { conversations: [] });
    get('chat.bots', { bots: [], channelId: null });
    get('chat.me', me('member', { createChannels: false }));
    const user = userEvent.setup();
    await renderApp('/chat');
    expect(await screen.findByRole('heading', { level: 1, name: 'Aucune discussion ouverte' })).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('list', { name: 'Personnes' })).toBeTruthy());
    expect(screen.queryByRole('list', { name: 'Salons' })).toBeNull();
    expect(screen.queryByText(/Salons|Aucune équipe/)).toBeNull();
    // The one thing they start: a message to someone, found in the search of the column too.
    await user.type(screen.getByRole('searchbox', { name: 'Rechercher' }), 'coll');
    const people = screen.getByRole('list', { name: 'Personnes' });
    expect(await within(people).findByRole('button', { name: /Collègue/ })).toBeTruthy();
    await user.click(document.querySelector('[data-create]') as HTMLElement);
    expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).toEqual(['Nouveau message']);
    await user.click(screen.getByRole('menuitem', { name: 'Nouveau message' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau message direct' });
    expect(within(dialog).getByRole('option', { name: /Collègue/ })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/externe/i);
  });

  it('have no settings to open in a team an administrator put them in', async () => {
    const team = { ...direct({}, 'Chantier'), kind: 'team', peer: null };
    get('chat.members', { members: [person(fx.me.id, 'Moi')] });
    get('chat.conversations', { conversations: [team] });
    get('chat.bots', { bots: [], channelId: null });
    for (const [createChannels, there] of [
      [true, 1],
      [false, 0],
    ] as const) {
      get('chat.me', me('member', { createChannels }));
      const { unmount } = await renderApp('/chat');
      await screen.findByRole('heading', { level: 1, name: /Chantier/ });
      await waitFor(() =>
        expect(screen.queryAllByRole('button', { name: 'Réglages de l’équipe' })).toHaveLength(there),
      );
      unmount();
    }
  });
});
