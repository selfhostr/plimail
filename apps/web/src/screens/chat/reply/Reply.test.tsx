// Answering a message (specs/api/chat.md#replies) on the mock server: the line above a reply, the bar above the
// field, the way to the original, and the answers an older app wrote as a quote.
import { route } from '@plimail/client';
import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import { server } from '../../../mocks/server.ts';
import { renderApp } from '../../../test/renderApp.tsx';

const GENERAL = '00000000-0000-4000-8000-000000007102';
const COFFEE = 'Pause café à 15 h ?';

type Mock = {
  incoming: (conversationId: string, text: string, username?: string, replyTo?: string) => void;
  edit: (id: string, text: string) => void;
  remove: (id: string) => void;
};
const mock = () => (window as unknown as { __mockChat: Mock }).__mockChat;

async function open() {
  const user = userEvent.setup();
  await renderApp(`/chat?c=${GENERAL}`);
  await screen.findByRole('heading', { level: 1, name: 'général' });
  await screen.findByText(COFFEE);
  const sent: Record<string, unknown>[] = [];
  server.events.on('request:start', async ({ request }) => {
    if (request.method === 'POST' && request.url.endsWith('/messages'))
      sent.push(await request.clone().json());
  });
  return { user, sent, field: screen.getByRole('textbox', { name: /Écrire à/ }) as HTMLTextAreaElement };
}
/** The message of this text: the line of a reply to it, which has the same words, is not in a row. */
const rowOf = (text: string) =>
  screen
    .getAllByText(text)
    .map((el) => el.closest('[data-seq]'))
    .find(Boolean) as HTMLElement;
const articleOf = (text: string) => screen.getByText(text).closest('article') as HTMLElement;
const answer = async (user: ReturnType<typeof userEvent.setup>, text: string) =>
  user.click(within(rowOf(text)).getByRole('button', { name: 'Répondre' }));
const idOf = async (start: string) => {
  const res = await fetch(`/api/chat/conversations/${GENERAL}/messages`);
  const { messages } = (await res.json()) as { messages: { id: string; text: string }[] };
  return messages.find((m) => m.text.startsWith(start))?.id as string;
};
const cancel = () => screen.queryByRole('button', { name: 'Annuler la réponse' });

describe('writing a reply', () => {
  it('says above the field whom it answers, writes nothing in it, and sends the id', async () => {
    const { user, field, sent } = await open();
    await answer(user, COFFEE);
    const bar = cancel()?.parentElement as HTMLElement;
    expect(bar.textContent).toContain(`Réponse à Théo Rossier${COFFEE}`);
    expect(field.value).toBe('');
    expect(document.activeElement).toBe(field);
    await user.type(field, 'Oui, à tout de suite{Enter}');
    await waitFor(() => expect(articleOf('Oui, à tout de suite')).toBeTruthy());
    expect(sent.at(-1)).toEqual({ text: 'Oui, à tout de suite', replyTo: await idOf(COFFEE) });
    expect(
      within(articleOf('Oui, à tout de suite')).getByRole('button', {
        name: `En réponse à Théo Rossier : ${COFFEE}`,
      }),
    ).toBeTruthy();
    await waitFor(() => expect(cancel()).toBeNull());
  });

  it('is given up with the cross or Escape, the text kept', async () => {
    const { user, field, sent } = await open();
    await answer(user, COFFEE);
    await user.type(field, 'Bonjour');
    await user.keyboard('{Escape}');
    expect(cancel()).toBeNull();
    expect(field.value).toBe('Bonjour');
    await answer(user, COFFEE);
    await user.click(cancel() as HTMLElement);
    expect(cancel()).toBeNull();
    await user.type(field, ' à tous{Enter}');
    await screen.findByText('Bonjour à tous');
    expect(sent.at(-1)).toEqual({ text: 'Bonjour à tous' });
  });

  it('stays with the draft of its conversation, and with that one only', async () => {
    const { user, field } = await open();
    await answer(user, COFFEE);
    await user.type(field, 'Plus tard');
    await user.click(screen.getByRole('link', { name: /support/ }));
    await screen.findByRole('heading', { level: 1, name: 'support' });
    expect(cancel()).toBeNull();
    await user.click(screen.getByRole('link', { name: /général/ }));
    await screen.findByRole('heading', { level: 1, name: 'général' });
    expect(cancel()).toBeTruthy();
    expect((screen.getByRole('textbox', { name: /Écrire à/ }) as HTMLTextAreaElement).value).toBe(
      'Plus tard',
    );
    // Left as it was found: the drafts live as long as the page.
    await user.click(cancel() as HTMLElement);
    await user.clear(screen.getByRole('textbox', { name: /Écrire à/ }));
  });

  it('keeps the text when the original no longer exists', async () => {
    const { user, field } = await open();
    server.use(
      http.post(`*${route('chat.send').path}`, () =>
        HttpResponse.json({ error: 'x', code: 'chat_reply_to_invalid' }, { status: 400 }),
      ),
    );
    await answer(user, COFFEE);
    await user.type(field, 'Trop tard{Enter}');
    expect((await screen.findByRole('alert')).textContent).toMatch(/n’existe plus/);
    expect(field.value).toBe('Trop tard');
    expect(cancel()).toBeNull();
    await user.clear(field);
  });
});

