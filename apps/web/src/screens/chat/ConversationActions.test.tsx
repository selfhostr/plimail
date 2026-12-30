// What the menu of a conversation does besides muting and hiding (specs/api/chat.md#chatmarkunread and after), against
// the mock server: read and unread again, leaving or deleting a team, deleting a direct message for oneself, and what
// this page keeps of a conversation that is gone.
import { applyEvent } from '@plimail/client';
import { WsServerEvent } from '@plimail/contract';
import { act, configure, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setChatBroadcaster, setConversationCreator, setMyChatRole } from '../../mocks/chat.ts';
import * as fx from '../../mocks/fixtures.ts';
import { resetPreferences } from '../../mocks/handlers.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';

const SUPPORT = fx.id(7101);
const GENERAL = fx.id(7102);
const CLAIRE = fx.id(7201);
const SOMEONE_ELSE = fx.id(9999);

let sent: string[] = [];
const record = ({ request }: { request: Request }) => {
  if (request.method !== 'GET') sent.push(`${request.method} ${new URL(request.url).pathname}`);
};

configure({ asyncUtilTimeout: 10_000 });
beforeAll(() => import('./ConversationMenu.tsx'));
beforeEach(() => {
  resetPreferences();
  sent = [];
  server.events.on('request:start', record);
});
afterEach(() => {
  server.events.removeListener('request:start', record);
  delete (globalThis as { __mockNoConversationActions?: boolean }).__mockNoConversationActions;
  setChatBroadcaster(() => {});
});

async function openChat(id: string) {
  const app = await renderApp(`/chat?c=${id}`);
  setChatBroadcaster((message) => {
    void applyEvent(app.queryClient, WsServerEvent.parse(JSON.parse(message)));
  });
  return app;
}
const list = async (name: 'Salons' | 'Personnes') => {
  const found = await screen.findByRole('list', { name });
  await within(found).findAllByRole('link');
  return found;
};
/** Opens the menu of a row by its « … » and says its entries. */
async function menuOf(user: ReturnType<typeof userEvent.setup>, where: HTMLElement, name: string) {
  await user.click(within(where).getByRole('button', { name: `Actions pour ${name}` }));
  return screen.findByRole('menu', { name: `Actions pour ${name}` });
}
const entries = (menu: HTMLElement) =>
  within(menu)
    .queryAllByRole('menuitem')
    .map((i) => i.textContent);
const unreadOnServer = async (id: string) => {
  const res = await fetch('/api/chat/conversations');
  const { conversations } = (await res.json()) as { conversations: { id: string; unread: number }[] };
  return conversations.find((c) => c.id === id)?.unread;
};
const openId = (router: { state: { location: { search: unknown } } }) =>
  (router.state.location.search as { c?: string }).c;
type App = Awaited<ReturnType<typeof renderApp>>;
const kept = (app: App, id: string) =>
  app.queryClient.getQueriesData({ queryKey: ['chat.messages', { id }] }).filter(([, data]) => data).length;

