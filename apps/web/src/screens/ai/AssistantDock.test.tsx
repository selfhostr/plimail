// The Assistant column: at the right of every screen, opened from the first entry of the AI menu, it talks about
// the message open, one conversation per message, and turns an answer into a reply only on its button.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { chatRequests, setChatPace } from '../../mocks/aiChat.ts';
import { resetAiMock, savedConversations } from '../../mocks/aiFixtures.ts';
import { id } from '../../mocks/fixtures.ts';
import * as mail from '../../mocks/mailFixtures.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { currentSession, useCompose } from '../compose/store.ts';
import { DOCK_MAX_CONVERSATIONS, loadConversation, resetDock, saveConversation } from './dock.ts';

const thread = id(7001);
const opener = id(7003);

const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 900 });
  Element.prototype.scrollTo ??= () => {};
  // A reply opens Écrire, whose editor asks for the caret's coordinates jsdom does not lay out.
  Range.prototype.getClientRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  document.elementFromPoint = () => null;
});
afterAll(() => {
  if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
});

beforeEach(() => {
  resetAiMock({}, 0);
  mail.resetMailMock();
  resetDock();
  chatRequests.length = 0;
  setChatPace(0);
  useCompose.setState({ sessions: [] });
});
afterEach(() => setChatPace(10));

const reading = () => screen.getByRole('region', { name: 'Lecture' });
const dock = () => screen.findByRole('region', { name: 'Assistant' });
const field = (panel: HTMLElement) =>
  within(panel).getByRole('textbox', { name: 'Votre demande à l’assistant' });

async function openOn(path: string) {
  const view = await renderApp(path);
  await within(reading()).findByRole('heading', { name: 'Re: shadow run G3' });
  // No Assistant button of its own: the column is the first entry of the AI menu.
  expect(within(reading()).queryByRole('button', { name: 'Assistant' })).toBeNull();
  const toggle = await within(reading()).findByRole('button', { name: 'Assistant IA' });
  await userEvent.click(toggle);
  const menu = await screen.findByRole('dialog', { name: 'Assistant IA' });
  const first = (await within(menu).findAllByRole('menuitem'))[0] as HTMLElement;
  expect(first.textContent).toMatch(/^❝Assistant/);
  await userEvent.click(first);
  const panel = await dock();
  expect(panel.id).toBe('assistant-dock');
  return { ...view, panel, toggle };
}