describe('a reply on the screen', () => {
  it('follows its original: edited, then deleted', async () => {
    await open();
    const id = await idOf(COFFEE);
    act(() => mock().incoming(GENERAL, 'Avec plaisir', 'claire', id));
    await screen.findByText('Avec plaisir');
    const line = () => within(articleOf('Avec plaisir')).getByRole('button', { name: /^En réponse à/ });
    expect(line().textContent).toContain(COFFEE);
    act(() => mock().edit(id, 'Pause thé à 16 h ?'));
    await waitFor(() => expect(line().textContent).toContain('Pause thé à 16 h ?'));
    act(() => mock().remove(id));
    await waitFor(() => expect(line().textContent).toContain('Message supprimé'));
    expect(line().textContent).not.toContain('Pause');
  });

  it('leads to the original and marks it, without leaving the latest messages when it is there', async () => {
    const { user } = await open();
    act(() => mock().incoming(GENERAL, 'Avec plaisir', 'claire', undefined));
    const id = await idOf(COFFEE);
    act(() => mock().incoming(GENERAL, 'Je viens', 'julien', id));
    await screen.findByText('Je viens');
    await user.click(within(articleOf('Je viens')).getByRole('button', { name: /^En réponse à/ }));
    await waitFor(() => expect(rowOf(COFFEE).className).toMatch(/flash/));
    expect(screen.queryByText('Vous consultez des messages plus anciens.')).toBeNull();
  });

  it('opens an original that is not read yet around its place', async () => {
    const { user } = await open();
    const id = await idOf(COFFEE);
    act(() => mock().incoming(GENERAL, 'Je viens', 'julien', id));
    await screen.findByText('Je viens');
    const asked: string[] = [];
    server.events.on('request:start', ({ request }) => {
      const around = new URL(request.url).searchParams.get('around');
      if (around) asked.push(around);
    });
    const row = rowOf(COFFEE);
    const seq = row.dataset.seq as string;
    // As if it were in an older page: no such row on the screen.
    row.removeAttribute('data-seq');
    await user.click(within(articleOf('Je viens')).getByRole('button', { name: /^En réponse à/ }));
    await waitFor(() => expect(asked).toEqual([seq]));
  });
});

describe('an answer written by an older app', () => {
  it('has the same line instead of the « > », and leads to its original', async () => {
    const { user } = await open();
    act(() => mock().incoming(GENERAL, `> Théo Rossier: ${COFFEE}\n\nOui !`, 'claire'));
    await screen.findByText('Oui !');
    expect(rowOf('Oui !').textContent).not.toContain('>');
    await user.click(
      within(articleOf('Oui !')).getByRole('button', { name: `En réponse à Théo Rossier : ${COFFEE}` }),
    );
    await waitFor(() => expect(rowOf(COFFEE).className).toMatch(/flash/));
  });

  it('is plain words when the original is not found, and any other quote stays as written', async () => {
    await open();
    act(() => mock().incoming(GENERAL, '> Quelqu’un: autrefois\n\nJe m’en souviens', 'claire'));
    await screen.findByText('Je m’en souviens');
    const article = articleOf('Je m’en souviens');
    expect(article.textContent).toContain('Quelqu’unautrefois');
    expect(within(article).queryByRole('button', { name: /^En réponse à/ })).toBeNull();
    act(() => mock().incoming(GENERAL, '> une citation\n\nd’un livre', 'julien'));
    expect(await screen.findByText(/> une citation/)).toBeTruthy();
  });

  it('keeps its quote when its author edits it, without showing it in the field', async () => {
    const { user } = await open();
    act(() => mock().incoming(GENERAL, `> Théo Rossier: ${COFFEE}\n\nOui !`, 'noe'));
    await screen.findByText('Oui !');
    await user.click(within(rowOf('Oui !')).getByRole('button', { name: 'Modifier' }));
    const editor = (await screen.findByRole('textbox', {
      name: 'Modifier le message',
    })) as HTMLTextAreaElement;
    expect(editor.value).toBe('Oui !');
    await user.type(editor, ' Merci{Enter}');
    await screen.findByText('Oui ! Merci');
    expect(await idOf(`> Théo Rossier: ${COFFEE}\n\nOui ! Merci`)).toBeTruthy();
  });
});