describe('read and unread', () => {
  it('closes the conversation on screen before marking it unread, and opens none in its place', async () => {
    const user = userEvent.setup();
    const { router } = await openChat(GENERAL);
    const teams = await list('Salons');
    await waitFor(async () => expect(await unreadOnServer(GENERAL)).toBe(0));
    await waitFor(() =>
      expect(within(teams).getByRole('link', { name: /général/ }).textContent).not.toMatch(/non lu/),
    );
    const menu = await menuOf(user, teams, 'général');
    await user.click(within(menu).getByRole('menuitem', { name: 'Marquer comme non lu' }));
    await waitFor(() =>
      expect(within(teams).getByRole('link', { name: /général/ }).textContent).toMatch(/non lu/),
    );
    expect(sent).toContain(`POST /api/chat/conversations/${GENERAL}/unread`);
    // général is the first of the list: the one an empty address would open and read.
    await act(() => new Promise((r) => setTimeout(r, 300)));
    expect(router.state.location.pathname).toBe('/chat');
    expect(openId(router)).toBeUndefined();
    expect(await unreadOnServer(GENERAL)).toBeGreaterThan(0);
  });

  it('marks read, then unread, one that is not on screen, without leaving the open one', async () => {
    const user = userEvent.setup();
    const { router } = await openChat(GENERAL);
    const people = await list('Personnes');
    let menu = await menuOf(user, people, 'Claire Dubois');
    expect(entries(menu)).not.toContain('Marquer comme non lu');
    await user.click(within(menu).getByRole('menuitem', { name: 'Marquer comme lu' }));
    await waitFor(async () => expect(await unreadOnServer(CLAIRE)).toBe(0));
    await waitFor(() =>
      expect(within(people).getByRole('link', { name: /Claire/ }).textContent).not.toMatch(/non lu/),
    );
    menu = await menuOf(user, people, 'Claire Dubois');
    await user.click(within(menu).getByRole('menuitem', { name: 'Marquer comme non lu' }));
    await waitFor(async () => expect(await unreadOnServer(CLAIRE)).toBeGreaterThan(0));
    expect(openId(router)).toBe(GENERAL);
  });

  it('marks a team read from its menu', async () => {
    const user = userEvent.setup();
    await openChat(GENERAL);
    const teams = await list('Salons');
    const menu = await menuOf(user, teams, 'support');
    await user.click(within(menu).getByRole('menuitem', { name: 'Marquer comme lu' }));
    await waitFor(async () => expect(await unreadOnServer(SUPPORT)).toBe(0));
  });

  it('is not offered when the last message is the user’s own', async () => {
    const user = userEvent.setup();
    await fetch(`/api/chat/conversations/${SUPPORT}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'de moi' }),
    });
    await openChat(GENERAL);
    const teams = await list('Salons');
    expect(entries(await menuOf(user, teams, 'support'))).not.toContain('Marquer comme non lu');
  });
});

describe('who is offered what', () => {
  it.each([
    ['an organisation admin', 'admin', SOMEONE_ELSE, ['Supprimer le salon']],
    ['a member', 'member', SOMEONE_ELSE, ['Quitter le salon']],
    ['its creator', 'member', fx.me.id, ['Quitter le salon', 'Supprimer le salon']],
  ] as const)('%s, on a team', async (_, role, creator, expected) => {
    const user = userEvent.setup();
    setMyChatRole(role);
    setConversationCreator(SUPPORT, creator);
    await openChat(GENERAL);
    const menu = await menuOf(user, await list('Salons'), 'support');
    expect(entries(menu).filter((e) => /salon/.test(e ?? ''))).toEqual(expected);
  });

  it('nothing new on a server that cannot', async () => {
    const user = userEvent.setup();
    (globalThis as { __mockNoConversationActions?: boolean }).__mockNoConversationActions = true;
    setMyChatRole('member');
    setConversationCreator(SUPPORT, fx.me.id);
    await openChat(GENERAL);
    const team = await menuOf(user, await list('Salons'), 'support');
    expect(entries(team).join()).not.toMatch(/salon|Marquer/);
    await user.keyboard('{Escape}');
    const person = await menuOf(user, await list('Personnes'), 'Claire Dubois');
    expect(entries(person)).toEqual(['Envoyer un message', 'Marquer comme lu', 'Masquer']);
  });
});

describe('leaving and deleting', () => {
  it('leaves a team after a confirmation: off the list and the screen, nothing of it kept', async () => {
    const user = userEvent.setup();
    setMyChatRole('member');
    const app = await openChat(SUPPORT);
    const teams = await list('Salons');
    await waitFor(() => expect(kept(app, SUPPORT)).toBeGreaterThan(0));
    let menu = await menuOf(user, teams, 'support');
    await user.click(within(menu).getByRole('menuitem', { name: 'Quitter le salon' }));
    let dialog = await screen.findByRole('alertdialog', { name: 'Quitter ce salon ?' });
    expect(dialog.textContent).toMatch(/Seule une personne du salon pourra vous y remettre/);
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(sent.filter((s) => s.endsWith('/leave'))).toEqual([]);

    menu = await menuOf(user, teams, 'support');
    await user.click(within(menu).getByRole('menuitem', { name: 'Quitter le salon' }));
    dialog = await screen.findByRole('alertdialog', { name: 'Quitter ce salon ?' });
    await user.click(within(dialog).getByRole('button', { name: 'Quitter' }));
    await waitFor(() => expect(within(teams).queryByRole('link', { name: /support/ })).toBeNull());
    expect(sent).toContain(`POST /api/chat/teams/${SUPPORT}/leave`);
    expect(app.router.state.location.pathname).toBe('/chat');
    expect(openId(app.router)).not.toBe(SUPPORT);
    expect(kept(app, SUPPORT)).toBe(0);
  });

  it('deletes a team from its row, with the confirmation of its settings', async () => {
    const user = userEvent.setup();
    await openChat(GENERAL);
    const teams = await list('Salons');
    const menu = await menuOf(user, teams, 'support');
    await user.click(within(menu).getByRole('menuitem', { name: 'Supprimer le salon' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Supprimer l’équipe' });
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(within(teams).queryByRole('link', { name: /support/ })).toBeNull());
    expect(sent).toContain(`DELETE /api/chat/teams/${SUPPORT}`);
  });

  it('deletes a direct message for oneself: what was read does not come back with the person', async () => {
    const user = userEvent.setup();
    const app = await openChat(CLAIRE);
    const people = await list('Personnes');
    await waitFor(() => expect(kept(app, CLAIRE)).toBeGreaterThan(0));
    const menu = await menuOf(user, people, 'Claire Dubois');
    await user.click(within(menu).getByRole('menuitem', { name: 'Supprimer la discussion' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Supprimer cette discussion ?' });
    expect(dialog.textContent).toMatch(/pour vous seulement/);
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(within(people).queryByRole('link', { name: /Claire/ })).toBeNull());
    expect(sent).toContain(`DELETE /api/chat/directs/${CLAIRE}`);
    expect(openId(app.router)).not.toBe(CLAIRE);
    expect(kept(app, CLAIRE)).toBe(0);
    await user.click(within(people).getByRole('button', { name: /Claire Dubois/ }));
    await waitFor(() => expect(openId(app.router)).toBe(CLAIRE));
  });

  it('drops what was kept of a team that another tab took away, and leaves it', async () => {
    const app = await openChat(SUPPORT);
    const teams = await list('Salons');
    await waitFor(() => expect(kept(app, SUPPORT)).toBeGreaterThan(0));
    await fetch(`/api/chat/teams/${SUPPORT}`, { method: 'DELETE' });
    await act(() => applyEvent(app.queryClient, { type: 'chat', kind: 'conversations' }));
    await waitFor(() => expect(within(teams).queryByRole('link', { name: /support/ })).toBeNull());
    await waitFor(() => expect(openId(app.router)).not.toBe(SUPPORT));
    expect(kept(app, SUPPORT)).toBe(0);
  });
});
