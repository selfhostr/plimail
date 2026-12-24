// The Assistant column: at the right of every screen, opened from the Assistant button of the left column, it talks
// about the message open, keeps one conversation whatever it is about, and turns an answer into a reply only on its
// button.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { chatRequests, setChatPace } from '../../mocks/aiChat.ts';
import { resetAiMock, savedConversations } from '../../mocks/aiFixtures.ts';
import { id } from '../../mocks/fixtures.ts';
import * as mail from '../../mocks/mailFixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { currentSession, useCompose } from '../compose/store.ts';
import { loadConversation, resetDock, saveConversation } from './conversation.ts';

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

const sidebarName = /^Assistant(?! IA)/;
const reading = () => screen.getByRole('region', { name: 'Lecture' });
const dock = () => screen.findByRole('region', { name: 'Assistant' });
const field = (panel: HTMLElement) =>
  within(panel).getByRole('textbox', { name: 'Votre demande à l’assistant' });

async function openOn(path: string) {
  const view = await renderApp(path);
  await within(reading()).findByRole('heading', { name: 'Re: shadow run G3' });
  // The reader's button is its AI actions; the conversation opens from the button of the left column.
  const toggle = await screen.findByRole('button', { name: sidebarName });
  await userEvent.click(toggle);
  const panel = await dock();
  expect(panel.id).toBe('assistant-dock');
  return { ...view, panel, toggle };
}

/** The card of what goes with the next question. */
const card = (panel: HTMLElement) =>
  within(panel).queryByRole('group', { name: 'Envoyé avec votre demande' });
/** The buttons of the empty conversation. */
const starters = (panel: HTMLElement) =>
  within(within(panel).getByRole('list'))
    .getAllByRole('button')
    .map((b) => b.textContent);
const NOTHING = [
  'Quels mails attendent une réponse ?',
  'Résumer mes mails non lus',
  'Que contient ma semaine ?',
  'Écrire un mail',
];
/** Without a draft the model may look into the calendar, in the zone of the agenda. */
const CALENDAR = { calendar: true, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };

/** The actions run (`ai.run`) from now on. */
function runsOf(): unknown[] {
  const ran: unknown[] = [];
  server.events.on('request:start', async ({ request }) => {
    if (new URL(request.url).pathname === '/api/ai/run') ran.push(await request.clone().json());
  });
  return ran;
}
afterEach(() => server.events.removeAllListeners());