describe('the Assistant column', () => {
  it('opens beside the reading pane, outside it, and the server reads the open message', async () => {
    const { panel } = await openOn(`/mail?m=${thread}`);
    expect(reading().contains(panel)).toBe(false);
    expect(panel.textContent).toContain('À propos de « Re: shadow run G3 »');
    expect(panel.textContent).toContain('Le texte part chez Mistral AI.');
    await waitFor(() => expect(document.activeElement).toBe(field(panel)));
    await userEvent.type(field(panel), 'Résume ce fil{Enter}');
    await within(panel).findByText(/Je lis le message ouvert et son fil/);
    expect(chatRequests).toEqual([
      {
        messages: [{ role: 'user', content: 'Résume ce fil' }],
        context: { draft: null, replyTo: null, message: { messageId: thread } },
      },
    ]);
  });

  it('keeps one conversation per message: another message starts afresh, coming back finds it', async () => {
    const { panel, router } = await openOn(`/mail?m=${thread}`);
    await userEvent.type(field(panel), 'Résume ce fil{Enter}');
    await within(panel).findByText(/Je lis le message ouvert et son fil/);

    await act(() => router.history.push(`/mail?m=${opener}`));
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Assistant' }).textContent).not.toMatch(/Résumé du fil/),
    );
    const other = screen.getByRole('region', { name: 'Assistant' });
    // Moving through the list does not pull the caret into the column.
    expect(document.activeElement).not.toBe(field(other));
    await userEvent.type(field(other), 'Propose une réponse{Enter}');
    await within(other).findByRole('button', { name: 'Répondre avec ce texte' });
    expect(chatRequests.at(-1)?.context.message).toEqual({ messageId: opener });
    expect(chatRequests.at(-1)?.messages).toHaveLength(1);

    await act(() => router.history.push(`/mail?m=${thread}`));
    const back = screen.getByRole('region', { name: 'Assistant' });
    await within(back).findByText(/Résumé du fil/);
    expect(within(back).queryByText(/Je valide/)).toBeNull();
    // The conversation goes on: the next request carries what was said about this message.
    await userEvent.type(field(back), 'Et pour moi ?{Enter}');
    await waitFor(() =>
      expect(chatRequests.at(-1)?.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']),
    );

    // Nouvelle conversation forgets it.
    await within(back).findAllByRole('button', { name: 'Répondre avec ce texte' });
    await userEvent.click(within(back).getByRole('button', { name: 'Nouvelle conversation' }));
    expect(within(back).queryByText(/Résumé du fil/)).toBeNull();
    expect(loadConversation(thread)).toEqual([]);
  });

  it('turns an answer into a reply to the open message only on its button', async () => {
    const { panel } = await openOn(`/mail?m=${thread}`);
    await userEvent.type(field(panel), 'Propose une réponse{Enter}');
    const reply = await within(panel).findByRole('button', { name: 'Répondre avec ce texte' });
    expect(currentSession()).toBeNull();
    await userEvent.click(reply);
    const session = currentSession();
    expect(session?.mode).toBe('reply');
    expect(session?.messageId).toBe(thread);
    expect(session?.prefill?.text).toBe('Bonjour,\n\nJe valide, vous pouvez lancer ce soir.\n\nMerci,');
    expect(within(panel).getByRole('status').textContent).toBe('Réponse ouverte dans Écrire.');
  });

  it('closes on Échap and gives the caret back to its button', async () => {
    const { panel, toggle } = await openOn(`/mail?m=${thread}`);
    fireEvent.keyDown(field(panel), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Assistant' })).toBeNull());
    expect(document.activeElement).toBe(toggle);
  });

  it('opens from any screen with Ctrl J, and with no message open sends nothing of the mailbox', async () => {
    await renderApp('/contacts');
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    const panel = await dock();
    await within(panel).findByText(/Aucun mail ouvert/);
    await userEvent.type(field(panel), 'Aide-moi à écrire un mail{Enter}');
    await within(panel).findByText(/je réponds à votre question seule/);
    expect(chatRequests[0]?.context).toEqual({ draft: null, replyTo: null, message: null });
    await userEvent.click(within(panel).getByRole('button', { name: 'Nouveau mail avec ce texte' }));
    expect(currentSession()?.mode).toBe('new');
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Assistant' })).toBeNull());
  });

  it('says what is wrong when the assistant is off, and sends nothing', async () => {
    resetAiMock({ enabled: false }, 0);
    await renderApp(`/mail?m=${thread}`);
    await within(reading()).findByRole('heading', { name: 'Re: shadow run G3' });
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    const panel = await dock();
    await within(panel).findByText(/désactivé/);
    expect(panel.textContent).toContain("L'assistant IA est désactivé : rien n'est envoyé.");
    expect(within(panel).getByRole('link', { name: 'Activer dans les réglages' })).toBeTruthy();
    expect(within(panel).queryByRole('textbox')).toBeNull();
    expect(chatRequests).toHaveLength(0);
  });

  it('is not offered where the instance offers no assistant', async () => {
    resetAiMock({ enabled: false, providers: [] }, 0);
    await renderApp(`/mail?m=${thread}`);
    await within(reading()).findByRole('heading', { name: 'Re: shadow run G3' });
    await userEvent.click(await within(reading()).findByRole('button', { name: 'Assistant IA' }));
    const menu = await screen.findByRole('dialog', { name: 'Assistant IA' });
    await within(menu).findByText("L'assistant IA est désactivé par l'administrateur.");
    expect(within(menu).queryByRole('menuitem')).toBeNull();
    expect(screen.queryByRole('button', { name: "Chercher avec l'IA" })).toBeNull();
  });
});

describe('the memory of the conversations', () => {
  it('keeps the newest ones only, per user and per message, and forgets an emptied one', () => {
    for (let i = 0; i <= DOCK_MAX_CONVERSATIONS; i++) {
      saveConversation(`m${i}`, [{ role: 'user', content: String(i) }]);
    }
    expect(loadConversation('m0')).toEqual([]);
    expect(loadConversation(`m${DOCK_MAX_CONVERSATIONS}`)).toHaveLength(1);
    saveConversation('m1', []);
    expect(loadConversation('m1')).toEqual([]);
  });
});

describe('the history of the conversations', () => {
  const history = (panel: HTMLElement) => within(panel).getByRole('button', { name: 'Historique' });

  it('saves a conversation once answered, lists it, and reopens it after a reload', async () => {
    const { panel } = await openOn(`/mail?m=${thread}`);
    await userEvent.type(field(panel), 'Résume ce fil{Enter}');
    await within(panel).findByText(/Je lis le message ouvert et son fil/);
    await waitFor(() => expect(savedConversations.size).toBe(1));
    const saved = [...savedConversations.values()][0];
    expect(saved?.title).toBe('Résume ce fil');
    expect(saved?.messages.map((m) => m.role)).toEqual(['user', 'assistant']);

    // The next message replaces the messages of the same conversation: nothing is duplicated.
    await userEvent.type(field(panel), 'Et pour moi ?{Enter}');
    await waitFor(() => expect(saved && savedConversations.get(saved.id)?.messages).toHaveLength(4));
    expect(savedConversations.size).toBe(1);

    // Starting over forgets the conversation of the tab, not the history: the list reopens it.
    await userEvent.click(within(panel).getByRole('button', { name: 'Nouvelle conversation' }));
    await userEvent.click(history(panel));
    await userEvent.click(await within(panel).findByRole('button', { name: /^Résume ce fil/ }));
    await within(panel).findAllByText(/Je lis le message ouvert et son fil/);
    expect(within(panel).getAllByText('Vous')).toHaveLength(2);
    // It goes on: the next request carries what was said, and replaces the same saved conversation.
    await userEvent.type(field(panel), 'Merci{Enter}');
    await waitFor(() => expect(chatRequests.at(-1)?.messages).toHaveLength(5));
    await waitFor(() => expect(saved && savedConversations.get(saved.id)?.messages).toHaveLength(6));
    expect(savedConversations.size).toBe(1);
  });

  it('starts a new conversation, and deletes one or all of them', async () => {
    const { panel } = await openOn(`/mail?m=${thread}`);
    await userEvent.type(field(panel), 'Première question{Enter}');
    await within(panel).findByText(/Je lis le message ouvert et son fil/);
    await waitFor(() => expect(savedConversations.size).toBe(1));

    await userEvent.click(history(panel));
    await userEvent.click(within(panel).getByRole('button', { name: 'Nouvelle conversation' }));
    expect(within(panel).queryByText('Vous')).toBeNull();
    await userEvent.type(field(panel), 'Deuxième question{Enter}');
    await waitFor(() => expect(savedConversations.size).toBe(2));
    expect(chatRequests.at(-1)?.messages).toHaveLength(1);

    await userEvent.click(history(panel));
    const list = await within(panel).findByRole('list', { name: 'Conversations précédentes' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    await userEvent.click(within(list).getByRole('button', { name: /Supprimer la conversation : Première/ }));
    await waitFor(() => expect(savedConversations.size).toBe(1));
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(1));

    await userEvent.click(within(panel).getByRole('button', { name: 'Supprimer toutes les conversations' }));
    await within(panel).findByText('Aucune conversation enregistrée.');
    expect(savedConversations.size).toBe(0);
  });
});