describe('the Assistant column', () => {
  it('opens beside the reading pane, outside it, and the server reads the open message', async () => {
    const { panel } = await openOn(`/mail?m=${thread}`);
    expect(reading().contains(panel)).toBe(false);
    // The open mail goes with the question: its subject, its sender and its time, in the box of the field.
    expect(card(panel)?.textContent).toMatch(/^Re: shadow run G3Mathieu.*, /);
    // The earlier mails of its conversation go too, and it says so.
    await waitFor(() => expect(card(panel)?.textContent).toContain('avec les mails précédents'));
    // Where the text goes is said in the settings, not in the panel.
    expect(panel.textContent).not.toMatch(/part chez|reste sur ce serveur/);
    await waitFor(() => expect(document.activeElement).toBe(field(panel)));
    await userEvent.type(field(panel), 'Résume ce fil{Enter}');
    await within(panel).findByText(/Je lis le message ouvert et son fil/);
    expect(chatRequests).toEqual([
      {
        messages: [{ role: 'user', content: 'Résume ce fil' }],
        context: { draft: null, replyTo: null, message: { messageId: thread }, ...CALENDAR },
      },
    ]);
  });

  it('keeps one conversation whatever message is open, and reads the message selected at each request', async () => {
    const { panel, router } = await openOn(`/mail?m=${thread}`);
    await userEvent.type(field(panel), 'Résume ce fil{Enter}');
    await within(panel).findByText(/Je lis le message ouvert et son fil/);

    await act(() => router.history.push(`/mail?m=${opener}`));
    const same = await dock();
    // The history is the same: what was said is still there, and the caret stays where it was.
    await within(same).findByText(/Résumé du fil/);
    expect(document.activeElement).toBe(field(same));
    await userEvent.type(field(same), 'Et celui-ci ?{Enter}');
    await waitFor(() => expect(chatRequests).toHaveLength(2));
    expect(chatRequests.at(-1)?.context.message).toEqual({ messageId: opener });
    expect(chatRequests.at(-1)?.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);

    // Nouvelle conversation forgets it, for every message.
    await userEvent.click(within(await dock()).getByRole('button', { name: 'Nouvelle conversation' }));
    expect(within(await dock()).queryByText(/Résumé du fil/)).toBeNull();
    expect(loadConversation()).toEqual([]);
  });

  it('shows the mail on the question it went with, again after a reload, and names it in what follows', async () => {
    const { panel, router } = await openOn(`/mail?m=${thread}`);
    await userEvent.type(field(panel), 'Résume ce fil{Enter}');
    await within(panel).findByText(/Je lis le message ouvert et son fil/);
    const log = () => screen.getByRole('log', { name: 'Conversation avec l’assistant' });
    const tiles = () => within(log()).queryAllByRole('link', { name: /shadow run G3/ });
    expect(tiles()).toHaveLength(1);
    expect(tiles()[0]?.getAttribute('href')).toContain(`m=${thread}`);
    // Each question says what it was about.
    await userEvent.type(field(panel), 'Et pour moi ?{Enter}');
    await waitFor(() => expect(chatRequests).toHaveLength(2));
    expect(tiles()).toHaveLength(2);
    expect(chatRequests[1]?.messages[0]?.content).toMatch(/^Résume ce fil\n\n\[Mail: .*shadow run G3\]$/);
    expect(chatRequests[1]?.messages.at(-1)?.content).toBe('Et pour moi ?');
    // The saved conversation has it too.
    await waitFor(() => expect([...savedConversations.values()][0]?.messages).toHaveLength(4));
    await act(() => router.history.push('/contacts'));
    const again = await dock();
    await userEvent.click(within(again).getByRole('button', { name: 'Nouvelle conversation' }));
    expect(tiles()).toHaveLength(0);
    await userEvent.click(within(again).getByRole('button', { name: 'Conversations' }));
    await userEvent.click(await within(again).findByRole('button', { name: /^Résume ce fil/ }));
    await waitFor(() => expect(tiles()).toHaveLength(2));
  });

  it('asks without the mail once its card is removed, until another mail is opened', async () => {
    const { panel, router } = await openOn(`/mail?m=${thread}`);
    await userEvent.click(within(panel).getByRole('button', { name: 'Retirer « Re: shadow run G3 »' }));
    expect(card(panel)).toBeNull();
    expect(document.activeElement).toBe(field(panel));
    // What is offered is no longer about it either.
    await waitFor(() => expect(starters(panel)).toEqual(NOTHING));
    await userEvent.type(field(panel), 'Bonjour{Enter}');
    await waitFor(() => expect(chatRequests).toHaveLength(1));
    expect(chatRequests[0]?.context.message).toBeNull();
    expect(chatRequests[0]?.messages).toEqual([{ role: 'user', content: 'Bonjour' }]);
    expect(within(panel).queryByRole('link', { name: /shadow run/ })).toBeNull();
    // Closed and opened again, the same mail stays out; another one is in.
    await act(() => router.history.push('/mail'));
    await act(() => router.history.push(`/mail?m=${thread}`));
    await within(reading()).findByRole('heading', { name: 'Re: shadow run G3' });
    expect(card(await dock())).toBeNull();
    await act(() => router.history.push(`/mail?m=${opener}`));
    await waitFor(() => expect(card(panel)?.textContent).toContain('shadow run'));
    await act(() => router.history.push('/mail'));
    await waitFor(() => expect(card(panel)).toBeNull());
  });

  it('offers what can be done with a mail, and answers with the action of its own, not a question', async () => {
    const { panel } = await openOn(`/mail?m=${thread}`);
    const list = within(panel).getByRole('list', { name: 'Que faire de ce mail ?' });
    expect(starters(panel)).toEqual([
      'Résumer',
      'Écrire une réponse',
      'Trouver les tâches',
      'Ajouter à l’agenda',
      'Traduire',
    ]);
    const ran = runsOf();
    await userEvent.click(within(list).getByRole('button', { name: 'Résumer' }));
    const answer = await within(panel).findByRole('button', { name: 'Répondre' });
    expect(ran).toEqual([{ action: 'summarize', messageId: thread }]);
    expect(chatRequests).toHaveLength(0);
    expect(within(panel).queryByRole('list', { name: 'Que faire de ce mail ?' })).toBeNull();
    await userEvent.click(answer);
    expect(currentSession()).toMatchObject({ mode: 'reply', messageId: thread });
    expect(currentSession()?.prefill).toBeUndefined();
    // What follows goes to the chat, with what was said.
    await userEvent.type(field(panel), 'Et ensuite ?{Enter}');
    await waitFor(() => expect(chatRequests).toHaveLength(1));
    expect(chatRequests[0]?.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
  });

  it('finds the tasks with their real button, which stays done when the panel opens again', async () => {
    const { panel, toggle } = await openOn(`/mail?m=${thread}`);
    await userEvent.click(within(panel).getByRole('button', { name: 'Trouver les tâches' }));
    const create = await within(panel).findByRole('button', { name: 'Créer 3 tâches' });
    await waitFor(() => expect(create.hasAttribute('disabled')).toBe(false));
    await userEvent.click(create);
    await within(panel).findByText('3 tâches créées.');
    await userEvent.click(toggle);
    await userEvent.click(toggle);
    const again = await dock();
    expect(within(again).getByText('3 tâches créées.')).toBeTruthy();
    expect(within(again).queryByRole('button', { name: /^Créer/ })).toBeNull();
    // Its saved copy, and what the model is told of it, is in words.
    await waitFor(() => expect(savedConversations.size).toBe(1));
    expect([...savedConversations.values()][0]?.messages[1]?.content).toContain(
      '- Vérifier le désabonnement',
    );
  });

  it('proposes the event of a mail to add to the agenda', async () => {
    const { panel } = await openOn(`/mail?m=${thread}`);
    const ran = runsOf();
    await userEvent.click(within(panel).getByRole('button', { name: 'Ajouter à l’agenda' }));
    const add = await within(panel).findByRole('button', { name: "Ajouter à l'agenda" });
    expect(ran[0]).toMatchObject({ action: 'event', messageId: thread });
    await waitFor(() => expect(add.hasAttribute('disabled')).toBe(false));
    await userEvent.click(add);
    await within(panel).findByText("Ajouté à l'agenda.");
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
    expect(within(panel).getAllByRole('status').at(-1)?.textContent).toBe('Réponse ouverte dans Écrire.');
  });

  it('shows the mails the answer cites as links that open them, and never a link for an unknown mark', async () => {
    const { panel } = await openOn(`/mail?m=${thread}`);
    await userEvent.type(field(panel), 'Cite le mail du lancement{Enter}');
    await within(panel).findByText(/Le lancement est validé/);
    // The first link names the mail of the question; the other is the citation of the answer.
    const link = within(panel).getAllByRole('link', { name: /shadow run G3/ })[1] as HTMLElement;
    expect(link.getAttribute('href')).toContain(`m=${thread}`);
    // Sender, subject and date, in the chip.
    expect(link.textContent).toMatch(/shadow run G3/);
    expect(within(panel).getAllByRole('link')).toHaveLength(2);
    // The raw marks are gone: the known one became the link, the unknown one is dropped.
    expect(panel.textContent).not.toMatch(/\[m\d+\]/);
    expect(panel.textContent).toContain('Le lancement est validé');
    // What is sent back for the next question names the mail, not a ref that means nothing now.
    await userEvent.type(field(panel), 'Merci{Enter}');
    await waitFor(() => expect(chatRequests).toHaveLength(2));
    const sent = chatRequests[1]?.messages[1]?.content ?? '';
    expect(sent).not.toMatch(/\[m\d+\]/);
    expect(sent).toContain('shadow run G3');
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
    // No message open: nothing joined, and the questions offered are not about one.
    expect(card(panel)).toBeNull();
    expect(panel.textContent).not.toMatch(/ce mail|part chez/);
    await within(panel).findByRole('textbox', { name: 'Votre demande à l’assistant' });
    await waitFor(() => expect(starters(panel)).toEqual(NOTHING));
    // "Écrire un mail" starts the question, for the user to finish: nothing is asked yet.
    await userEvent.click(within(panel).getByRole('button', { name: 'Écrire un mail' }));
    expect((field(panel) as HTMLTextAreaElement).value).toBe('Écris un mail à ');
    expect(document.activeElement).toBe(field(panel));
    expect(chatRequests).toHaveLength(0);
    await userEvent.type(field(panel), 'Léa{Enter}');
    await within(panel).findByText(/je réponds à votre question seule/);
    expect(chatRequests[0]?.context).toEqual({ draft: null, replyTo: null, message: null, ...CALENDAR });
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

  it('says so where the instance offers no assistant, and sends nothing', async () => {
    resetAiMock({ enabled: false, providers: [] }, 0);
    await renderApp(`/mail?m=${thread}`);
    await within(reading()).findByRole('heading', { name: 'Re: shadow run G3' });
    await userEvent.click(await screen.findByRole('button', { name: sidebarName }));
    const panel = await dock();
    await within(panel).findByText("L'assistant IA est désactivé par l'administrateur.");
    expect(within(panel).queryByRole('textbox')).toBeNull();
    expect(chatRequests).toHaveLength(0);
  });
});

describe('the memory of the conversations', () => {
  it('is one conversation for every context, and forgets it once emptied', () => {
    saveConversation([{ role: 'user', content: 'a' }]);
    expect(loadConversation()).toEqual([{ role: 'user', content: 'a' }]);
    expect(loadConversation()).toHaveLength(1);
    saveConversation([]);
    expect(loadConversation()).toEqual([]);
  });
});

describe('other mails than the one open', () => {
  it('are looked at once the user allows it, and are named beside the button that sends', async () => {
    const { panel } = await openOn(`/mail?m=${thread}`);
    await userEvent.type(field(panel), 'Compare avec les autres{Enter}');
    await within(panel).findByText(/chercher dans vos autres mails : « shadow »\./);
    expect(chatRequests.at(-1)?.context.otherMails).toBeUndefined();
    expect(within(panel).queryByText(/Ce texte peut reprendre/)).toBeNull();

    await userEvent.click(within(panel).getByRole('button', { name: 'Chercher dans mes mails' }));
    const holds = await within(panel).findByText('Ce texte peut reprendre des éléments de :');
    // The same question, asked again: one question, one answer.
    expect(chatRequests).toHaveLength(2);
    expect(chatRequests[1]?.messages).toEqual(chatRequests[0]?.messages);
    expect(chatRequests[1]?.context).toEqual({ ...chatRequests[0]?.context, otherMails: true });
    expect(within(panel).getAllByText('Vous')).toHaveLength(1);
    expect(within(panel).queryByRole('button', { name: 'Chercher dans mes mails' })).toBeNull();
    // What was read stands between the text and its button.
    const answer = within(panel).getByText(/Je lis le message ouvert et son fil/);
    const read = within(panel).getByRole('list', { name: 'Consulté par l’assistant' });
    const reply = within(panel).getByRole('button', { name: 'Répondre avec ce texte' });
    const order = [answer, holds, read, reply];
    for (let i = 1; i < order.length; i++) {
      const [a, b] = [order[i - 1] as Node, order[i] as Node];
      expect(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }

    // Asked for in the words of the question, it need not be asked again. Pasted words are not the user's.
    await userEvent.type(field(panel), 'Cherche mes autres mails de Marc{Enter}');
    await waitFor(() => expect(chatRequests).toHaveLength(3));
    expect(chatRequests[2]?.context.otherMails).toBe(true);
    await waitFor(() =>
      expect(within(panel).getAllByRole('button', { name: 'Répondre avec ce texte' })).toHaveLength(2),
    );
    await userEvent.click(field(panel));
    await userEvent.paste('Cherche mes autres mails de Marc');
    await userEvent.type(field(panel), ' stp{Enter}');
    await waitFor(() => expect(chatRequests).toHaveLength(4));
    expect(chatRequests[3]?.context.otherMails).toBeUndefined();
    await waitFor(() =>
      expect(within(panel).getAllByRole('button', { name: 'Répondre avec ce texte' })).toHaveLength(3),
    );

    // The next question starts closed again.
    await userEvent.type(field(panel), 'Merci{Enter}');
    await waitFor(() => expect(chatRequests).toHaveLength(5));
    expect(chatRequests[4]?.context.otherMails).toBeUndefined();
  });
});

describe('the history of the conversations', () => {
  const history = (panel: HTMLElement) => within(panel).getByRole('button', { name: 'Conversations' });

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
    const list = await within(panel).findByRole('list', { name: 'Conversations' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    await userEvent.click(within(list).getByRole('button', { name: /Supprimer la conversation : Première/ }));
    // Nothing goes before it is confirmed; Annuler keeps it.
    expect(savedConversations.size).toBe(2);
    await userEvent.click(within(list).getByRole('button', { name: 'Annuler' }));
    expect(savedConversations.size).toBe(2);
    await userEvent.click(within(list).getByRole('button', { name: /Supprimer la conversation : Première/ }));
    await userEvent.click(within(list).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(savedConversations.size).toBe(1));
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(1));

    await userEvent.click(within(panel).getByRole('button', { name: 'Tout supprimer' }));
    expect(savedConversations.size).toBe(1);
    await userEvent.click(within(panel).getByRole('button', { name: 'Supprimer' }));
    await within(panel).findByText('Aucune conversation.');
    expect(savedConversations.size).toBe(0);
  });
});
